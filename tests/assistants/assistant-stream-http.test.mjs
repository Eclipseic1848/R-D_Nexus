import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { currentAssistantStream } from '../../server/assistants/assistant-stream.mjs';

test('问策按登录身份流式回复，正文早于终稿，变更或断开不写入未完成的会话', { timeout: 15000 }, async t => {
  const password = randomBytes(18).toString('hex');
  const seed = () => [{ id: 'center', type: 'OrganizationalUnit', version: 1, data: { nameZh: '研发中心' } }];
  const gates = new Map();
  const app = createApp({ filename: ':memory:', seed, initialPassword: password, initialAdmin: { username: 'admin' },
    wenceRuntimeOptions: { run: async ({ input }) => {
      const gate = gates.get(input.问题);
      const stream = currentAssistantStream();
      stream.status('正在查看项目计划');
      stream.status('正在查看项目计划');
      stream.status('正在整理答复');
      stream.delta(input.问题);
      await Promise.race([gate.continue.promise, new Promise(resolve => stream.signal.addEventListener('abort', resolve, { once: true }))]);
      if (stream.signal.aborted) {
        gate.stopped.resolve();
        throw Object.assign(new Error('本轮已停止'), { status: 409 });
      }
      stream.delta('；补充结论。');
      if (input.问题 === '归纳计划') await gate.finish.promise;
      if (gate.changed) throw Object.assign(new Error('相关业务记录已有更新'), { status: 409 });
      return { value: { message: input.问题 + '；补充结论。', referenceIds: [] } };
    } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const gate of gates.values()) { gate.continue.resolve(); gate.finish.resolve(); }
    app.server.closeAllConnections();
    return app.close();
  });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function login(username) {
    const response = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const cookie = await login('admin'), member = await login('member');
  function ask(message, session = cookie, signal) {
    gates.set(message, { continue: Promise.withResolvers(), stopped: Promise.withResolvers(), finish: Promise.withResolvers() });
    return fetch(base + '/wence/chat', { method: 'POST', headers: { Accept: 'text/event-stream', Cookie: session, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), message }), signal });
  }
  const denied = await ask('确认权限', member);
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get('content-type'), /application\/json/);
  const first = await ask('归纳计划');
  assert.match(first.headers.get('content-type'), /text\/event-stream/);
  const reader = first.body.pipeThrough(new TextDecoderStream()).getReader();
  let body = '';
  while (!body.includes('归纳计划')) body += (await reader.read()).value;
  assert.match(body, /event: delta/);
  assert.doesNotMatch(body, /event: result/);
  app.store.audit('member', 'read', '', '成功', '核对另一项业务');
  app.store.save([{ id: 'parallel-note', type: 'Entity', version: 1, data: { nameZh: '同事正在整理的记录' } }]);
  app.store.db.prepare('INSERT INTO personal_memories VALUES (?, ?, ?, ?, ?)').run('parallel-memory', 'member', '使用短句', 'short', new Date().toISOString());
  gates.get('归纳计划').continue.resolve();
  while (!body.includes('；补充结论。')) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    body += chunk.value;
  }
  assert.doesNotMatch(body, /event: result/);
  gates.get('归纳计划').finish.resolve();
  for (let chunk; !(chunk = await reader.read()).done;) body += chunk.value;
  assert.match(body, /event: result/);
  assert.doesNotMatch(body, /event: reset/);
  assert.ok(body.includes('event: delta\ndata: {"text":"；补充结论。"}'));
  assert.equal(app.store.threads('admin', 'wence').length, 1);
  const events = body.trim().split('\n\n').map(frame => {
    const [event, data] = frame.split('\n');
    return { event, data: JSON.parse(data.slice('data: '.length)) };
  });
  const trace = [];
  for (const { event, data } of events) {
    if (event === 'event: status') trace.push(data);
    if (event === 'event: step') {
      const started = trace.findIndex(step => step.stepId === data.stepId);
      if (started < 0) trace.push(data);
      else trace[started] = data;
    }
  }
  assert.equal(trace.filter(step => step.message === '正在查看项目计划').length, 1);
  assert.ok(trace.every(step => new Date(step.at).toISOString() === step.at));
  const thread = events.find(item => item.event === 'event: result').data.value.thread;
  assert.deepEqual(thread.messages.at(-1).replyMeta.trace, trace);
  const history = await fetch(base + '/wence?threadId=' + thread.id, { headers: { Cookie: cookie } });
  assert.deepEqual((await history.json()).thread.messages.at(-1).replyMeta.trace, trace);

  const changed = await ask('比较两份计划');
  app.store.db.prepare('UPDATE records SET json=json_set(json,\'$.version\',2) WHERE id=\'center\'').run();
  Object.assign(gates.get('比较两份计划'), { changed: true }).continue.resolve();
  const interrupted = await changed.text();
  assert.match(interrupted, /event: reset/);
  assert.match(interrupted, /"status":409/);
  assert.doesNotMatch(interrupted, /补充结论|event: result/);
  const cancel = new AbortController();
  const active = await ask('分析进度', cookie, cancel.signal);
  assert.equal(active.status, 200);
  cancel.abort();
  await gates.get('分析进度').stopped.promise;
  assert.equal(app.store.threads('admin', 'wence').length, 1);
});
