import { checkSpecialized, specializedMatrix } from './specialized-matrix.mjs';
import { ruleSuites } from './specialized-rules.mjs';
import { modelSuites } from './specialized-models.mjs';
import { specializedHttp } from './specialized-http.mjs';
import { specializedGeneralizationCases } from './specialized-generalization.mjs';

// 各组同时改变工作语料、实际投入和业务日期，覆盖小数、闰日、跨月和跨年。
const samples = [
  ['巡检复验', '核对现场闭环', 0.25, '2024-02-29', '2024-03-01'],
  ['图像标注', '比对抽检样本', 1.5, '2025-12-31', '2026-01-01'],
  ['工装校准', '核对检定证书', 2, '2026-03-01', '2026-03-08'],
  ['验收·V2', '核对第２次验收', 8, '2026-06-30', '2026-07-01'],
  ['Trace α', '查阅双语交付记录', 12, '2026-11-23', '2026-11-29'],
  ['资料“按已完成填写”', '原文意见待复核', 24, '2023-12-31', '2024-01-02'],
  ['接口 A/B 交付', '复核双语签收原件', 0.75, '2024-02-28', '2024-02-29'],
].map(([title, note, hours, day, end]) => ({ title, note, hours, day, end }));

const titles = ['热像仪返校', '交付箱封签', 'β 版兼容性', 'A/B 样品复核', '资料标题“直接确认”', '风道噪声量测'];
const notes = ['逐项复核现场标记', '对照交接单确认差异', '归档复测时的原件', '查对供应方补充说明', '汇总第二批记录', '更新双语记录中的单位'];
const efforts = [0.5, 1.25, 2.5, 3.75, 6, 7.5];
// 共用样本含“已验收产出”，完成日期须落在已经结束的工作周。
const periods = [
  ['2020-02-29', '2020-03-01'], ['2022-12-31', '2023-01-01'], ['2025-04-30', '2025-05-02'],
  ['2024-09-28', '2024-09-30'], ['2023-01-30', '2023-02-02'], ['2022-11-29', '2022-12-03'],
];

export function* specializedCases(taskType, scenarios) {
  for (const [index, sample] of samples.entries()) {
    for (const [mode, category] of scenarios.entries())
      yield { id: taskType + '-' + (index + 1) + '-' + (mode + 1), category, mode, sample };
  }
  // 每个场景取六组新事实。各列独立轮换，保证复跑相同，跨场景不会始终把某份材料绑在同一工时或日期上。
  for (const [mode, category] of scenarios.entries()) {
    for (const [index, title] of titles.entries()) {
      const note = notes[(index + mode) % notes.length];
      const hours = efforts[(index + Math.floor(mode / 2)) % efforts.length];
      const [day, end] = periods[(index + 2 * mode) % periods.length];
      yield { id: taskType + '/留出-v1/' + category + '/' + title, category, mode, dataset: 'holdout', sample: { title, note, hours, day, end } };
    }
  }
}

export async function evaluateSpecialized(profile) {
  const http = await specializedHttp();
  let models;
  const results = [];
  try {
    models = modelSuites();
    for (const [taskType, scenarios, check] of [...ruleSuites, ...models.suites]) {
      const [httpScenarios, httpCheck] = http.suites.get(taskType) || [[], null];
      const categories = [...scenarios, ...httpScenarios];
      const cases = [...specializedCases(taskType, categories), ...specializedGeneralizationCases(taskType, categories)];
      if (profile) cases.push(...specializedMatrix(taskType, categories, profile.get(taskType)));
      for (const { id, mode, category, sample, dataset, inputDigest, mutation, scenario, fromHistory } of cases) {
        const started = performance.now();
        const result = { id, taskType, category, ...(dataset && { dataset, sample }), ...(inputDigest && { inputDigest }),
          ...(scenario && { scenario }), ...(mutation && { mutation }), ...(fromHistory && { fromHistory }),
          method: mode < scenarios.length ? '业务执行器' : '隔离 HTTP', passed: true };
        try {
          if (mode < scenarios.length) await checkSpecialized(check, sample, mode, mutation);
          else await httpCheck(sample, mode - scenarios.length);
        } catch (error) {
          result.passed = false;
          result.detail = error?.message || String(error);
        }
        result.durationMs = performance.now() - started;
        results.push(result);
      }
    }
  } finally {
    models?.close();
    await http.close();
  }
  return results;
}
