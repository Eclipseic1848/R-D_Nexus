import { readFileSync } from 'node:fs';

// 独立的已验收清单可以发现整个执行器测试组被移除的情况。
const baseline = JSON.parse(readFileSync(new URL('../../docs/agent-eval/助手评测数据-20261201.json', import.meta.url), 'utf8')).matrix;

export function summarizeVariantCoverage(cases) {
  const seen = new Set(), groups = new Map(), errors = [];
  for (const { id, taskType, category, method, passed } of cases) {
    if (seen.has(id)) throw new Error('用例编号重复 ' + id);
    seen.add(id);
    const task = groups.get(taskType) || { taskType, total: 0, passed: 0, methods: {}, categories: {} };
    task.total++;
    task.passed += Number(passed);
    task.methods[method] = (task.methods[method] || 0) + 1;
    task.categories[category] = (task.categories[category] || 0) + 1;
    groups.set(taskType, task);
  }
  for (const { task } of baseline) {
    if (!groups.has(task)) errors.push('缺少已验收的任务类型 ' + task);
  }
  for (const task of groups.values()) {
    if (task.total < 30) errors.push('类型样本不足 ' + task.taskType + '：' + task.total);
    if (task.total !== task.passed) errors.push(task.taskType + ' 通过 ' + task.passed + '/' + task.total);
    task.method = Object.keys(task.methods).join('、');
  }
  return { tasks: [...groups.values()], errors };
}
