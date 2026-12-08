import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { serveAssistantStream } from '../../server/assistants/assistant-stream.mjs';
import { replyMetadata } from '../../server/assistants/assistant-feedback.mjs';
import { readAssistantStream } from '../../src/assistants/assistant-stream.mjs';

function capture() {
  const frames = [];
  const response = Object.assign(new EventEmitter(), {
    writeHead() { this.headersSent = true; },
    write(frame) { frames.push(frame); },
    end() { this.writableEnded = true; },
  });
  return { response, frames };
}

test('并行查询各自在原步骤补上来源和结果，实时与历史一致', async () => {
  const { response, frames } = capture();
  const thread = { id: '本次会话', messages: [{ role: 'assistant', message: '已核对' }] };
  const details = { source: '项目排期', action: '筛选所选周的排期', path: '人员排期 → 项目任务 → 所属项目', result: '找到 2 项任务' };
  serveAssistantStream(response, '/api/wence/chat', () => true, stream => {
    const first = stream.status('正在查排期', true);
    const second = stream.status('正在查排期', true);
    stream.recordStep('已查下一周', { ...details, result: '当前范围没有排期' }, second);
    stream.recordStep('已查本周', { ...details, internal: '内部资料' }, first);
    replyMetadata(thread, true);
    stream.finish(200, thread);
  });
  const live = new Map();
  const value = await readAssistantStream(new Response(frames.join('')).body, {
    onStatus: (message, at, stepId) => live.set(stepId, { message, at, stepId }),
    onStep: step => live.set(step.stepId, step),
  });
  assert.deepEqual([...live.values()], value.messages[0].replyMeta.trace);
  assert.deepEqual([...live.values()].map(step => step.message), ['已查本周', '已查下一周']);
  assert.deepEqual([...live.values()][0].details, details);
  assert.doesNotMatch(frames.join(''), /内部资料/u);
});

test('资料权限变更时撤下已展示的详情，拒绝发送后续详细回执', async () => {
  const { response, frames } = capture();
  let allowed = true;
  await serveAssistantStream(response, '/api/wence/chat', () => Promise.resolve(allowed), async stream => {
    stream.recordStep('已查排期', { source: '原有资料', result: '已有两项排期' });
    await new Promise(resolve => setImmediate(resolve));
    allowed = false;
    stream.recordStep('查询完成', { source: '范围已变化的资料', result: '后续不可见内容' });
    await new Promise(resolve => setImmediate(resolve));
    stream.finish(409, { error: '业务资料已更新' });
  });
  assert.match(frames.join(''), /原有资料/u);
  assert.doesNotMatch(frames.join(''), /范围已变化的资料|后续不可见内容/u);
  assert.ok(frames.some(frame => frame.startsWith('event: reset') && frame.includes('"withdrawDetails":true')));
});

test('归属可能转交的记录先展示查询动作，终稿通过复核后再显示名称', async () => {
  const { response, frames } = capture();
  const thread = { id: '当前会话', messages: [{ role: 'assistant', message: '已核对' }] };
  serveAssistantStream(response, '/api/wence/chat', () => true, stream => {
    const source = { source: '本人负责的项目', action: '按当前负责范围查找项目。' };
    const started = stream.status('正在查询负责的项目', true);
    stream.recordStep('已查询负责的项目', { ...source, result: '查到项目「交付改进」。' }, started, source);
    replyMetadata(thread, true);
    stream.finish(200, thread);
  });
  const preview = frames.filter(frame => !frame.startsWith('event: result'));
  assert.match(preview.join(''), /按当前负责范围查找项目/u);
  assert.doesNotMatch(preview.join(''), /交付改进/u);
  assert.match(frames.at(-1), /查到项目「交付改进」/u);
});
