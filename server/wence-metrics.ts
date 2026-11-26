import { amountInCents, quoteNumber } from './money.ts';
import { shanghaiDate, validCalendarDate } from './time.mjs';
import { isA } from './catalog.mjs';
import { label, strings } from './wence-scope.ts';
import type { WenceRecord } from './wence-scope.ts';
import { containsOrganization } from '../shared/account-roles.mjs';

const text = (value: unknown) => typeof value === 'string' ? value : '';
function dateOnly(value: unknown) {
  if (validCalendarDate(value)) return value as string;
  return typeof value === 'string' && value.includes('T') && Number.isFinite(Date.parse(value)) ? shanghaiDate(value) : '';
}
const reference = (row: WenceRecord) => ({ id: row.id, title: label(row) });
const status = (row: WenceRecord, byId: Map<string, WenceRecord>) =>
  strings(row.data.currentStatus).map(id => byId.has(id) ? label(byId.get(id)!) : id)[0] || '';
const range = (from: string, to: string, date: string) => !!date && date >= from && date <= to;

function coveredTime(intervals: [number, number][]) {
  let last = -Infinity, milliseconds = 0;
  for (const [start, end] of intervals.sort(([left], [right]) => left - right)) {
    if (end <= last) continue;
    milliseconds += end - Math.max(start, last);
    last = end;
  }
  return milliseconds / 3_600_000;
}

export function personnelView(records: WenceRecord[], today: string, start: string, end: string, person?: string, organization?: string) {
  const byId = new Map(records.map(row => [row.id, row]));
  const scopedOrg = (value: unknown) => !organization || strings(value).some(id => containsOrganization(organization, id, records));
  const employees = new Set(records.filter(row => row.type === 'Employment' && scopedOrg(row.data.employmentUnit))
    .flatMap(row => strings(row.data.assignmentAgent)));
  const scoped = records.filter(row => row.type === 'Person' && (!person || row.id === person)
    && (employees.has(row.id) || scopedOrg(row.data.belongsToOrg)));
  const roster = new Map(scoped.map(row => [row.id, row]));
  const active = new Map<string, WenceRecord[]>();
  for (const row of records) {
    const date = dateOnly(row.data.effectiveFrom);
    const until = dateOnly(row.data.effectiveTo);
    if (row.type !== 'Employment' || !scopedOrg(row.data.employmentUnit) || !date || date > today || (until && today >= until)
      || /终止|离职|失效|撤销|作废/u.test(status(row, byId))) continue;
    for (const id of strings(row.data.assignmentAgent)) {
      if (!roster.has(id)) continue;
      active.set(id, [...(active.get(id) ?? []), row]);
    }
  }
  const workload = records.filter(row => ['WorkAllocation', 'WorkLog', 'LeaveRequest', 'TrainingActivity', 'SupportActivity'].includes(row.type)
    && !/驳回|退回|取消|作废/u.test(status(row, byId))).flatMap(row => {
    const ids = strings(row.data.workAssignee ?? row.data.assignmentAgent ?? row.data.ownedBy);
    const assigned = ids.filter(id => roster.has(id));
    const from = dateOnly(row.data.reportedDate ?? row.data.effectiveFrom ?? row.data.plannedStart ?? row.data.actualStart);
    const to = dateOnly(row.data.effectiveTo ?? row.data.plannedEnd ?? row.data.actualEnd) || from;
    if (!assigned.length || !from || from > end || to < start) return [];
    const begin = row.data.plannedStart ?? row.data.actualStart ?? row.data.effectiveFrom;
    const finish = row.data.plannedEnd ?? row.data.actualEnd ?? row.data.effectiveTo;
    const startTime = typeof begin === 'string' && begin.includes('T') ? Date.parse(begin) : NaN;
    const endTime = typeof finish === 'string' && finish.includes('T') ? Date.parse(finish) : NaN;
    const inRangeStart = Date.parse(start + 'T00:00:00+08:00');
    const inRangeEnd = Date.parse(end + 'T00:00:00+08:00') + 86_400_000;
    const clippedStart = Math.max(inRangeStart, startTime), clippedEnd = Math.min(inRangeEnd, endTime);
    const interval: [number, number] | null = clippedStart < clippedEnd ? [clippedStart, clippedEnd] : null;
    return [{ ...reference(row), type: row.type, from, to, personnel: assigned, interval,
      hours: row.data.effortValue ?? null, unit: row.data.effortUnit ?? null, status: status(row, byId),
      work: strings(row.data.workFor).filter(id => byId.has(id)) }];
  });
  const staff = [...active].map(([id, jobs]) => ({ ...reference(roster.get(id)!), employment: jobs.map(reference),
    teams: [...new Set(jobs.flatMap(job => strings(job.data.employmentUnit)))].flatMap(orgId => byId.has(orgId) ? [reference(byId.get(orgId)!)] : []) }));
  const incomplete = scoped.filter(row => !active.has(row.id)
    && !records.some(job => job.type === 'Employment' && strings(job.data.assignmentAgent).includes(row.id)
      && scopedOrg(job.data.employmentUnit) && validCalendarDate(job.data.effectiveFrom))).map(reference);
  const staffing = staff.map(row => {
    const allocations = workload.filter(item => item.personnel.includes(row.id) && item.type !== 'WorkLog');
    const logs = workload.filter(item => item.personnel.includes(row.id) && item.type === 'WorkLog');
    const scheduled = allocations.filter(item => item.type !== 'LeaveRequest');
    const leaves = allocations.filter(item => item.type === 'LeaveRequest' && /批准|同意|生效/u.test(item.status) && !/未|待/u.test(item.status));
    const intervals = (items: typeof allocations) => items.flatMap(item => item.interval ? [item.interval] : []);
    const occupied = intervals([...scheduled, ...leaves]);
    const reportedHours = logs.filter(item => ['h', 'hour', '小时', '人时'].includes(String(item.unit)))
      .reduce((total, item) => total + (quoteNumber(item.hours) ?? 0), 0);
    return { id: row.id, scheduledTimedHours: coveredTime(intervals(scheduled)),
      approvedLeaveTimedHours: coveredTime(intervals(leaves)), totalReservedTimedHours: coveredTime(occupied),
      dateOnlyOrUnconfirmed: allocations.filter(item => !item.interval || (item.type === 'LeaveRequest' && !leaves.includes(item))).map(item => item.id),
      actualReportedHours: logs.length ? reportedHours : null, actualLogCount: logs.length };
  });
  const refs = [...staff, ...staff.flatMap(row => [...row.employment, ...row.teams]), ...incomplete, ...workload].map(row => row.id);
  return { snapshot: today, from: start, through: end, rosterPeople: scoped.length,
    confirmedPeople: !staff.length && incomplete.length ? null : staff.length,
    unverifiedPeople: incomplete.length, staff, unverified: incomplete, workload,
    staffing, availableHours: null, availability: '人员工作日历和应出勤工时待核对，未登记工作不能算空闲。',
    references: [...new Set(refs)] };
}

function moneyText(cents: bigint) {
  const amount = cents < 0n ? -cents : cents;
  return (cents < 0n ? '-' : '') + (amount / 100n) + '.' + String(amount % 100n).padStart(2, '0');
}

export function financeView(records: WenceRecord[], from: string, to: string, project?: string) {
  const byId = new Map(records.map(row => [row.id, row]));
  const projects = records.filter(row => isA(row.type, 'Project') && (!project || project === row.id));
  const projectIds = new Set(projects.map(row => row.id));
  const ledger = records.filter(row => isA(row.type, 'FinancialRecord') && !['CompensationRecord', 'FeeObligation'].includes(row.type))
    .filter(row => !project || strings(row.data.amountFor).includes(project));
  const missing: { id: string; title: string; reason: string }[] = [];
  const prepared = ledger.flatMap(row => {
    const period = byId.get(strings(row.data.inPeriod)[0]);
    const begin = dateOnly(period?.data.periodStart);
    const finish = dateOnly(period?.data.periodEnd);
    const day = dateOnly(row.data.confirmedDate ?? row.data.paymentOn ?? row.data.recordedAt ?? row.data.effectiveFrom
      ?? (row.type === 'CostAllocation' ? row.createdAt : undefined));
    if (begin && finish ? begin > to || finish <= from : day && !range(from, to, day)) return [];
    const amount = quoteNumber(row.data.amount);
    const currency = text(row.data.currency);
    const kind = row.type === 'CostRecord' ? '实际成本' : row.type === 'CostAllocation' ? '成本分摊'
      : row.type === 'Budget' ? '预算' : text(row.data.amountKind);
    if (!['实际成本', '成本分摊', '预算', '已确认收入', '合同额', '阶段结算收入', '回款'].includes(kind)) return [];
    const confirmed = row.frozen && ['已确认', '已批准', '已生效', '已发布'].includes(status(row, byId));
    const partialPeriod = begin && finish && (begin < from || finish > new Date(Date.parse(to) + 86400_000).toISOString().slice(0, 10));
    if (amount === null || !/^[A-Z]{3}$/u.test(currency) || (!day && !begin) || partialPeriod || !confirmed) {
      missing.push({ ...reference(row), reason: !confirmed ? '待确认' : partialPeriod ? '统计期间部分重叠' : '缺金额、币种或期间' });
      return [];
    }
    const owners = strings(row.data.amountFor);
    return [{ row, kind, currency, cents: amountInCents(amount), owners }];
  });
  const costKeys = new Set(prepared.filter(item => item.kind === '实际成本').map(item => item.row.id));
  const totals = [...new Set(prepared.map(item => item.currency))].map(currency => {
    const rows = prepared.filter(item => item.currency === currency);
    const centerCosts = rows.filter(item => item.kind === '实际成本' || (item.kind === '成本分摊'
      && !strings(item.row.data.allocatedFromCost).some(id => costKeys.has(id))));
    const income = rows.filter(item => item.kind === '已确认收入');
    const projectCost = centerCosts.filter(item => item.owners.some(id => projectIds.has(id)));
    const sum = (values: typeof rows) => values.reduce((total, row) => total + row.cents, 0n);
    const money = (kind: string) => moneyText(sum(rows.filter(item => item.kind === kind)));
    const projectSummary = projects.map(row => {
      const receipts = income.filter(item => item.owners.includes(row.id));
      const direct = rows.filter(item => item.kind === '实际成本' && item.owners.includes(row.id));
      const directIds = new Set(direct.map(item => item.row.id));
      const allocations = rows.filter(item => item.kind === '成本分摊' && item.owners.includes(row.id)
        && !strings(item.row.data.allocatedFromCost).some(id => directIds.has(id)));
      const expense = [...direct, ...allocations];
      const budgets = rows.filter(item => item.kind === '预算' && item.owners.includes(row.id));
      const matching = ledger.filter(item => strings(item.data.amountFor).includes(row.id));
      const costOnly = matching.some(item => /^(仅|只)(核算|记|考核)(实际)?成本$/u.test(text(item.data.accountingBasis).trim()));
      const pendingIncome = matching.some(item => ['已确认收入', '合同额', '阶段结算收入'].includes(text(item.data.amountKind)))
        || strings(row.data.hasCustomer).length > 0;
      return { ...reference(row), income: receipts.length ? moneyText(sum(receipts)) : null,
        costs: expense.length ? moneyText(sum(expense)) : null,
        budget: budgets.length ? moneyText(sum(budgets)) : null,
        budgetDifference: budgets.length && expense.length ? moneyText(sum(expense) - sum(budgets)) : null,
        accounting: receipts.length && expense.length ? '有已确认收支' : receipts.length ? '待核对成本'
          : costOnly ? '仅核算成本' : pendingIncome ? '待核对收入' : '收入归属待核实',
        balance: receipts.length && expense.length ? moneyText(sum(receipts) - sum(expense)) : null };
    });
    const scopedIncome = sum(income);
    const knownProjects = projectSummary.filter(row => row.balance !== null);
    return { currency, income: moneyText(scopedIncome), actualCosts: moneyText(sum(centerCosts)),
      internalOrUnallocatedCosts: moneyText(sum(centerCosts) - sum(projectCost)), budget: money('预算'),
      contractTotal: money('合同额'), stageSettlement: money('阶段结算收入'), collected: money('回款'),
      recordedCenterBalance: income.length && centerCosts.length ? moneyText(scopedIncome - sum(centerCosts)) : null,
      projects: projectSummary, projectsWithCalculableBalance: knownProjects.length };
  });
  return { from, through: to, totals, unconfirmed: missing, fullCoverageVerified: false,
    references: [...new Set([...projects.map(row => row.id), ...prepared.map(item => item.row.id), ...missing.map(row => row.id)])] };
}
