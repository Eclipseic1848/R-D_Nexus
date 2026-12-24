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
      ['assistant-run', { contextId, capabilityId, input: { text: '本周进展' }, result: { answer: '进展已核对' }, sourceIds: [source] }]),
    ['workbench', { contextId: 'REQ-017' }],
    ['wence', {}],
  ]) {
    for (let i = 0; i < 30; i++) {
      const id = (extra.capabilityId || kind) + '-' + i;
      app.store.saveThread('admin', { id, kind, title: id, updatedAt: '2026-11-24T02:33:00.000Z', ...structuredClone(extra),
        messages: [['workbench', 'wence'].includes(kind) ? { role: 'user', message: id } : { role: 'user', content: id }] });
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
  const read = async (expected = 30) => {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const { threads } = await response.json();
    assert.equal(threads.length, expected);
    assert.ok(mappings.mock.callCount() <= 1, '整页映射业务记录的次数为 ' + mappings.mock.callCount());
    return threads;
  };
  assert.ok((await read()).every(thread => thread.messages[0].content === '报价说明'));
  app.store.save([{ ...quote, data: { ...quote.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }]);
  assert.deepEqual(await read(0), []);
  app.store.save([quote]);
  assert.ok((await read()).every(thread => thread.title === '原报价' && thread.messages[0].content === '报价说明'));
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
    for (let i = 0; i < 35; i++) {
      app.store.saveThread('admin', { id: 'zz-' + kind + i, kind, updatedAt, title: '空白',
        messages: [{ role: 'user', content: '  ' }], ...extra, ...(kind === 'indicator-inquiry' && { response: { question: '  ' } }) });
    }
    ids.forEach(id => app.store.saveThread('admin', {
      id, kind, updatedAt, title: id, messages: [{ role: 'user', content: id }], ...extra,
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

test('问策、工作台、业务助手按整轮可见性过滤标题和正文，跨页补足，授权恢复后原文完整', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialAdmin: { username: 'admin' } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const root = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const headers = { cookie: 'rd_session=' + app.store.createSession({ id: 'admin' }) };
  const other = { cookie: 'rd_session=' + app.store.createSession({ id: 'member' }) };
  const source = app.store.records().find(row => row.id === 'PRJ-A');
  const updatedAt = '2026-11-25T01:00:00.000Z';
  const routes = [
    ['workbench', '/workbench/history', { sourceIds: [source.id] }],
    ['workflow', '/assistant?capabilityId=knowledge.search', { knowledgeReadIds: [source.id] }],
    ['wence', '/wence', { dependencies: [source.id] }],
  ];
  for (const [kind, route, refs] of routes) {
    const field = kind === 'workflow' ? 'content' : 'message';
    const pair = (question, answer, links = {}) => [
      { role: 'user', [field]: question }, { role: 'assistant', [field]: answer, ...links },
    ];
    const read = async (query = {}, actor = headers) => {
      const url = new URL(root + route);
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
      const response = await fetch(url, { headers: actor });
      assert.equal(response.status, 200, route);
      return response.json();
    };
    const save = (id, messages, title = '原项目问题') => app.store.saveThread('admin', {
      id: kind + id, kind, title, updatedAt, messages, contextId: null,
      ...(kind === 'workflow' && { capabilityId: 'knowledge.search' }),
    });
    const restricted = pair('原项目问题', '原项目答复', refs);
    const available = pair('本周安排', '本周答复', { request: 'known-' + kind });
    save('mixed', [...restricted, ...available]);
    for (let i = 0; i < 35; i++) save('restricted-' + i, restricted);
    for (let i = 0; i < 30; i++) save('available-' + i, pair('工作安排', '工作答复'), '工作安排');
    const original = app.store.thread('admin', kind + 'mixed');
    assert.equal((await read()).threads[0].title, '原项目问题', kind);
    app.store.save([{ ...source, archived: true }]);
    const first = await read({ includeId: kind + 'restricted-0' });
    assert.equal(first.threads.length, 30, kind);
    assert.equal(first.threads[0].title, '本周安排', kind);
    const detail = kind === 'wence' ? (await read({ threadId: kind + 'mixed' })).thread : first.threads[0];
    assert.deepEqual(detail.messages.map(m => m[field]), ['本周安排', '本周答复'], kind);
    assert.doesNotMatch(JSON.stringify(first), /原项目/u);
    const cursor = kind === 'wence' ? first.next : first.nextCursor;
    const last = await read({ beforeId: cursor.id, [kind === 'wence' ? 'beforeTime' : 'beforeAt']: cursor.updatedAt });
    assert.deepEqual(last.threads.map(row => row.id), [kind + 'available-0'], kind);
    assert.equal(kind === 'wence' ? last.next : last.nextCursor, null);
    if (kind !== 'wence') assert.deepEqual((await read({ includeId: kind + 'mixed' }, other)).threads, []);
    if (kind === 'workbench') {
      const response = await fetch(root + '/workbench/chat', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId: kind + 'mixed', requestId: 'known-' + kind, message: '本周安排' }) });
      assert.equal((await response.json()).message, '本周答复');
    }
    assert.deepEqual(app.store.thread('admin', kind + 'mixed'), original);
    app.store.save([source]);
    assert.equal((await read()).threads[0].title, '原项目问题', kind);
  }
});

test('日报历史入口与本人可读的历史同步，空记录和不可见引用均不占入口', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const headers = { cookie: 'rd_session=' + app.store.createSession({ id: 'admin' }) };
  const root = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const daily = { id: 'daily', capabilityId: 'daily.compose', contextId: 'TASK-031', updatedAt: new Date().toISOString() };
  const entry = async () => (await (await fetch(root + '/state', { headers })).json()).dailyHistoryIds;
  const save = messages => app.store.saveThread('admin', { ...daily, messages });
  save([]);
  assert.deepEqual(await entry(), []);
  save([{ role: 'assistant', content: '日报内容', references: [{ id: 'missing' }] }]);
  assert.deepEqual(await entry(), []);
  save([{ role: 'assistant', content: '日报内容', references: [{ id: 'TASK-031' }] }]);
  assert.deepEqual(await entry(), ['TASK-031']);
  const calls = t.mock.method(app.store, 'workflowContextIds');
  const state = async module => (await fetch(root + '/state?includeAudit=0&module=' + module, { headers })).json();
  const nav = await state('navigation');
  await state('navigation&known=' + nav.recordVersion);
  await state('D02');
  assert.equal(calls.mock.callCount(), 0);
  for (const module of ['work', 'D04']) {
    assert.deepEqual((await state(module)).dailyHistoryIds, ['TASK-031']);
  }
  save([]);
  assert.deepEqual((await state('work')).dailyHistoryIds, []);
  const manager = app.store.createSession({ id: 'manager' });
  headers.cookie = 'rd_session=' + manager;
  calls.mock.resetCalls();
  await state('navigation');
  assert.equal(calls.mock.callCount(), 0);
  await state('D05');
  assert.equal(calls.mock.callCount(), 1);
  assert.notEqual(calls.mock.calls[0].arguments[1], 'daily.compose');
});
