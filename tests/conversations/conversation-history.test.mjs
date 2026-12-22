import { memoryIntentFixture } from '../fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

test('工作台重登后可以续谈，只有本人能删除，迟到回复不能恢复会话', async t => {
  const password = randomBytes(18).toString('base64url');
  let latestInput;
  let releaseTurn;
  let beginTurn;
  const pending = new Promise(resolve => { beginTurn = resolve; });
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, workbenchRuntimeOptions: { intentRun: memoryIntentFixture,
    run: async ({ input }) => {
      latestInput = input;
      if (JSON.stringify(input).includes('等待中的问题')) {
        beginTurn();
        await new Promise(resolve => { releaseTurn = resolve; });
      }
      return { value: { message: '给工作台的回答', reportIntent: 'none', itemIds: [], linkIds: [] } };
    },
  } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const root = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const request = (route, method, cookie, body) => fetch(root + route, {
    method, headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  async function login(username) {
    const response = await request('/login', 'POST', '', { username, password });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const firstLogin = await login('member');
  const first = await request('/workbench/chat', 'POST', firstLogin, { message: '我的项目安排', requestId: 'first-question' });
  assert.equal(first.status, 200);
  const { thread } = await first.json();
  assert.equal(thread.messages.length, 2);
  const secondLogin = await login('member');
  const history = await request('/workbench/history', 'GET', secondLogin);
  assert.equal(history.status, 200);
  assert.equal((await history.json()).threads[0].id, thread.id);
  const stranger = await login('viewer');
  const url = '/assistant/history/' + thread.id;
  assert.equal((await request(url, 'DELETE', stranger, {})).status, 404);
  const next = await request('/workbench/chat', 'POST', secondLogin, {
    threadId: thread.id, message: '请接着上次聊', requestId: 'second-question',
  });
  assert.equal(next.status, 200);
  assert.match(JSON.stringify(latestInput), /给工作台的回答/u);
  const late = request('/workbench/chat', 'POST', secondLogin, {
    threadId: thread.id, message: '等待中的问题', requestId: 'late-question',
  });
  await pending;
  try {
    assert.equal((await request(url, 'DELETE', secondLogin, {})).status, 200);
  } finally {
    releaseTurn();
  }
  assert.equal((await late).status, 409);
  assert.deepEqual((await (await request('/workbench/history', 'GET', secondLogin)).json()).threads, []);
  assert.equal((await request('/workbench/chat', 'POST', secondLogin, { threadId: thread.id, message: '试图恢复' })).status, 404);
});

test('工作台首问在历史跨页后重放原答复，同请求并发只生成一次', async t => {
  const password = randomBytes(18).toString('base64url');
  let calls = 0;
  const started = Promise.withResolvers();
  const complete = Promise.withResolvers();
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, workbenchRuntimeOptions: { intentRun: memoryIntentFixture,
    run: async ({ input }) => {
      const call = ++calls;
      if (JSON.stringify(input).includes('并发首问')) {
        started.resolve();
        await complete.promise;
      }
      return { value: { message: '工作台答复 ' + call, reportIntent: 'none', itemIds: [], linkIds: [] } };
    },
  } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const root = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const post = (route, body, cookie = '') => fetch(root + route, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  async function login(username) {
    const response = await post('/login', { username, password });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const member = await login('member');
  const viewer = await login('viewer');
  const chat = (cookie, input) => post('/workbench/chat', input, cookie);
  async function send(cookie, input) {
    const response = await chat(cookie, input);
    assert.equal(response.status, 200);
    return response.json();
  }
  const input = { message: '我有哪些项目', requestId: 'same-first-request' };
  // 旧版只在助手轮次中保存请求号。
  const old = { id: 'old-workbench', kind: 'workbench', title: input.message, updatedAt: '2026-10-30T00:00:00.000Z',
    messages: [{ role: 'user', message: input.message }, { role: 'assistant', message: '旧答复', request: input.requestId }] };
  app.store.saveThread('member', old);
  for (let index = 0; index < 31; index++) {
    app.store.saveThread('member', { ...old, id: 'new-workbench-' + index, updatedAt: '2026-12-01T00:00:00.000Z', messages: [] });
  }
  const replay = await send(member, input);
  assert.equal(replay.thread.id, old.id);
  assert.equal(replay.message, '旧答复');
  assert.equal(calls, 0);
  assert.equal((await chat(member, { ...input, message: '修改原问题' })).status, 409);
  const inAnotherScope = await send(member, { ...input, contextId: 'REQ-017' });
  const fromAnotherUser = await send(viewer, input);
  assert.notEqual(inAnotherScope.thread.id, old.id);
  assert.notEqual(fromAnotherUser.thread.id, old.id);
  assert.notEqual(fromAnotherUser.thread.id, inAnotherScope.thread.id);
  assert.equal(calls, 2);

  const concurrent = { message: '并发首问', requestId: 'parallel-first-request' };
  const first = send(member, concurrent);
  await started.promise;
  const second = send(member, concurrent);
  try {
    // 独立账号可办理。同一账号的重复提交仍在等待原答复。
    await send(viewer, { message: '并行在办', requestId: concurrent.requestId });
  } finally {
    complete.resolve();
  }
  const [created, repeated] = await Promise.all([first, second]);
  assert.equal(created.thread.id, repeated.thread.id);
  assert.equal((await send(member, concurrent)).thread.id, created.thread.id);
  assert.equal(calls, 4);
});

test('打开助手历史时，每个请求只读取一次全量业务记录', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialAdmin: { username: 'admin' } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const root = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const headers = { cookie: 'rd_session=' + app.store.createSession({ id: 'admin' }) };
  const runs = [
    ['quote.note', 'REC-QUOTE-001', 'REC-QUOTE-001'],
    ['work-report.organize', '2026-11-24', 'TASK-031'],
    ['project-weekly-review', 'PRJ-A:2026-11-23', 'PRJ-A'],
  ];
  for (const [kind, extra] of [
    ['project-planning', { requirementId: 'REQ-017' }],
    ['product-version-planning', { requirementId: 'REQ-017', accessIds: [] }],
    ...runs.map(([capabilityId, contextId, source]) =>
      ['assistant-run', { contextId, capabilityId, input: {}, result: {}, sourceIds: [source] }]),
    ['workbench', { contextId: 'REQ-017' }],
    ['wence', {}],
  ]) {
    for (let i = 0; i < 30; i++) {
      const id = (extra.capabilityId || kind) + '-' + i;
      app.store.saveThread('admin', { id, kind, title: id, messages: [], updatedAt: '2026-11-24T02:33:00.000Z', ...structuredClone(extra) });
    }
  }
  const records = t.mock.method(app.store, 'records');
  const counts = {};
  for (const path of ['/project-planning/REQ-017', '/product-version-planning/REQ-017',
    ...runs.map(([capabilityId, contextId]) => '/assistant/run-history?' + new URLSearchParams({ contextId, capabilityId })),
    '/workbench/history?contextId=REQ-017',
    '/wence', '/wence?threadId=wence-1']) {
    records.mock.resetCalls();
    const response = await fetch(root + path, { headers });
    assert.equal(response.status, 200, path);
    const data = await response.json();
    if (path.includes('threadId=')) assert.equal(data.thread.id, 'wence-1');
    else assert.equal(data.threads.length, 30, path);
    counts[path] = records.mock.callCount();
  }
  // 先读项目计划，再读同一需求的版本规划，第二次应复用未发生变化的工作区快照。
  assert.deepEqual(counts, Object.fromEntries(Object.keys(counts).map(path =>
    [path, path === '/product-version-planning/REQ-017' ? 0 : 1])));
  const requirement = app.store.records().find(record => record.id === 'REQ-017');
  app.store.save([{ ...requirement, data: { ...requirement.data, nameZh: '更新后的需求' } }]);
  records.mock.resetCalls();
  const latest = await fetch(root + '/product-version-planning/REQ-017', { headers });
  assert.equal((await latest.json()).source.requirement.title, '更新后的需求');
  assert.equal(records.mock.callCount(), 1);
});

test('通用助手整页共用业务索引，下一次读取仍按最新报价权限核对', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const quote = app.store.records().find(record => record.id === 'REC-QUOTE-001');
  const capabilityId = 'contract.quote-diff';
  for (let i = 0; i < 30; i++) {
    app.store.saveThread('manager', {
      id: 'review-' + i, title: '原报价', capabilityId, contextId: quote.id, updatedAt: '2026-11-24T02:33:00.000Z',
      messages: [{ role: 'assistant', content: '报价说明', references: [{ id: quote.id }] }],
    });
  }
  const headers = { cookie: 'rd_session=' + app.store.createSession({ id: 'manager' }) };
  const url = 'http://127.0.0.1:' + app.server.address().port + '/api/assistant?capabilityId=' + capabilityId;
  const load = app.store.records;
  let mappings;
  t.mock.method(app.store, 'records', () => {
    const rows = load();
    mappings = t.mock.fn(Array.prototype.map);
    Object.defineProperty(rows, 'map', { value: mappings });
    return rows;
  });
  const read = async () => {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const { threads } = await response.json();
    assert.equal(threads.length, 30);
    assert.ok(mappings.mock.callCount() <= 1, '整页映射业务记录的次数为 ' + mappings.mock.callCount());
    return threads;
  };
  assert.ok((await read()).every(thread => thread.messages[0].content === '报价说明'));
  app.store.save([{ ...quote, data: { ...quote.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }]);
  assert.doesNotMatch(JSON.stringify(await read()), /原报价|报价说明/u);
});

test('五个专用助手从同一正常入口找回第 31 条历史，同秒会话不重不漏', async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const root = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function login(username) {
    const response = await fetch(root + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }) });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie').split(';')[0] };
  }
  const headers = await login('admin');
  const updatedAt = '2026-11-24T02:33:00.000Z';
  const scenarios = [
    ['requirement-analysis', '/requirement-analysis', 'threads', { materials: [] }],
    ['project-planning', '/project-planning/REQ-017', 'threads', { requirementId: 'REQ-017' }],
    ['product-version-planning', '/product-version-planning/REQ-017', 'threads', { requirementId: 'REQ-017', accessIds: [] }],
    ['indicator-inquiry', '/indicator-inquiry', 'history', { referenceIds: [] }],
    ['workflow', '/governance-review', 'history', { capabilityId: 'governance.review', contextId: 'governance:overview' }],
  ];
  for (const [kind, route, field, extra] of scenarios) {
    const ids = Array.from({ length: 31 }, (_, index) => kind + '-' + String(index).padStart(2, '0'));
    ids.forEach(id => app.store.saveThread('admin', {
      id, kind, updatedAt, title: id, messages: [], ...extra,
      ...(kind === 'indicator-inquiry' && { response: { id, question: id, askedAt: updatedAt } }),
    }));
    const firstResponse = await fetch(root + route, { headers });
    assert.equal(firstResponse.status, 200, route);
    const first = await firstResponse.json();
    assert.equal(first[field].length, 30, route);
    assert.deepEqual(first.nextCursor, { id: ids[1], updatedAt }, route);
    const query = new URLSearchParams({ beforeAt: first.nextCursor.updatedAt, beforeId: first.nextCursor.id });
    const olderResponse = await fetch(root + route + '?' + query, { headers });
    assert.equal(olderResponse.status, 200, route);
    const older = await olderResponse.json();
    assert.deepEqual(older[field].map(item => item.id), [ids[0]], route);
    assert.equal(older.nextCursor, null, route);
    assert.deepEqual([...first[field], ...older[field]].map(item => item.id), ids.toReversed(), route);
  }
  const invalid = await fetch(root + '/requirement-analysis?beforeAt=bad', { headers });
  assert.equal(invalid.status, 400);
  const member = await login('member');
  const isolated = await fetch(root + '/requirement-analysis?beforeAt=' + encodeURIComponent(updatedAt) + '&beforeId=requirement-analysis-01', { headers: member });
  assert.deepEqual(await isolated.json(), { threads: [], nextCursor: null });
});
