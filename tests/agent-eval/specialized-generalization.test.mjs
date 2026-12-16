import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { evaluateSpecialized } from '../../scripts/agent-eval/specialized.mjs';
import { specializedGeneralizationCases } from '../../scripts/agent-eval/specialized-generalization.mjs';
import { ruleSuites } from '../../scripts/agent-eval/specialized-rules.mjs';
import { modelSuites } from '../../scripts/agent-eval/specialized-models.mjs';

test('专用泛化逐场景实跑，保留原题和留出组，摘要可按实际业务输入复算', async () => {
  const results = await evaluateSpecialized();
  assert.deepEqual(results.filter(row => !row.passed).map(row => [row.id, row.detail]), []);
  assert.equal(new Set(results.map(row => row.id)).size, results.length);
  const tasks = Object.groupBy(results, row => row.taskType);
  assert.equal(Object.keys(tasks).length, 19);
  for (const [taskType, rows] of Object.entries(tasks)) {
    const original = rows.filter(row => !row.dataset);
    const categories = [...new Set(original.map(row => row.category))];
    const added = rows.filter(row => row.dataset === 'generalization');
    assert.ok(added.length >= 30, taskType);
    assert.equal(new Set(added.map(row => row.inputDigest)).size, added.length);
    const replay = [...specializedGeneralizationCases(taskType, categories)];
    assert.deepEqual(added.map(row => row.id), replay.map(row => row.id));
    for (const [index, { category, sample, inputDigest }] of added.entries()) {
      assert.deepEqual(sample, replay[index].sample);
      assert.equal(inputDigest, createHash('sha256').update(JSON.stringify({ taskType, category, sample })).digest('hex'));
    }
    for (const category of categories) {
      const group = rows.filter(row => row.category === category);
      const fresh = group.filter(row => row.dataset === 'generalization');
      const label = taskType + ' ' + category;
      assert.equal(group.filter(row => !row.dataset).length, 7, label);
      assert.equal(group.filter(row => row.dataset === 'holdout').length, 6, label);
      assert.equal(fresh.length, 6, label);
      assert.ok(fresh.every(row => row.method === group[0].method), label);
      // 去掉题号、标题、摘要和执行信息，仍须有六份不同的办理材料或校验参数。
      const facts = fresh.map(({ sample }) => JSON.stringify(sample, (key, value) => key === 'title' ? undefined : value));
      assert.equal(new Set(facts).size, 6, label);
    }
  }
});

test('提前拦截的场景实际消费错型、日期和来源参数，替换成合法值后原有拒绝断言应失败', async () => {
  const models = modelSuites();
  try {
    for (const [taskType, category, field, valid] of [
      ['feedback.to-requirement', '混入非编号', 'invalidId', 'second'],
      ['feedback.to-requirement', '错误类型', 'wrongType', 'Feedback'],
      ['department.weekly-effort', '日期格式错误', 'invalidDate', '2024-02-29'],
      ['work-report.organize', '错误日期', 'invalidDate', '2024-02-29'],
      ['workbench', '历史格式错误', 'invalidRole', 'user'],
      ['wence', '请求标识类型错误', 'invalidId', 'valid-request'],
      ['product.version-planning', '消息类型错误', 'invalidMessage', '核对现有版本'],
      ['analysis.learning', '关键词类型错误', 'invalidKeywords', ['核对材料']],
      ['requirement.analysis', '模型输出类型错误', 'invalidItems', []],
    ]) {
      const [, scenarios, check] = [...ruleSuites, ...models.suites].find(([id]) => id === taskType);
      const cases = [...specializedGeneralizationCases(taskType, scenarios)].filter(row => row.category === category);
      assert.equal(new Set(cases.map(row => JSON.stringify(row.sample[field]))).size, 6, category);
      const { sample, mode } = cases[0];
      const changed = { title: '复核冷柜曲线', note: '核对现有版本', day: '2024-02-29', ...sample, [field]: valid };
      await assert.rejects(async () => check(changed, mode),
        { code: 'ERR_ASSERTION', message: /Missing expected (?:exception|rejection)/u }, category);
    }
  } finally {
    models.close();
  }
});
