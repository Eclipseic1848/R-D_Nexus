const array = value => value == null ? [] : Array.isArray(value) ? value : [value];
export function qualitySummary(records, planId) {
  const plan = records.find(r => r.id === planId);
  if (!plan) return null;
  const cases = [...new Set(array(plan.data.planCase))];
  const executions = records.filter(r => r.type === 'TestExecution' && array(r.data.executionPlan).includes(planId) && !r.archived);
  const ids = new Set(executions.map(r => r.id));
  const latest = new Map();
  for (const result of records.filter(r => r.type === 'TestResult' && !r.archived && ids.has(r.data.resultOfExecution)).sort((a, b) => Date.parse(a.data.recordedAt || a.createdAt) - Date.parse(b.data.recordedAt || b.createdAt))) {
    if (cases.includes(result.data.resultForCase)) latest.set(result.data.resultForCase, result);
  }
  const rows = cases.map(id => ({ id, result: latest.get(id), code: String(latest.get(id)?.data.resultCode || 'NotRun').toLowerCase() }));
  const count = code => rows.filter(r => r.code === code).length;
  const passed = count('pass'), failed = count('fail'), blocked = count('blocked'), notRun = rows.length - passed - failed - blocked;
  const executed = passed + failed;
  return { plan, rows, total: cases.length, passed, failed, blocked, notRun, executed, coverage: cases.length ? executed / cases.length : null, passRate: executed ? passed / executed : null };
}

export function financialGroups(records) {
  const groups = new Map();
  for (const record of records.filter(r => ['Budget', 'CostRecord', 'FinancialRecord', 'CostAllocation'].includes(r.type) && !r.archived)) {
    const d = record.data;
    const key = [record.type, d.currency || '未填币种', d.taxBasis || '未填税口径', d.inPeriod || '', d.accountingBasis || '', d.amountFor || ''].join('|');
    if (!groups.has(key)) groups.set(key, { key, type: record.type, currency: d.currency || '未填币种', tax: d.taxBasis || '未填税口径', records: [], amount: 0 });
    const group = groups.get(key); group.records.push(record); if (Number.isFinite(d.amount)) group.amount = Math.round((group.amount + d.amount) * 100) / 100;
  }
  return [...groups.values()];
}
