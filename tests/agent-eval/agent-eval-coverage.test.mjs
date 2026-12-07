import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeVariantCoverage } from '../../scripts/agent-eval/coverage.mjs';

test('评测会指出整组缺席、样本不足和重复编号，按实际执行层与业务场景计数', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: 'workbench-' + i, taskType: 'workbench', category: i < 26 ? '查原件' : '追问',
    method: i < 26 ? '业务执行器' : '隔离 HTTP', passed: i !== 29,
  }));
  const { tasks, errors } = summarizeVariantCoverage(rows);
  assert.equal(tasks[0].passed, 29);
  assert.deepEqual(tasks[0].categories, { 查原件: 26, 追问: 4 });
  assert.deepEqual(tasks[0].methods, { '业务执行器': 26, '隔离 HTTP': 4 });
  assert.ok(errors.some(line => line.includes('project.planning')));
  assert.ok(errors.some(line => line.includes('workbench') && line.includes('29/30')));
  assert.ok(summarizeVariantCoverage(rows.slice(0, 29)).errors.some(line => line.includes('不足') && line.includes('workbench')));
  assert.throws(() => summarizeVariantCoverage([...rows, rows[0]]), /用例编号重复/u);
});
