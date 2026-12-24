import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { requestTiming, watchEventLoop } from '../../server/http/request-timing.ts';

test('按交给系统的时间记录慢响应，提前中断只记一次，日志不带请求和业务内容', t => {
  const warnings = [];
  t.mock.method(console, 'warn', line => warnings.push(JSON.parse(line)));
  const requestId = randomUUID();
  let elapsed = 0;
  function start() {
    const res = Object.assign(new EventEmitter(), { headersSent: false, statusCode: 200, req: { url: '/api/state?known=private' } });
    elapsed = 5;
    return { res, timing: requestTiming(res, 'state', requestId, () => elapsed) };
  }
  const fast = start();
  elapsed = 999.9;
  fast.res.headersSent = true;
  fast.res.emit('finish');
  fast.res.emit('close');
  assert.equal(warnings.length, 0);
  const { res, timing } = start();
  elapsed = 975;
  timing.mark('records');
  elapsed = 980;
  timing.mark('json');
  elapsed = 995;
  timing.header('gzip');
  res.headersSent = true;
  elapsed = 1000;
  res.emit('finish');
  res.emit('close');
  assert.equal(warnings.length, 1);
  assert.ok(Number.isFinite(warnings[0].endedAt));
  assert.deepEqual(warnings[0], { event: 'http.request.slow', operation: 'state', requestId, status: 200,
    endedAt: warnings[0].endedAt, durationMs: 1000, phasesMs: { auth: 5, records: 970, json: 5, gzip: 15, flush: 5 } });
  const aborted = start();
  elapsed = 20;
  aborted.res.emit('close');
  aborted.res.emit('finish');
  assert.equal(warnings.length, 2);
  assert.deepEqual(warnings[1], { event: 'http.request.aborted', operation: 'state', requestId, status: null,
    endedAt: warnings[1].endedAt, durationMs: 20, phasesMs: { auth: 5, interrupted: 15 } });
});

test('事件循环延迟独立计时，服务关闭后停止观察', t => {
  const warnings = [];
  t.mock.method(console, 'warn', line => warnings.push(JSON.parse(line)));
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const server = new EventEmitter();
  watchEventLoop(server);
  now = 100;
  t.mock.timers.tick(100);
  assert.equal(warnings.length, 0);
  now = 700;
  t.mock.timers.tick(100);
  assert.equal(warnings.length, 1);
  assert.ok(Number.isFinite(warnings[0].endedAt));
  assert.deepEqual(warnings[0], { event: 'http.event_loop.lag', endedAt: warnings[0].endedAt, lagMs: 500 });
  server.emit('close');
  now = 2000;
  t.mock.timers.tick(100);
  assert.equal(warnings.length, 1);
});

test('工作区、需求历史、规划及办理方法成功读取时可逐段核对，未登录和缺失记录沿用原错误协议', async t => {
  const password = randomUUID();
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password,
    skillHub: { url: 'http://127.0.0.1:1', namespace: 'delivery', readToken: 'local' } });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/';
  const missed = await fetch(base + 'state');
  assert.equal(missed.status, 401);
  assert.match(missed.headers.get('keep-alive'), /timeout=30\b/u);
  assert.match(missed.headers.get('server-timing'), /^app;dur=[\d.]+$/u);
  const session = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'manager', password }) });
  assert.equal(session.status, 200);
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const started = Math.floor(performance.timeOrigin + performance.now());
  const read = (path, encoding = 'gzip') => fetch(base + path, { headers: { Cookie: cookie, 'Accept-Encoding': encoding } });
  const marker = randomUUID();
  app.store.saveThread('manager', { id: marker, kind: 'requirement-analysis', title: marker,
    messages: [{ role: 'user', content: marker }], materials: [], updatedAt: '2026-11-18T08:00:00.000Z' });

  async function check(response, expected) {
    assert.equal(response.status, 200);
    const timing = response.headers.get('server-timing');
    assert.ok(!timing.includes(marker));
    const metrics = timing.split(/, */u);
    assert.equal(metrics.pop(), 'rid;desc="' + response.headers.get('x-request-id') + '"');
    const entered = Number(/^entered;desc="(\d+)"$/u.exec(metrics.pop())?.[1]);
    assert.ok(entered >= started && entered <= Math.ceil(performance.timeOrigin + performance.now()));
    const [total, ...stages] = metrics.map(value => {
      const [name, ms] = value.split(';dur=');
      assert.ok(Number.isFinite(Number(ms)) && Number(ms) >= 0);
      return { name, ms: Number(ms) };
    });
    assert.equal(total.name, 'app');
    assert.deepEqual(stages.map(stage => stage.name), ['auth', ...expected]);
    assert.ok(Math.abs(stages.reduce((sum, stage) => sum + stage.ms, 0) - total.ms) < 0.11);
    await response.json();
  }
  await check(await read('state?module=D02&includeAudit=0'), ['records', 'scope', 'workspace', 'projection', 'json', 'gzip']);
  await check(await read('requirement-analysis?view=summary', 'identity'), ['history', 'feedback', 'json', 'encode']);
  await check(await read('requirement-analysis/' + marker, 'identity'), ['detail', 'feedback', 'json', 'encode']);
  await check(await read('skill-center?favorite=1&assistant=analysis&view=picker&q=' + marker), ['skills', 'json']);
  for (const path of ['project-planning', 'product-version-planning']) {
    await check(await read(path + '/REQ-017'), ['records', 'detail', 'feedback', 'json']);
  }
  const missing = await read('requirement-analysis/' + randomUUID());
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('server-timing'), /^app;dur=[\d.]+$/u);
});
