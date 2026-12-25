import assert from 'node:assert/strict';
import test from 'node:test';
import { dimensions, taskProfile } from '../../scripts/agent-eval/variant-profile.mjs';
import { registeredContexts } from '../../scripts/agent-eval/registered-fixtures.mjs';
import { generalizationCases, registeredMatrix, registeredInput } from '../../scripts/agent-eval/registered-generalization.mjs';
import { specializedMatrix, checkSpecialized } from '../../scripts/agent-eval/specialized-matrix.mjs';
import { summarizeVariantCoverage } from '../../scripts/agent-eval/coverage.mjs';

test('历史分布只取有效组的计数，按业务合并单次办理和会话，不保留原文', () => {
  const group = { rows: 2, turns: 4, valid: 2, message: '不应保留的原文' };
  const profile = taskProfile({ byType: {
    'workflow/governance.review': group, 'assistant-run/governance.note': { ...group, turns: 2 },
    'requirement-analysis': group, 'workflow/knowledge.search': { ...group, valid: 0 },
  } });
  assert.deepEqual(Object.fromEntries(profile), {
    'governance.review': { rows: 4, valid: 4, turns: 6 }, 'requirement.analysis': { rows: 2, valid: 2, turns: 4 },
  });
  assert.throws(() => taskProfile({ byType: { wence: { ...group, turns: '4' } } }), /轮次/u);
  assert.throws(() => taskProfile({}), /byType/u);
});

test('通用任务每种历史形态都增加八个不同输入，旧题和留出题不能替代缺少的泛化场景', () => {
  for (const taskType of Object.keys(registeredContexts)) {
    for (const turns of [1, 2]) {
      const rows = registeredMatrix(taskType, { rows: 1, valid: 1, turns });
      assert.deepEqual(rows.map(row => row.category), dimensions);
      assert.equal(rows.find(row => row.fromHistory).followUp, turns > 1);
      const cases = [...generalizationCases(taskType), ...rows].map(row => ({
        ...row, taskType, passed: true, method: '隔离 HTTP', inputDigest: registeredInput(taskType, row).inputDigest,
      }));
      const { tasks: [task] } = summarizeVariantCoverage(cases);
      assert.equal(task.generalization.distinct, 48);
      const reduced = cases.map(row => row.category === '对抗性输入' ? { ...row, dataset: 'holdout' } : row);
      assert.ok(summarizeVariantCoverage(reduced).errors.some(line => line.includes('泛化集缺少场景 对抗性输入')));
      assert.throws(() => summarizeVariantCoverage([{ ...cases[0], passed: 1 }]), /布尔成绩/u);
      assert.throws(() => summarizeVariantCoverage([{ ...cases[0], dataset: 'other' }]), /未知数据集/u);
    }
  }
});

test('专用任务按场景名匹配，缺失和错型须改变实际参数，跳过传参的执行器不能通过', async () => {
  const scenarios = ['中心问策', '无对应中心', '同请求重试', '历史续问', '岗位工具仅核对可见提测单'];
  const build = profile => [...specializedMatrix('wence', scenarios, profile)];
  const rows = build({ rows: 1, turns: 2 });
  assert.equal(new Set(rows.map(row => row.inputDigest)).size, dimensions.length);
  assert.deepEqual(rows.filter((row, i) => row.inputDigest !== build()[i].inputDigest).map(row => row.category), ['组合任务']);
  assert.throws(() => [...specializedMatrix('wence', scenarios.slice(0, -1))], /缺少场景/u);
  const fields = [];
  const check = (_, mode, vary) => {
    const values = vary({ requestId: 'query-request' });
    fields.push(values);
    if (typeof values.requestId !== 'string') throw Object.assign(new Error('无效请求'), { status: 400 });
  };
  for (const { mutation } of rows.filter(row => row.mutation)) {
    await checkSpecialized(check, {}, 0, mutation);
    await assert.rejects(checkSpecialized(() => {}, {}, 0, mutation));
  }
  assert.deepEqual(fields, [{}, { requestId: 'query-request', clientView: { selected: true, page: 12 } }, { requestId: false }]);
});
