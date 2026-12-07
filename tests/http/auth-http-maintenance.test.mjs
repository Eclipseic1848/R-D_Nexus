import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createApp, pruneExpiredAttempts } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

async function startApp(t) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  return { app, password, request: (path, options) => fetch(`${origin}${path}`, options) };
}

function login(request, username, password) {
  return request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

test('密码计算期间仍可处理健康请求，期间停用账号即时阻止登录', async t => {
  const { app, password, request } = await startApp(t);
  const initial = await login(request, 'viewer', password);
  assert.equal(initial.status, 200);
  const cookie = initial.headers.get('set-cookie').split(';')[0];
  await initial.json();
  const signIn = app.store.login.bind(app.store);
  const { promise: calculating, resolve: entered } = Promise.withResolvers();
  const { promise: pause, resolve: finish } = Promise.withResolvers();
  t.mock.method(app.store, 'login', async (...args) => {
    const result = signIn(...args);
    entered({ result });
    await pause;
    return result;
  });
  const response = login(request, 'viewer', password);
  try {
    const { result } = await calculating;
    assert.ok(result instanceof Promise);
    app.store.db.prepare('UPDATE users SET active=0 WHERE username=?').run('viewer');
    assert.equal((await request('/api/health')).status, 200);
    assert.equal((await request('/api/state', { headers: { Cookie: cookie } })).status, 401);
  } finally {
    finish();
  }
  const rejected = await response;
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.get('set-cookie'), null);
});

test('账户编辑校验原授权版本，保留同事先提交的停用、降权和到期时间', async t => {
  const { password, request } = await startApp(t);
  const accountClient = async () => {
    const response = await login(request, 'admin', password);
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    return body => request('/api/accounts', {
      method: body ? 'POST' : 'GET',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  };
  const first = await accountClient();
  const second = await accountClient();
  const { accounts } = await (await second()).json();
  const { username, version, name } = accounts.find(account => account.username === 'member');
  assert.equal((await second({ username, name })).status, 409);
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const saved = await first({ username, version, role: 'viewer', expiresAt, active: false });
  assert.equal(saved.status, 200);
  const { account: latest } = await saved.json();
  assert.equal(latest.version, version + 1);

  const stale = await second({ username, version, name: '经办人新姓名' });
  assert.equal(stale.status, 409);
  assert.deepEqual((await stale.json()).details.currentAccount, latest);
  const refreshed = (await (await second()).json()).accounts.find(account => account.username === username);
  assert.equal(refreshed.name, name);
  assert.equal(refreshed.active, false);
  assert.equal(refreshed.role, 'viewer');
  assert.equal(refreshed.expiresAt, expiresAt);
  const edit = await second({ username, version: refreshed.version, name: '经办人新姓名' });
  assert.equal(edit.status, 200);
  assert.deepEqual((await edit.json()).account, { ...refreshed, name: '经办人新姓名', version: refreshed.version + 1 });
});

test('清理仅移除已过期登录计数，失败阈值和一分钟窗口保持现有行为', async t => {
  const counts = new Map([
    ['已过期', { count: 8, until: 999 }],
    ['到期当刻', { count: 7, until: 1000 }],
    ['有效', { count: 4, until: 1001 }],
  ]);
  pruneExpiredAttempts(counts, 1000);
  assert.deepEqual([...counts], [['到期当刻', { count: 7, until: 1000 }], ['有效', { count: 4, until: 1001 }]]);

  const { password, request } = await startApp(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const failures = await Promise.all(Array.from({ length: 10 }, async () => {
    const response = await login(request, 'viewer', '错误密码');
    await response.json();
    return response.status;
  }));
  assert.deepEqual(failures.sort(), [...Array(8).fill(401), 429, 429]);
  now += 60_000;
  assert.equal((await login(request, 'viewer', password)).status, 429);
  now += 1;
  assert.equal((await login(request, 'viewer', password)).status, 200);
});

test('健康接口无需会话，提供 HTTP 耗时，故障日志省去请求详情，沿用 Node 超时', async t => {
  const { app, request } = await startApp(t);
  const defaults = createServer();
  assert.ok(app.server.headersTimeout > 0 && app.server.requestTimeout > 0);
  assert.equal(app.server.headersTimeout, defaults.headersTimeout);
  assert.equal(app.server.requestTimeout, defaults.requestTimeout);

  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.match(health.headers.get('server-timing'), /^app;dur=\d+(?:\.\d+)?$/u);
  const head = await request('/api/health', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const marker = randomBytes(18).toString('base64url');
  const errors = [];
  t.mock.method(console, 'error', entry => errors.push(entry));
  t.mock.method(app.store, 'session', () => {
    throw Object.assign(new Error(marker), { details: marker, recordId: marker });
  });
  const failure = await request(`/api/session?selector=${marker}`);
  assert.equal(failure.status, 500);
  assert.deepEqual(await failure.json(), { error: '操作未完成，请稍后重试' });
  assert.match(failure.headers.get('server-timing'), /^app;dur=\d+(?:\.\d+)?$/u);
  assert.equal(errors.length, 1);
  const { durationMs, ...event } = JSON.parse(errors[0]);
  assert.ok(Number.isFinite(durationMs) && durationMs >= 0);
  const requestId = failure.headers.get('x-request-id');
  assert.match(requestId, /^[0-9a-f-]{36}$/u);
  assert.deepEqual(event, { event: 'http.request.error', status: 500, requestId, operation: 'session', method: 'GET', scope: 'api', category: 'internal' });
  assert.ok(!errors[0].includes(marker));

  app.store.db.exec('DROP TABLE users');
  const unavailable = await request('/api/health');
  assert.equal(unavailable.status, 500);
  assert.deepEqual(await unavailable.json(), { error: '操作未完成，请稍后重试' });
  const healthError = JSON.parse(errors[1]);
  assert.equal(healthError.category, 'database');
  assert.equal(healthError.operation, 'health');
  assert.equal(healthError.requestId, unavailable.headers.get('x-request-id'));
  assert.notEqual(healthError.requestId, requestId);
});
