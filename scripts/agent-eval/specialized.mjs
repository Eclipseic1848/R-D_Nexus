import { ruleSuites } from './specialized-rules.mjs';
import { modelSuites } from './specialized-models.mjs';
import { specializedHttp } from './specialized-http.mjs';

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

export async function evaluateSpecialized() {
  const http = await specializedHttp();
  let models;
  const results = [];
  try {
    models = modelSuites();
    for (const [taskType, scenarios, check] of [...ruleSuites, ...models.suites]) {
      const [httpScenarios, httpCheck] = http.suites.get(taskType) || [[], null];
      for (const [index, sample] of samples.entries()) {
        for (const [mode, category] of [...scenarios, ...httpScenarios].entries()) {
          const started = performance.now();
          const result = { id: taskType + '-' + (index + 1) + '-' + (mode + 1), taskType, category,
            method: mode < scenarios.length ? '业务执行器' : '隔离 HTTP', passed: true };
          try {
            if (mode < scenarios.length) await check(sample, mode);
            else await httpCheck(sample, mode - scenarios.length);
          } catch (error) {
            result.passed = false;
            result.detail = error?.message || String(error);
          }
          result.durationMs = performance.now() - started;
          results.push(result);
        }
      }
    }
  } finally {
    models?.close();
    await http.close();
  }
  return results;
}
