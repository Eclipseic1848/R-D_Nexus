import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleThread } from '../../server/assistants/assistant.mjs';
import { toolProgress, withRecordedProgress } from '../../server/assistants/processing-progress.mjs';
import { subscribeModelStream } from '../../server/assistants/model-stream.mjs';
import { currentAssistantUsage, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';

test('历史草稿只投影有据可查的步骤，待确认、已保存和看不到来源各自处理', () => {
  const reply = { id: 'a', role: 'assistant', content: '需求草稿', references: [{ id: 'r' }],
    replyMeta: { id: 't:a' }, steps: [
      { status: 'completed', label: '按填写内容整理业务草稿' },
      { status: 'completed', label: '未知内部字段' },
      { status: 'pending', label: '等待你确认保存' },
    ], proposal: { status: 'pending' } };
  const thread = { id: 't', capabilityId: 'requirement.draft', messages: [reply] };
  const show = canRead => visibleThread(thread, [{ id: 'r' }], {}, () => canRead).messages[0];
  const draft = [{ message: '已按填写的内容整理草稿' }];
  assert.deepEqual(show(true).replyMeta.trace, draft);
  assert.equal(reply.replyMeta.trace, undefined);
  assert.equal(show(false).replyMeta, undefined);
  reply.proposal = { status: 'applied', recordIds: ['new'] };
  assert.deepEqual(show(true).replyMeta.trace, [...draft, { message: '经办人随后确认并保存了办理结果' }]);
  reply.replyMeta.trace = [{ message: '正在整理草稿', at: '2026-11-30T04:00:00Z' }];
  const projected = show(true);
  assert.deepEqual(withRecordedProgress(projected, thread.capabilityId), projected);
  assert.equal(projected.replyMeta.trace[1].at, undefined);
});

test('旧问策仅使用本轮留下的排期回执，没有实测日期、内部参数和用户原话时不反推步骤', () => {
  const turn = { role: 'assistant', message: '张三有空吗', references: [{ id: 'only-a-reference' }] };
  assert.equal(withRecordedProgress(turn, 'wence'), turn);
  assert.equal(withRecordedProgress({ ...turn, staffingPeriod: { from: '2026-02-30', through: '2026-03-01' } }, 'wence').trace, undefined);
  assert.deepEqual(withRecordedProgress({ ...turn, staffingPeriod: { from: '2026-11-23', through: '2026-11-27' } }, 'wence').trace,
    [{ message: '已核对 2026-11-23 至 2026-11-27 的人员排期' }]);
  assert.equal(toolProgress('read_center_staffing', { personId: '内部编号' }), '正在核对这位同事的排期和关联项目');
  assert.equal(toolProgress('内部工具名', {}), '正在查询相关业务资料');
});

test('并行查询逐次计数，单纯输出草稿开头时保持查询状态', () => withAssistantUsage(() => {
  const meter = currentAssistantUsage();
  const stream = { signal: new AbortController().signal, reset() {}, delta() {} };
  let event;
  const subscription = subscribeModelStream({ onEvent(fn) { event = fn; return () => {}; }, abort() {} }, stream, {
    assistantId: 'wence', tools: [{ name: 'find_center_records', reportsProgress: true }, { name: 'read_center_record', reportsProgress: true }],
  }, meter);
  try {
    subscription.start();
    const calls = [{ tool: 'find_center_records', callId: 'a' }, { tool: 'read_center_record', callId: 'b' },
      { tool: 'read_center_record', callId: 'c' }];
    event({ type: 'text_delta', delta: '{"message":' });
    for (const call of calls) event({ type: 'tool_call', ...call });
    for (const call of calls) {
      meter.status(toolProgress(call.tool), true);
      event({ type: 'tool_result', ...call });
    }
    event({ type: 'turn_end', requestsAnotherTurn: true });
    event({ type: 'text_delta', delta: '{"referenceIds":[' });
    for (const callId of ['d', 'e']) event({ type: 'tool_call', tool: 'load_skill', callId });
    const expected = ['正在梳理要核对的业务问题', '正在查找你职责范围内的相关业务记录',
      '正在查看业务详情和上下游记录', '正在查看业务详情和上下游记录', '正在查看已发布的办理方法', '正在查看已发布的办理方法'];
    assert.deepEqual(meter.trace.map(step => step.message), expected);
    event({ type: 'turn_end', requestsAnotherTurn: true });
    event({ type: 'text_delta', delta: '{"message":"已核对有关安排。"}' });
    event({ type: 'turn_end' });
    subscription.parsed();
    assert.deepEqual(meter.trace.map(step => step.message), [...expected, '正在结合查询结果整理答复']);
    assert.equal(toolProgress('search_knowledge'), '正在查找知识记录和附件中的原文');
  } finally { subscription.close(); }
}));
