import assert from 'node:assert/strict';
import test from 'node:test';
import { specializedCases } from '../../scripts/agent-eval/specialized.mjs';

test('专用矩阵保留原题编号、次序和事实，留出组按场景轮换独立数据', () => {
  const scenarios = ['有效办理', '追问依据', '选取明细', '材料缺失', '日期约束', '审批状态', '修改草稿', '核对结果'];
  const build = () => [...specializedCases('示例', scenarios)];
  const cases = build(), original = cases.filter(row => !row.dataset), held = cases.filter(row => row.dataset === 'holdout');
  assert.deepEqual(build(), cases);
  assert.equal(new Set(cases.map(row => row.id)).size, cases.length);
  assert.equal(original.length, 7 * scenarios.length);
  assert.equal(original[0].id, '示例-1-1');
  assert.equal(original.at(-1).id, '示例-7-8');
  assert.deepEqual(original[0].sample, { title: '巡检复验', note: '核对现场闭环', hours: 0.25, day: '2024-02-29', end: '2024-03-01' });
  assert.equal(held.length, 6 * scenarios.length);
  assert.equal(new Set(held.map(row => JSON.stringify(row.sample))).size, held.length);
  const originalTitles = new Set(original.map(row => row.sample.title));
  assert.ok(held.every(row => !originalTitles.has(row.sample.title) && row.sample.day < row.sample.end));
  for (const scene of scenarios) {
    const samples = held.filter(row => row.category === scene).map(row => row.sample);
    for (const field of ['title', 'note', 'hours', 'day', 'end']) assert.equal(new Set(samples.map(row => row[field])).size, 6);
    assert.ok(samples.some(row => row.day.endsWith('-02-29')));
    assert.ok(samples.some(row => row.day.slice(0, 4) !== row.end.slice(0, 4)));
    assert.ok(samples.some(row => !Number.isInteger(row.hours)));
  }
});
