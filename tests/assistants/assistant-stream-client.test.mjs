import assert from 'node:assert/strict';
import test from 'node:test';
import { streamApi } from '../../src/api/api.js';
import { readAssistantStream } from '../../src/assistants/assistant-stream.mjs';

const encode = text => new TextEncoder().encode(text);
const frame = (name, data) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
const readText = text => new Response(text).body;

test('使用本人会话发起 POST；在终态到达前即读取中文增量，支持跨包和重整', async t => {
  let writer;
  const response = new Response(new ReadableStream({ start(controller) { writer = controller; } }), {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => response);
  const seen = [];
  const delta = Promise.withResolvers();
  const request = streamApi('/workbench/chat', { message: '哪些工作逾期？' }, {
    onStatus: message => seen.push(message),
    onDelta: text => { seen.push(text); delta.resolve(); },
    onReset: () => seen.push('重整'),
  });
  const bytes = encode(': keepalive\r\n\r\nevent: status\r\ndata: {"message":"正在查待办"}\r\n\r\n'
    + 'event: delta\r\ndata: {\r\ndata: "text":"待办甲"}\r\n\r\n');
  for (const byte of bytes) writer.enqueue(Uint8Array.of(byte));
  await delta.promise;
  assert.deepEqual(seen, ['正在查待办', '待办甲']);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, '/api/workbench/chat');
  assert.equal(options.method, 'POST');
  assert.equal(options.credentials, 'same-origin');
  assert.equal(options.headers.Accept, 'text/event-stream');
  assert.deepEqual(JSON.parse(options.body), { message: '哪些工作逾期？' });
  writer.enqueue(encode(frame('reset', {}) + frame('delta', { text: '有三项' }) + frame('result', { value: { count: 3 } })));
  writer.close();
  assert.deepEqual(await request, { count: 3 });
  assert.deepEqual(seen, ['正在查待办', '待办甲', '重整', '有三项']);
});

test('缺少终态、传输故障、格式异常与后端错误均不能变成完成', async () => {
  const partial = frame('delta', { text: '部分答复' });
  await assert.rejects(readAssistantStream(readText(partial), {}), { code: 'assistant-stream-interrupted' });
  await assert.rejects(readAssistantStream(new ReadableStream({ start(c) { c.error(new TypeError('connection reset')); } }), {}), {
    code: 'assistant-stream-interrupted',
  });
  await assert.rejects(readAssistantStream(readText(partial + 'event: result\ndata: {"value":true}\n'), {}), { code: 'assistant-stream-interrupted' });
  await assert.rejects(readAssistantStream(readText(frame('result', {})), {}), /格式异常/);
  await assert.rejects(readAssistantStream(readText(frame('error', { message: '记录已更新', status: 409, details: { code: 'stale' } })), {}), {
    message: '记录已更新', status: 409, details: { code: 'stale' },
  });
});

test('停止后即使仍在等待服务端下一段，请求也能退出', async () => {
  const controller = new AbortController();
  let cancelled = false;
  const reader = readAssistantStream(new ReadableStream({ cancel() { cancelled = true; } }), { signal: controller.signal });
  controller.abort();
  await assert.rejects(reader, { name: 'AbortError' });
  assert.equal(cancelled, true);
});

test('开流前仍遵守现有 HTTP 业务错误，成功响应需要 SSE 内容类型', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: '请重新登录' }, { status: 401 }));
  await assert.rejects(streamApi('/wence/chat', {}, {}), { status: 401, message: '请重新登录' });
  fetch.mock.mockImplementation(async () => Response.json({ message: '一次性回复' }));
  await assert.rejects(streamApi('/wence/chat', {}, {}), /未收到助手的实时答复/);
});
