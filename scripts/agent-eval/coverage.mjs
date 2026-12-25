import { dimensions } from './variant-profile.mjs';
import { isDeepStrictEqual } from 'node:util';
import accepted from '../../docs/agent-eval/助手评测数据-20261202.json' with { type: 'json' };

const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

export function summarizeVariantCoverage(cases) {
  const seen = new Map(), inputs = new Set(), groups = new Map(), original = new Map(), errors = [];
  const count = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
  for (const { id, taskType, category, method, passed, dataset, inputDigest } of cases) {
    if (typeof id !== 'string' || !id.trim() || typeof passed !== 'boolean') throw new Error('用例缺少编号或布尔成绩 ' + id);
    if (dataset !== undefined && !['generalization', 'holdout'].includes(dataset)) throw new Error('未知数据集 ' + id);
    if (seen.has(id)) throw new Error('用例编号重复 ' + id);
    seen.set(id, dataset);
    const task = groups.get(taskType) || { taskType, total: 0, passed: 0, methods: {}, categories: {},
      dimensions: {}, holdout: { total: 0, passed: 0 }, generalization: { total: 0, passed: 0, distinct: 0 } };
    task.total++;
    task.passed += Number(passed);
    count(task.methods, method);
    count(task.categories, category);
    if (dataset === 'generalization') {
      if (dimensions.includes(category)) {
        const score = task.dimensions[category] ??= { total: 0, passed: 0 };
        score.total++;
        if (passed) score.passed++;
      }
      const batch = task.generalization;
      batch.total++;
      batch.passed += Number(passed);
      const key = taskType + '/' + inputDigest;
      if (!isDigest(inputDigest)) errors.push('泛化用例缺少输入摘要 ' + id);
      else if (inputs.has(key)) errors.push('泛化输入重复 ' + id);
      else { inputs.add(key); batch.distinct++; }
    } else if (dataset === 'holdout') {
      task.holdout.total++;
      task.holdout.passed += Number(passed);
    } else {
      const retained = original.get(taskType) || { methods: {}, categories: {} };
      count(retained.methods, method);
      count(retained.categories, category);
      original.set(taskType, retained);
    }
    groups.set(taskType, task);
  }
  for (const id of accepted.controlled.addedCases) {
    if (!seen.has(id) || seen.get(id) !== undefined) errors.push('缺少已验收的用例 ' + id);
  }
  if (!original.has('personal-memory.manage')) errors.push('缺少已验收的任务类型 personal-memory.manage');
  for (const { taskType, categories, methods } of accepted.controlled.tasks) {
    if (!groups.has(taskType)) { errors.push('缺少已验收的任务类型 ' + taskType); continue; }
    const group = original.get(taskType) ?? { categories: {}, methods: {} };
    for (const [expected, actual] of [[categories, group.categories], [methods, group.methods]]) {
      for (const [label, minimum] of Object.entries(expected)) {
        const covered = actual[label] || 0;
        if (covered < minimum) errors.push(`${taskType} 的「${label}」覆盖下降：${covered}/${minimum}`);
      }
    }
  }
  for (const task of groups.values()) {
    if (task.total < 30) errors.push('类型样本不足 ' + task.taskType + '：' + task.total);
    if (task.holdout.total < 30) errors.push('留出样本不足 ' + task.taskType + '：' + task.holdout.total);
    const absent = dimensions.filter(name => !task.dimensions[name]);
    if (absent.length) errors.push(task.taskType + ' 的泛化集缺少场景 ' + absent.join('、'));
    if (task.generalization.distinct < 30) errors.push('泛化输入不足 ' + task.taskType + '：' + task.generalization.distinct);
    if (task.total !== task.passed) errors.push(task.taskType + ' 通过 ' + task.passed + '/' + task.total);
    task.method = Object.keys(task.methods).join('、');
  }
  return { tasks: [...groups.values()], errors };
}

export function compareEvaluationReports(previous, current) {
  if (!Array.isArray(previous?.cases) || !previous.cases.length) throw new Error('基线报告须含逐例成绩 cases');
  const originals = new Set(), now = new Map();
  for (const row of current.cases) {
    if (typeof row?.id !== 'string' || !row.id || typeof row.passed !== 'boolean') throw new Error('本次用例缺少编号或成绩');
    if (now.has(row.id)) throw new Error('本次用例编号重复 ' + row.id);
    now.set(row.id, row);
  }
  const cases = { original: previous.cases.length, originalPassed: 0, retainedPassed: 0,
    missing: [], changed: [], regressed: [], added: [] };
  for (const row of previous.cases) {
    if (typeof row?.id !== 'string' || !row.id || typeof row.passed !== 'boolean') throw new Error('基线用例缺少编号或成绩');
    if (row.dataset === 'generalization' && !isDigest(row.inputDigest)) throw new Error('基线泛化用例缺少输入摘要 ' + row.id);
    if (originals.has(row.id)) throw new Error('基线用例编号重复 ' + row.id);
    originals.add(row.id);
    if (row.passed) cases.originalPassed++;
    const next = now.get(row.id);
    if (!next) { cases.missing.push(row.id); continue; }
    const fields = ['taskType', 'method', 'category'].filter(key => typeof row[key] !== 'string' || row[key] !== next[key]);
    if (row.dataset !== next.dataset) fields.push('dataset');
    if (row.inputDigest !== undefined && row.inputDigest !== next.inputDigest) fields.push('inputDigest');
    if (fields.length) cases.changed.push({ id: row.id, fields });
    if (row.passed && !next.passed) cases.regressed.push(row.id);
    if (row.passed && next.passed && !fields.length) cases.retainedPassed++;
  }
  cases.added = [...now.keys()].filter(id => !originals.has(id));
  const errors = [];
  if (cases.missing.length || cases.changed.length || cases.regressed.length)
    errors.push('与基线相比有用例缺席、执行口径变化或成绩退化，见逐题对照');
  function compareSnapshot(key, label) {
    const before = previous[key], after = current[key];
    if (!before) return { status: after ? '仅本次执行' : '两次均未执行' };
    if (!after) { errors.push('未复验基线中的' + label); return { status: '本次缺失' }; }
    // 仅首次补录的诊断字段单列。下一轮必须对照这些字段，历史调用的审计耗时也须保持一致。
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    const diagnostics = key === 'history' ? ['queryDifferences', 'legacyDifferences'] : ['outcomes'];
    const addedFields = diagnostics.filter(field => !Object.hasOwn(before, field) && Object.hasOwn(after, field));
    for (const field of addedFields) keys.delete(field);
    const changedFields = [...keys].filter(field => !['elapsedMs', 'ruleElapsedMs'].includes(field)
      && !isDeepStrictEqual(before[field], after[field])).sort();
    if (changedFields.length) errors.push(label + '的聚合结果有变化：' + changedFields.join('、'));
    return { status: changedFields.length ? '有差异' : addedFields.length ? '原有字段一致' : '一致', changedFields, addedFields };
  }
  return { revision: previous.revision, timestamp: previous.timestamp, cases,
    history: compareSnapshot('history', '历史库'), traces: compareSnapshot('traces', 'SDK 轨迹'), errors };
}
