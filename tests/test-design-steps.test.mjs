import assert from 'node:assert/strict';
import test from 'node:test';
import { generateTestDesign, prepareTestDesign, testDesignRevision } from '../server/test-design.mjs';
import { restoreModelText } from '../server/model-stream.mjs';

const criteria = '错误批号退回；有效批号入库。';
const rejected = '在 2.4.1 版填写“旧批号。待复核”并提交。';
const accepted = '改用有效批号后提交。';
const result = ['显示退回原因。', '新增一条库存记录。'];
const claims = [rejected, accepted].map((step, i) => ({ scenarioId: i + 1, step, expected: result[i] }));
const row = { title: '核对到货批号', quote: criteria, steps: rejected + accepted, expected: result.join(''), coverage: claims };
const args = {
  contextId: 'rev', user: { role: 'member', personId: 'operator' }, canRead: () => true, canWrite: () => true,
  records: [{ id: 'req', type: 'Requirement', version: 1, data: { nameZh: '到货验收' } },
    { id: 'rev', type: 'RequirementRevision', version: 1, frozen: true, data: { nameZh: '批号处理', revisionOfRequirement: 'req', acceptanceCriteria: criteria } }],
};

test('新拟用例的独立操作可单独取证，版本号、引号内标点和句内流式分片保留', async () => {
  const raw = restoreModelText({ cases: [{ ...row, steps: ['在 2.', '4.1 版填写“旧批号。', '待复核”并提交。', accepted] }] }, [], 'test-design');
  const draft = await generateTestDesign(args, { run: async () => ({ value: raw }) });
  const [item] = draft.testDesign.cases;
  assert.equal(item.steps, rejected + '\n' + accepted);
  assert.deepEqual(item.coverage, claims);
  const revised = testDesignRevision(args, draft);
  const next = revised.apply([{ id: item.id, steps: accepted + rejected }]);
  assert.equal(next.testDesign.cases[0].steps, accepted + '\n' + rejected);
  assert.deepEqual(next.testDesign.cases[0].coverage, claims);
});

test('重复声明同一步不算两项，人工和历史草稿的整行原文可继续保存或仅改预期', async () => {
  const draft = await generateTestDesign(args, { run: async () => ({ value: { cases: [
    { ...row, steps: rejected, coverage: [claims[0], { ...claims[1], step: rejected }] },
  ] } }) });
  const [item] = draft.testDesign.cases;
  assert.deepEqual(item.coverage, []);
  const legacy = { ...item, steps: row.steps, coverage: [{ ...claims[0], step: row.steps }] };
  const design = { ...draft.testDesign, cases: [legacy] };
  const confirmed = prepareTestDesign(args, design, [legacy]).cases[0];
  assert.equal(confirmed.steps, row.steps);
  assert.deepEqual(confirmed.coverage, legacy.coverage);
  const patch = testDesignRevision(args, { ...draft, testDesign: design }).apply([{ id: item.id, expected: result[0] }]);
  assert.equal(patch.testDesign.cases[0].steps, row.steps);
  assert.deepEqual(patch.testDesign.cases[0].coverage, legacy.coverage);
});

test('整段摘录须用不同原句重新定位，保留 2000 字符上限内的完整原文', async () => {
  const longSteps = '核'.repeat(1995) + '。复验完成';
  let repairs = 0;
  const draft = await generateTestDesign(args, { run: async ({ assistantId, input }) => {
    if (assistantId === 'test-design') return { value: { cases: [
      { ...row, coverage: claims.map(claim => ({ ...claim, step: row.steps })) },
      { ...row, steps: longSteps, coverage: [{ ...claims[0], step: '复验完成' }] },
    ] } };
    repairs++;
    for (const repair of input.slice(0, 2)) assert.deepEqual(repair.steps, [
      { line: 1, text: rejected }, { line: 2, text: accepted },
    ]);
    assert.deepEqual(input[2].steps, [{ line: 1, text: longSteps }]);
    return { value: { quotes: [{ index: 0, stepLine: 1 }, { index: 1, stepLine: 2 }] } };
  } });
  assert.equal(repairs, 1);
  assert.deepEqual(draft.testDesign.cases[0].coverage, claims);
  assert.equal(draft.testDesign.cases[1].steps, longSteps);
});

test('新生成的整行已有独立可核对的声明时保留它，局部原句不能再重复认领该行', async () => {
  const combined = rejected + accepted;
  const first = { ...claims[0], step: combined };
  const repairs = [];
  const draft = await generateTestDesign(args, { run: async ({ assistantId, input }) => {
    if (assistantId === 'test-design') return { value: { cases: [
      { ...row, coverage: [first] }, { ...row, coverage: [first, claims[1]] },
    ] } };
    repairs.push(input);
    return { value: { quotes: [{ index: 0, stepLine: 1 }] } };
  } });
  assert.equal(repairs.length, 1);
  assert.equal(repairs[0].length, 1);
  assert.deepEqual(repairs[0][0].steps, [{ line: 1, text: combined }]);
  for (const item of draft.testDesign.cases) {
    assert.equal(item.steps, combined);
    assert.deepEqual(item.coverage, [first]);
  }
});
