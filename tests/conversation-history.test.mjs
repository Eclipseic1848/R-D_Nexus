import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../server/index.mjs';
import { seedRecords } from '../server/seed.mjs';

test('工作台重登后可以续谈，只有本人能删除，迟到回复不能恢复会话', async t => {
  const password = randomBytes(18).toString('base64url');
  let latestInput;
  let releaseTurn;
  let beginTurn;
  const pending = new Promise(resolve => { beginTurn = resolve; });
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, workbenchRuntimeOptions: {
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
