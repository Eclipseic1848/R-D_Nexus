import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { replyMetadata } from '../../server/assistants/assistant-feedback.mjs';
import { currentAssistantUsage, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';

test('处理记录只绑定本轮回复，记忆指令能回看，旧回复不补造步骤', () => {
  const thread = { id: 'history', messages: [{ role: 'assistant', message: '旧答复' }] };
  replyMetadata(thread);
  const turn = { role: 'assistant', message: '本期共两项' };
  thread.messages.push(turn);
  withAssistantUsage(() => {
    currentAssistantUsage().status('正在查看本期工作');
    replyMetadata(thread, true);
    currentAssistantUsage().status('另一项操作');
  });
  assert.deepEqual(turn.replyMeta.trace.map(step => step.message), ['正在查看本期工作']);
  const command = { role: 'assistant', message: '已记住', personalCommand: true };
  thread.messages.push(command);
  withAssistantUsage(() => {
    currentAssistantUsage().status('正在保存你的偏好');
    replyMetadata(thread, true);
  });
  assert.deepEqual(command.trace.map(step => step.message), ['正在保存你的偏好']);
  assert.equal(command.replyMeta, undefined);
  assert.equal(thread.messages[0].replyMeta.trace, undefined);
  assert.deepEqual(turn.replyMeta.trace.map(step => step.message), ['正在查看本期工作']);
});

test('输入预测的工时金额只能来自可见的本轮对话，首次展示和历史回看使用同一规则', async () => {
  const question = '帮我整理今天的日报，先告诉我还需要补充哪两条工作信息。';
  const reply = '还缺2项信息：实际做了什么，分别用了多少时间。';
  const invented = '今天我在核对华苏研枢的待办功能，大概花了2小时，另外整理了日报填报口径1小时，帮我写成日报';
  const cases = [
    [question, reply, invented, false],
    [question, reply + '例如，核对用2小时，整理用1小时。', invented, false],
    [question, reply, '我应该从哪里核对实际工时？', true],
    [question, reply, '我在哪里能核对实际工时？', true],
    ['帮我比较支出。', '已确认支出为2万元。', '这2万元分别来自哪些项目？', true],
    ['帮我比较支出。', '已确认支出为12,000.00元。', '这12000元分别来自哪些明细？', true],
    ['帮我比较支出。', '已确认支出为12,000.10元。', '这12000.1元分别来自哪些明细？', true],
    ['帮我比较支出。', '已确认支出为12,000.01元。', '这12000元分别来自哪些明细？', false],
    ['帮我比较支出。', '已确认支出为12,000.00美元。', '这12000元分别来自哪些明细？', false],
    ['帮我比较支出。', '账上有12万元。', '这2万元分别来自哪些项目？', false],
    ['帮我比较支出。', '账上有一百二十万元。', '这20万元分别来自哪些项目？', false],
    ['核对盈亏。', '报表的净额为负2万元。', '这2万元的盈利来自哪里？', false],
    ['帮我比较支出。', '有两项支出。', '我今天花了2000元，帮我登记。', false],
    ['核对日报。', '已经登记2小时。', '核对一下这两小时关联的任务。', true],
    ['花了1.5 小时复核原件。', '已整理原话。', '请按我填写的1.5小时核对日报。', true],
    [question, reply, '筛出耗时超过2小时的任务。', true],
  ];
  for (const [asked, answer, prediction, accepted] of cases) {
    const thread = { id: 'test', messages: [{ role: 'user', message: asked }, {
      id: 'answer', role: 'assistant', message: answer, internalToolResult: '2小时、1小时、2万元',
    }] };
    await withAssistantUsage(() => {
      currentAssistantUsage().prediction = prediction;
      replyMetadata(thread, true);
    });
    const meta = thread.messages[1].replyMeta;
    assert.equal(meta.prediction, accepted ? prediction : undefined, prediction);
    meta.prediction = prediction;
    replyMetadata(thread);
    assert.equal(meta.prediction, accepted ? prediction : undefined, '历史：' + prediction);
  }
});

test('回复评价绑定本人原话；仅指定管理员能查看单条反馈并办理，撤回后不再可查', async t => {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', seed: () => [], initialPassword: password, initialAdmin: { username: 'admin' } });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => { app.server.closeAllConnections(); return app.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function session(username) {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    assert.equal(login.status, 200);
    const Cookie = login.headers.get('set-cookie').split(';')[0];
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
  const first = await admin(detail);
  assert.deepEqual(first, { question: '下一步要做什么？', answer: reply.message, reason: '需要给出关联任务',
    updatedAt: page.items[0].updatedAt, rating: 'down', status: 'pending' });
  const readSession = app.store.session.bind(app.store);
  let checks = 0;
  const revoked = t.mock.method(app.store, 'session', (...args) => ++checks === 1 ? readSession(...args) : null);
  try {
    await admin(detail, { status: 'resolved' }, 403);
    assert.equal(checks, 2);
  } finally {
    revoked.mock.restore();
  }
  assert.equal((await admin(list + '?status=pending')).total, 1);
  assert.equal(app.store.audits().filter(row => row.action === 'assistant.feedback.resolve' && row.result === '成功').length, 0);
  await admin(detail, { status: 'resolved' }, 409);
  await member(rate, { id, rating: 'down', reason: '补充最新验收时间' });
  await admin(detail, { status: 'resolved', updatedAt: first.updatedAt }, 409);
  const latest = await admin(detail);
  assert.equal(latest.status, 'pending');
  assert.equal(latest.reason, '补充最新验收时间');
  assert.notEqual(latest.updatedAt, first.updatedAt);
  await admin(detail, { status: 'resolved', updatedAt: latest.updatedAt });
  await admin(detail, { status: 'resolved', updatedAt: latest.updatedAt }, 409);
  assert.equal(app.store.audits().filter(row => row.action === 'assistant.feedback.resolve' && row.result === '成功').length, 1);
  await member(rate, { id, rating: 'down', reason: latest.reason });
  assert.equal((await admin(list + '?status=resolved')).total, 1);
  await member(rate, { id, rating: 'up' });
  assert.equal((await admin(list + '?rating=up&status=pending')).total, 1);
  await member(rate, { id, rating: null });
  await admin(detail, undefined, 404);
  await member(rate, { id, rating: 'down' });
  app.store.deleteThread('member', source);
  assert.equal((await admin(detail)).answer, '');
});
