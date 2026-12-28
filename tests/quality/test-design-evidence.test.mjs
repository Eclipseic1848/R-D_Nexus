import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateTestDesign, testDesignRevision } from '../../server/quality/test-design.mjs';

function draftFor(criteria, cases, recover) {
  const args = {
    user: { role: 'member', personId: 'operator' }, contextId: 'rev', canRead: () => true, canWrite: () => true,
    records: [{ id: 'req', type: 'Requirement', version: 1, data: { nameZh: '入库核验' } },
      { id: 'rev', type: 'RequirementRevision', version: 1, frozen: true,
        data: { nameZh: '入库', revisionOfRequirement: 'req', acceptanceCriteria: criteria } }],
  };
  return generateTestDesign(args, { run: async request => request.assistantId === 'test-design'
    ? { value: { cases } } : { value: recover(request.input) } }).then(draft => ({ draft, args }));
}

const row = {
  title: '核实提交前后数量', quote: '提交后可查数量；提交前不能出库',
  steps: '提交前尝试出库。\n提交后打开详情查看数量。', expected: '提交前不可出库，提交后可查数量。',
  coverage: [{ scenarioId: 1, step: '提交后打开详情查看数量。', expected: '提交后可查数量' },
    { scenarioId: 2, step: '提交后打开详情查看数量。', expected: '提交前不可出库' }],
};

test('同一步被重复认领时按实际步骤整行重新定位，保留已经核实的预期', async () => {
  const distinct = [row.coverage[0], { ...row.coverage[1], step: '提交前尝试出库。' }];
  let repairs = 0;
  const { draft, args } = await draftFor(row.quote, [row], input => {
    repairs++;
    assert.deepEqual(input.map(r => r.verifiedStep), [undefined, undefined]);
    return { quotes: [{ index: 0, stepLine: 2 }, { index: 1, stepLine: 1, expected: '改写预期' }] };
  });
  assert.equal(repairs, 1);
  assert.deepEqual(draft.testDesign.cases[0].coverage, distinct);
  const revision = testDesignRevision(args, draft);
  const next = revision.apply([{ id: draft.testDesign.cases[0].id, title: '复核可用库存' }]);
  assert.deepEqual(next.testDesign.cases[0].coverage, distinct);
});

test('修复结果仍抢占同一步或原文不存在时不能以返回顺序抢先认领', async () => {
  for (const step of [row.steps.split('\n')[1], '并不存在的操作']) {
    const { draft } = await draftFor(row.quote, [{ ...row, coverage: row.coverage.map(c => ({ ...c, step })) }],
      () => ({ quotes: [{ index: 0, stepLine: 2 }, { index: 1, stepLine: 2 }] }));
    assert.deepEqual(draft.testDesign.cases[0].coverage, []);
  }
});

test('独立验收情形超过常规用例数时保留新增覆盖，不用重复条目挤掉后续独立步骤', async () => {
  const cases = Array.from({ length: 10 }, (_, i) => {
    const title = '核验批次' + (i + 1), steps = '扫描' + title, expected = title + '已登记';
    return { title, quote: title, steps, expected, coverage: [{ scenarioId: i + 1, step: steps, expected }] };
  });
  const criteria = cases.map(c => c.quote).join('；');
  const { draft } = await draftFor(criteria, [...cases.slice(0, 8), cases[0], ...cases.slice(8), cases[2]]);
  assert.deepEqual(draft.testDesign.cases.flatMap(c => c.coverage).map(c => c.scenarioId), cases.map((_, i) => i + 1));
  const short = await draftFor(cases[0].quote, Array(10).fill(cases[0]));
  assert.equal(short.draft.testDesign.cases.length, 8);
});

test('多项操作共用同一预期片段时重查各自的结果原文，不认领无关的笼统状态', async () => {
  const item = { title: '撤销后退款', quote: '撤销成功；退还原额度',
    steps: '取消未提交订单。\n核对额度变化。', expected: '撤销成功，已退还原额度。',
    coverage: [{ scenarioId: 1, step: '取消未提交订单。', expected: '撤销成功' },
      { scenarioId: 2, step: '核对额度变化。', expected: '撤销成功' }] };
  let repairs = 0;
  const { draft } = await draftFor(item.quote, [item], input => {
    repairs++;
    assert.deepEqual(input.map(r => r.verifiedStep), item.steps.split('\n'));
    assert.ok(input.every(r => !r.verifiedExpected));
    return { quotes: [{ index: 0, expected: '撤销成功' }, { index: 1, expected: '已退还原额度' }] };
  });
  assert.equal(repairs, 1);
  assert.deepEqual(draft.testDesign.cases[0].coverage.map(c => c.expected), ['撤销成功', '已退还原额度']);
  const missing = await draftFor(item.quote, [item], () => ({ quotes: [
    { index: 0, expected: '撤销成功' }, { index: 1, expected: '退款到账' },
  ] }));
  assert.deepEqual(missing.draft.testDesign.cases[0].coverage, [item.coverage[0]]);
});

test('多个不同输入的完整预期相同时保留各自步骤，不触发额外定位', async () => {
  const item = { title: '拒绝无效值', quote: '拒绝空值；拒绝负数', steps: '不填数量。\n输入负数。', expected: '无法提交',
    coverage: [{ scenarioId: 1, step: '不填数量。', expected: '无法提交' },
      { scenarioId: 2, step: '输入负数。', expected: '无法提交' }] };
  let calls = 0;
  const { draft } = await draftFor(item.quote, [item], () => { calls++; return { quotes: [] }; });
  assert.equal(calls, 0);
  assert.deepEqual(draft.testDesign.cases[0].coverage, item.coverage);
});
