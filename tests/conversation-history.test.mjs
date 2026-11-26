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
