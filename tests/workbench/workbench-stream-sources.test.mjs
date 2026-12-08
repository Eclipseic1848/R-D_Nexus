import { memoryIntentFixture } from '../fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { currentAssistantStream } from '../../server/assistants/assistant-stream.mjs';
import { subscribeModelStream } from '../../server/assistants/model-stream.mjs';

test('工作台流式正文保留无关写入后的增量，前文来源归档后撤回并阻止保存', { timeout: 15000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const source = { id: 'TASK-SOURCE', type: 'Task', version: 1, data: { nameZh: '链接验收材料' } };
  const other = { id: 'TASK-OTHER', type: 'Task', version: 1, data: { nameZh: '其他业务办理' } };
  const firstQuestion = '核对这项任务';
  const followUp = '接着说明刚才那项';
  const finalText = '本轮核对完成。';
  const secondPart = '继续核对业务记录。';
  const gates = new Map([firstQuestion, followUp].map(question => [question,
    { change: Promise.withResolvers(), finish: Promise.withResolvers() }]));
  const app = createApp({
    seed: () => [source, other], filename: ':memory:', initialPassword: password,
    workbenchRuntimeOptions: { intentRun: memoryIntentFixture, run: async ({ input, tools }) => {
      const stream = currentAssistantStream();
      if (input.问题 === firstQuestion) {
        let sendEvent;
        const sub = subscribeModelStream({ abort() {}, onEvent(fn) { sendEvent = fn; return () => {}; } },
          stream, { assistantId: 'workbench', input, tools });
        try {
          const calls = [['search_business_records', { query: source.id }], ['read_business_record', { id: source.id }],
            ['read_business_record', { id: source.id }]];
          calls.forEach(([tool, args], i) => sendEvent({ type: 'tool_call', tool, args, callId: String(i) }));
          const [, firstRead, secondRead] = await Promise.all(calls.map(([name, args], i) =>
            tools.find(tool => tool.name === name).execute(args, { callId: String(i) })));
          assert.equal(firstRead.record.id, source.id);
          assert.equal(secondRead.record.id, source.id);
        } finally { sub.close(); }
      } else {
        assert.equal(input.对话.at(-1)?.message, finalText);
      }
      const gate = gates.get(input.问题);
      stream.delta('已开始核对。');
      await gate.change.promise;
      stream.delta(secondPart);
      await gate.finish.promise;
      return { value: { message: finalText, itemIds: [], linkIds: [], reportIntent: 'none' } };
    } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const gate of gates.values()) {
      gate.change.resolve();
      gate.finish.resolve();
    }
    app.server.closeAllConnections();
    return app.close();
  });

  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const login = await fetch(origin + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'member', password }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await login.json();
  async function ask(message, threadId) {
    const response = await fetch(origin + '/workbench/chat', { method: 'POST',
      headers: { Cookie: cookie, Accept: 'text/event-stream', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, threadId }) });
    assert.equal(response.status, 200);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let body = '';
    return async function readThrough(part) {
      for (let chunk; (!part || !body.includes(part)) && !(chunk = await reader.read()).done;) body += chunk.value;
      if (part) assert.ok(body.includes(part), body);
      return body;
    };
  }

  const first = await ask(firstQuestion);
  await first('已开始核对。');
  app.store.save([{ ...other, version: 2, data: { ...other.data, nameZh: '同事更新另一项任务' } }]);
  const firstGate = gates.get(firstQuestion);
  firstGate.change.resolve();
  const partial = await first(secondPart);
  assert.doesNotMatch(partial, /event: (?:reset|result)/u);
  firstGate.finish.resolve();
  assert.match(await first(), /event: result/u);
  const thread = app.store.threads('member', 'workbench')[0];
  assert.deepEqual(thread.messages.at(-1).sourceIds, [source.id]);
  const stages = thread.messages.at(-1).replyMeta.trace.map(step => step.message);
  assert.deepEqual(stages.filter(message => ['正在查找和问题相关的业务记录', '正在查看业务详情和相关记录'].includes(message)),
    ['正在查找和问题相关的业务记录', '正在查看业务详情和相关记录', '正在查看业务详情和相关记录']);

  const next = await ask(followUp, thread.id);
  await next('已开始核对。');
  app.store.save([{ ...source, version: 2, archived: true }]);
  const nextGate = gates.get(followUp);
  nextGate.change.resolve();
  assert.ok(!(await next('event: reset')).includes(secondPart));
  nextGate.finish.resolve();
  const rejected = await next();
  assert.match(rejected, /event: error\s+data: \{"status":409/u);
  assert.doesNotMatch(rejected, /event: result/u);
  assert.equal(app.store.thread('member', thread.id).messages.length, thread.messages.length);
});
