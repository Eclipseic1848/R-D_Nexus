import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { runCoreMindJson } from '../server/coremind-runtime.mjs';
import { currentAssistantStream, currentAssistantUsage, serveAssistantStream, withAssistantUsage } from '../server/assistant-stream.mjs';
import { replyMetadata } from '../server/assistant-feedback.mjs';
import { subscribeModelStream } from '../server/model-stream.mjs';

test('真实模型事件先展示正文，按供应商回执分别计入工具轮次与格式修正', { timeout: 120000 }, async t => {
  const proceed = Promise.withResolvers();
  const preview = Promise.withResolvers();
  const generating = Promise.withResolvers();
  const calls = [], usage = [], frames = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const write = (delta, finish_reason = null, billed) => res.write('data: ' + JSON.stringify({
      id: 'probe', model: 'deepseek-flash', choices: [{ index: 0, delta, finish_reason }], ...(billed && { usage: billed }),
    }) + '\n\n');
    if (calls.length === 1) {
      write({ tool_calls: [{ index: 0, id: 'r', type: 'function', function: { name: 'read_center_record', arguments: '{"id":"内部编号"}' } }] });
      write({}, 'tool_calls', { prompt_tokens: 120, completion_tokens: 10, prompt_cache_hit_tokens: 80 });
    } else if (calls.length === 2) {
      write({ content: '{"message":' });
      write({}, 'stop');
    } else if (calls.length === 3) {
      generating.resolve();
      write({ content: '{"referenceIds":["内部编号"],"message":[\n"周三",\n"上午，",\n"先核对",\n"版本。",\n' });
      await proceed.promise;
      write({ content: '"下午交付。"]}' });
      write({}, 'stop', { prompt_tokens: 90, completion_tokens: 15 });
    } else {
      write({ content: '{"message":"普通 JSON 回答。"}' });
      write({}, 'stop', { prompt_tokens: 20, completion_tokens: 4 });
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-model-stream-'));
  t.after(async () => {
    proceed.resolve();
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const res = Object.assign(new EventEmitter(), { writeHead() {}, write(frame) {
    frames.push(frame);
    if (frame.includes('周三')) preview.resolve();
  } });
  const run = serveAssistantStream(res, '/api/wence/chat', () => true, stream => {
    stream.usage = value => usage.push(value);
    return runCoreMindJson({ assistantId: 'wence', sessionId: undefined, systemPrompt: '核对记录后返回答案。', input: {},
      tools: [{ name: 'read_center_record', description: '读取项目', effect: { operations: ['read'], reversible: true },
        parameters: { type: 'object', properties: { id: { type: 'string' } } }, execute: () => ({ id: '内部编号' }) }],
    }, { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' });
  });
  let deadline;
  try {
    await Promise.race([generating.promise, run.then(() => assert.fail('供应商未收到修正请求'))]);
    await Promise.race([preview.promise, run.then(() => assert.fail('未取得实时增量')), new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('未收到供应商的首段正文；请求数 ' + calls.length + '；已收到 ' + frames.join(''))), 12000);
    })]);
  } finally {
    clearTimeout(deadline);
    proceed.resolve();
  }
  assert.equal((await run).value.message, '周三上午，先核对版本。下午交付。');
  assert.ok(calls.every(call => call.stream));
  const text = frames.join('');
  assert.doesNotMatch(text, /内部编号|referenceIds|read_center_record/);
  assert.match(text, /周三/);
  assert.match(text, /交付。/);
  assert.deepEqual(usage.map(({ inputTokens, outputTokens }) => [inputTokens, outputTokens]), [[120, 10], [null, null], [90, 15]]);
  await withAssistantUsage(async () => {
    assert.equal(currentAssistantStream(), undefined);
    const result = await runCoreMindJson({ assistantId: 'wence', sessionId: undefined, systemPrompt: '返回原有 JSON。', input: {} },
      { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' });
    assert.equal(result.value.message, '普通 JSON 回答。');
    assert.doesNotMatch(calls[3].messages[0].content, /流式 JSON/);
    const thread = { id: 'thread', kind: 'wence', messages: [{ id: 'turn', role: 'assistant', message: result.value.message }] };
    const measured = currentAssistantUsage().measuredUsage();
    assert.equal(measured.inputTokens, 20);
    assert.equal(measured.outputTokens, 4);
    assert.equal(measured.totalTokens, 24);
    assert.equal(measured.calls, 1);
    assert.deepEqual(replyMetadata(thread, true).messages[0].replyMeta.usage, measured);
  });
});

test('出处编号尚未闭合、嵌套字段及未通过校验的正文不会发送', () => {
  let event;
  const values = [], usage = [];
  const subscription = subscribeModelStream({ onEvent: fn => { event = fn; return () => {}; }, abort() {} },
    { signal: new AbortController().signal, reset() {}, status() {}, delta: s => values.push(s), usage: entry => usage.push(entry) },
    { assistantId: 'knowledge-search', previewText: v => Array.isArray(v.sourceIds) && v.sourceIds[0] === 'S1' ? v.answer : undefined });
  const push = delta => event({ type: 'text_delta', delta });
  const flush = () => event({ type: 'turn_end' });
  subscription.start();
  push('{"nested":{"answer":"内部草稿"},"answer":"未核对","sourceIds":["S1');
  flush();
  push('3"]}');
  flush();
  assert.deepEqual(values, []);
  subscription.start();
  push('{"sourceIds":["S1"],"answer":"经核对\\n周三');
  flush();
  push('交付。"}');
  flush();
  assert.deepEqual(values, ['经核对\n周三', '交付。']);
  event({ type: 'provider_request', modelId: 'deepseek-flash' });
  event({ type: 'turn_end', inputTokens: 0, outputTokens: 7 });
  assert.deepEqual(usage, [{ model: 'deepseek-flash', inputTokens: null, outputTokens: 7 }]);
  subscription.close();
});
