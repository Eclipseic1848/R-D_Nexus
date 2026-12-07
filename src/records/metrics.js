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

const financialTypes = new Set(['Budget', 'CostRecord', 'FinancialRecord', 'CostAllocation', 'FeeObligation', 'ValueClaim']);
const live = record => !record.archived && !record.deleted;
const financial = record => live(record) && financialTypes.has(record.type);

export function financialGroups(records, context) {
  const byId = new Map(records.map(record => [record.id, record]));
  const periodOf = record => {
    const source = byId.get(record.data.allocatedFromCost);
    return record.data.inPeriod || (record.type === 'CostAllocation' && source?.type === 'CostRecord' && live(source) ? source.data.inPeriod : '') || '';
  };
  const owner = context?.data.amountFor;
  const period = context && periodOf(context);
  const groups = new Map();
  for (const record of records.filter(financial)) {
    const d = record.data;
    const recordPeriod = periodOf(record);
    if (context && record.id !== context.id && (!owner || !period || d.amountFor !== owner || recordPeriod !== period)) continue;
    const currency = d.currency || '未填币种';
    const tax = d.taxBasis || '未填税口径';
    const basis = d.accountingBasis || '';
    const key = JSON.stringify([record.type, currency, tax, recordPeriod, basis, d.amountFor || '']);
    if (!groups.has(key)) groups.set(key, { key, type: record.type, currency, tax, basis, owner: d.amountFor, period: recordPeriod, records: [], amount: 0 });
    const group = groups.get(key); group.records.push(record); if (Number.isFinite(d.amount)) group.amount = Math.round((group.amount + d.amount) * 100) / 100;
  }
  return [...groups.values()];
}

export function applicationCasesFor(records, context) {
  const cases = records.filter(record => live(record) && record.type === 'ApplicationCase');
  if (!context) return cases;
  const { submissionFor, examinationCase, feeCase, certificateCase, certificateFor } = context.data;
  const applicationIds = [context.id, submissionFor, examinationCase, feeCase, certificateCase, ...array(certificateFor)];
  return cases.filter(record => applicationIds.includes(record.id)
    || record.data.applicationSubject === context.id || array(record.data.supportedBy).includes(context.id));
}
