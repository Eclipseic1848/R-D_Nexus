import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../server/index.mjs';

test('回复评价绑定本人原话；仅指定管理员能查看单条反馈并办理，撤回后不再可查', async t => {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', seed: () => [], initialPassword: password, initialAdmin: { username: 'admin' } });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => { app.server.closeAllConnections(); return app.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function session(username) {
    const res = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    assert.equal(res.status, 200);
    const Cookie = res.headers.get('set-cookie').split(';')[0];
    return async (path, body, status = 200) => {
      const res = await fetch(base + path, { method: body ? 'PUT' : 'GET', headers: { Cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await res.json();
      assert.equal(res.status, status, JSON.stringify(result));
      return result;
    };
  }
  const member = await session('member'), admin = await session('admin');
  app.store.db.prepare("UPDATE users SET role='admin' WHERE username='manager'").run();
  const otherAdmin = await session('manager');
  const source = randomUUID(), reply = { role: 'assistant', message: '明天核对一遍工时。' };
  app.store.saveThread('member', { id: source, kind: 'workbench', updatedAt: new Date().toISOString(),
    messages: [{ role: 'user', message: '下一步要做什么？' }, reply] });
  const { threads } = await member('/workbench/history');
  const { id, usage } = threads[0].messages[1].replyMeta;
  assert.equal(usage, null);
  const rate = '/assistant/reply-feedback', list = '/assistant/feedback-admin', detail = list + '/' + encodeURIComponent(id);
  await member(list, undefined, 403);
  await otherAdmin(detail, undefined, 403);
  await otherAdmin(detail, { status: 'resolved' }, 403);
  await admin(rate, { id, rating: 'up' }, 404);
  await member(rate, { id: id + ':extra', rating: 'up' }, 404);
  await member(rate, { id, rating: 'down', reason: '需要给出关联任务' });
  assert.equal((await member('/workbench/history')).threads[0].messages[1].replyMeta.rating, 'down');
  const page = await admin(list + '?rating=down');
  assert.equal(page.total, 1);
  assert.equal(page.items[0].assistant, '工作助手');
  assert.equal(page.items[0].answer, undefined);
  assert.deepEqual(await admin(detail), { question: '下一步要做什么？', answer: reply.message, reason: '需要给出关联任务' });
  await admin(detail, { status: 'resolved' });
  await member(rate, { id, rating: 'down', reason: '需要给出关联任务' });
  assert.equal((await admin(list + '?status=resolved')).total, 1);
  await member(rate, { id, rating: 'up' });
  assert.equal((await admin(list + '?rating=up&status=pending')).total, 1);
  await member(rate, { id, rating: null });
  await admin(detail, undefined, 404);
  await member(rate, { id, rating: 'down' });
  app.store.deleteThread('member', source);
  assert.equal((await admin(detail)).answer, '');
});
