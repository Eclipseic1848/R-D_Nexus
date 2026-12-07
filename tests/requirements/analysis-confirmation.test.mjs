import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareAnalysisConfirmation } from '../../server/requirements/analysis-confirmation.mjs';

function thread() {
  return {
    kind: 'requirement-analysis', id: 'thread-1', updatedAt: 'first-result',
    messages: [
      { role: 'user', content: '客户要求支持两种文件格式' },
      { role: 'assistant', content: '请提供人员和成本信息' },
      { role: 'user', content: '人员的费率已在附件中' },
    ],
    materials: [{
      id: 'file-1', name: '工作量.xlsx', rawContent: '不得返回的二进制内容', truncated: false,
      excerpts: [{ id: 'quote-1', location: '第 1 行', text: '2 人，16 人时，每人时 200 元' }],
    }],
    analysis: {
      requirements: [{
        id: 'item-1', title: '文件格式', description: '支持文件上传', scope: '两种格式', hours: '16 人时', cost: '3200 元',
        evidence: [{
          sourceId: 'quote-1', quote: '2 人，16 人时，每人时 200 元', fields: ['hours', 'cost'],
          sourceName: '工作量.xlsx', locator: '第 1 行',
        }],
      }],
    },
  };
}

test('以用户确认的条目建立需求草稿并保留原话和可信来源', () => {
  const input = {
    threadId: 'thread-1', itemId: 'item-1', updatedAt: 'first-result',
    fields: { title: ' 上传两种文件 ', hours: '20 人时', estimateBasis: '含额外 4 人时的回归验证', evidence: [{ quote: '客户端自填引用' }] },
  };
  const { recordInput, snapshot } = prepareAnalysisConfirmation(thread(), input, 'manager');
  assert.deepEqual(recordInput, {
    type: 'Requirement',
    data: { nameZh: '上传两种文件', description: '支持文件上传\n\n本次范围\n两种格式', acceptanceCriteria: '' },
  });
  assert.equal(snapshot.customerText, '客户要求支持两种文件格式');
  assert.equal(snapshot.assessment.hours, '20 人时');
  assert.deepEqual(snapshot.assessment.editedFields, ['title', 'hours', 'estimateBasis']);
  assert.equal(snapshot.assessment.estimateBasis, '含额外 4 人时的回归验证');
  assert.deepEqual(snapshot.assessment.evidence.map(item => [item.sourceId, item.fields]), [['quote-1', ['cost']]]);
  assert.equal(snapshot.materials[0].excerpts[0].text, '2 人，16 人时，每人时 200 元');
  assert.equal(Object.hasOwn(snapshot.materials[0], 'rawContent'), false);
});

test('要求改过的估算说明计算依据并拒绝过期的分析结果', () => {
  const input = { threadId: 'thread-1', itemId: 'item-1', updatedAt: 'first-result', fields: { hours: '30 人时' } };
  assert.throws(() => prepareAnalysisConfirmation(thread(), input, 'member'), { status: 400, message: /计算依据/ });
  assert.throws(() => prepareAnalysisConfirmation(thread(), { ...input, updatedAt: 'old-result' }, 'member'), { status: 409 });
  assert.equal(prepareAnalysisConfirmation(thread(), { ...input, fields: { hours: '' } }, 'member').snapshot.assessment.hours, '');
});
