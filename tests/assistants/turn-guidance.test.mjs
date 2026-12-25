import assert from 'node:assert/strict';
import test from 'node:test';
import { guidanceTarget } from '../../src/assistants/turn-guidance.ts';

test('对话、经营问数、周报、知识和各类说明的引导只更新原话', () => {
  const instructions = ['范围收窄到一部', '再按负责人分组'];
  const merged = '本月任务\n\n补充要求：范围收窄到一部\n\n补充要求：再按负责人分组';
  const context = { requestId: 'r1', threadId: 't1', previousMessageId: 'm1', skillMode: 'manual', skill: '已选技能',
    materials: [{ name: '范围.txt' }], fields: { description: '原始资料' } };
  for (const key of ['question', 'instruction', 'message']) {
    const body = Object.freeze({ ...context, [key]: '本月任务' });
    assert.deepEqual(guidanceTarget(body)(instructions), { ...context, [key]: merged });
  }
  const revision = { current: '原说明', title: '说明', instruction: '本月任务' };
  assert.deepEqual(guidanceTarget({ ...context, revision })(instructions),
    { ...context, revision: { ...revision, instruction: merged } });
});

test('只上传资料的首轮可以直接引导，导出、结构化操作不改写为新指令', () => {
  const body = { message: '', materials: [{ name: '讨论纪要.docx' }] };
  assert.deepEqual(guidanceTarget(body)(['按部门汇总']), { ...body, message: '按部门汇总' });
  assert.equal(guidanceTarget({ ...body, exportFormats: ['xlsx'] }), undefined);
  assert.equal(guidanceTarget({ sourceText: '本周日报' }), undefined);
  assert.equal(guidanceTarget({ revision: false, description: '报价说明' }), undefined);
});
