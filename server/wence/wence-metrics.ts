import { amountInCents, quoteNumber } from '../finance/money.ts';
import { nextCalendarDate, shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';
import { isA } from '../ontology/catalog.mjs';
import { label, strings } from './wence-scope.ts';
import type { WenceRecord } from './wence-scope.ts';
import { containsOrganization } from '../../shared/organization/account-roles.mjs';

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

export function effortHours(value: unknown, unit: unknown) {
  return ['person-hour', 'h', 'hour', '小时', '人时'].includes(String(unit)) ? quoteNumber(value) : null;
}

export function isExpectedAttendance(data: WenceRecord['data'], conceptName: (id: string) => unknown) {
  return text(data.recordBasis).trim() === '应出勤工时'
    || strings(data.classifiedAs).some(id => conceptName(id) === '应出勤工时');
}

// 应出勤汇总必须指向一个人，并且完整覆盖查询期间。实到工时不能充当分母。
function capacityFor(records: WenceRecord[], byId: Map<string, WenceRecord>, id: string, start: string, until: string) {
  const calendars = records.flatMap(row => {
    if (row.type !== 'AttendanceSummary' || row.data.isComplete !== true || status(row, byId) !== '已确认'
      || strings(row.data.aboutEntity).length !== 1 || strings(row.data.aboutEntity)[0] !== id) return [];
    if (!isExpectedAttendance(row.data, key => byId.get(key)?.data.nameZh)) return [];
    const period = byId.get(strings(row.data.inPeriod)[0]);
    const from = dateOnly(row.data.effectiveFrom ?? period?.data.periodStart);
    const to = dateOnly(row.data.effectiveTo ?? period?.data.periodEnd);
    const hours = effortHours(row.data.effortValue, row.data.effortUnit);
    return from && from < to && from < until && to > start ? [{ id: row.id, from, to, hours }] : [];
  }).sort((a, b) => a.from.localeCompare(b.from));
  let next = start, hours = 0;
  for (const row of calendars) {
    if (row.from !== next || row.hours === null) return { hours: null, sources: calendars.map(item => item.id) };
    next = row.to;
    hours += row.hours;
  }
  return { hours: next === until ? hours : null, sources: calendars.map(row => row.id) };
}

// 假设候选空档都可用，先保留不可挪动的占用，两案只改变原工作与新增支援的优先顺序。
function compareSupport(original: number, support: number, gap: number, fixedHours: number) {
  const round = (hours: number) => Number(hours.toFixed(10));
  const plan = (moved: number) => ({
    originalHours: round(original - moved), supportHours: round(Math.min(support, gap + moved)),
    deferOriginal: round(moved), deferSupport: round(Math.max(0, support - gap - moved)),
  });
  return { fixedHours: round(fixedHours), prioritizeSupport: plan(Math.min(original, Math.max(0, support - gap))), keepOriginal: plan(0) };
}

export function personnelView(records: WenceRecord[], today: string, start: string, end: string, person?: string, organization?: string, supportHours?: number) {
  const byId = new Map(records.map(row => [row.id, row]));
  const scopedOrg = (value: unknown) => !organization || strings(value).some(id => containsOrganization(organization, id, records));
  const employees = new Set(records.filter(row => row.type === 'Employment' && scopedOrg(row.data.employmentUnit))
    .flatMap(row => strings(row.data.assignmentAgent)));
  const scoped = records.filter(row => row.type === 'Person' && (!person || row.id === person)
    && (employees.has(row.id) || scopedOrg(row.data.belongsToOrg)));
  const roster = new Map(scoped.map(row => [row.id, row]));
  const active = new Map<string, WenceRecord[]>();
  const inactive = new Map<string, WenceRecord[]>();
  for (const row of records) {
    const date = dateOnly(row.data.effectiveFrom);
    const until = dateOnly(row.data.effectiveTo);
    if (row.type !== 'Employment' || !scopedOrg(row.data.employmentUnit) || !date
      || (row.data.effectiveTo && (!until || until <= date)) || /草稿|待确认|待复核|申请中/u.test(status(row, byId))) continue;
    const group = date > today || (until && today >= until) || /终止|离职|失效|撤销|作废/u.test(status(row, byId)) ? inactive : active;
    for (const id of strings(row.data.assignmentAgent)) {
      if (!roster.has(id)) continue;
      group.set(id, [...(group.get(id) ?? []), row]);
    }
  }
  const until = nextCalendarDate(end);
  const midnight = (day: string) => Date.parse(day + 'T00:00:00+08:00');
  const inRangeStart = midnight(start), inRangeEnd = midnight(until);
  const sharedActivities: WenceRecord[] = scoped.flatMap(person => (person.wenceSharedStaffing ?? []).map(activity => ({
    ...activity, id: '', data: { ...activity.data, participatedBy: person.id },
  })));
  const workload = [...records, ...sharedActivities].filter(row => ['WorkAllocation', 'WorkLog', 'LeaveRequest', 'TrainingActivity', 'SupportActivity'].includes(row.type)
    && !/驳回|退回|取消|作废/u.test(status(row, byId))).flatMap(row => {
    const ids = row.type === 'TrainingActivity' || row.type === 'SupportActivity'
      ? strings(row.data.participatedBy ?? (row.type === 'SupportActivity' ? row.data.ownedBy : undefined))
      : strings(row.data.workAssignee ?? row.data.assignmentAgent ?? row.data.ownedBy);
    const assigned = ids.filter(id => roster.has(id));
    const log = row.type === 'WorkLog';
    if (log && !['已提交', '待评审', '已确认'].includes(status(row, byId))) return [];
    const begin = log ? row.data.reportedDate : row.data.effectiveFrom ?? row.data.actualStart ?? row.data.plannedStart;
    const finish = log ? begin : row.data.effectiveTo ?? row.data.actualEnd ?? row.data.plannedEnd;
    const from = dateOnly(begin);
    const finishDay = dateOnly(finish) || from;
    let exclusiveTo = !log && row.data.effectiveTo && validCalendarDate(finish) ? finishDay : finishDay && nextCalendarDate(finishDay);
    if (!assigned.length || !from || from > end || exclusiveTo <= start || exclusiveTo <= from) return [];
    const timedStart = row.data.actualStart ?? row.data.plannedStart ?? begin;
    const timedEnd = row.data.actualEnd ?? row.data.plannedEnd ?? finish;
    const startTime = typeof timedStart === 'string' && timedStart.includes('T') ? Date.parse(timedStart) : NaN;
    const endTime = typeof timedEnd === 'string' && timedEnd.includes('T') ? Date.parse(timedEnd) : NaN;
    const ended = row.type === 'WorkAllocation' && status(row, byId) === '已结束';
    const released = ended ? row.allocationEndedAt : undefined;
    const unknownEnd = ended && released === undefined;
    if (unknownEnd && start > shanghaiDate()) return [];
    const partial = released !== undefined && released < midnight(exclusiveTo);
    if (released !== undefined) {
      if (released <= Math.max(inRangeStart, Number.isFinite(startTime) ? startTime : midnight(from))) return [];
      if (partial) exclusiveTo = nextCalendarDate(shanghaiDate(released - 1));
    }
    const clippedStart = Math.max(inRangeStart, startTime), clippedEnd = Math.min(inRangeEnd, endTime, released ?? Infinity);
    if (!log && (endTime <= inRangeStart || startTime >= inRangeEnd)) return [];
    const interval: [number, number] | null = !unknownEnd && clippedStart < clippedEnd ? [clippedStart, clippedEnd] : null;
    const work = strings(row.data.workFor ?? row.data.aboutEntity).filter(id => byId.has(id));
    const projects = [...new Set(work.flatMap(id => {
      const linked = byId.get(id)!;
      return isA(linked.type, 'Project') ? [id] : strings(linked.data.taskInProject).filter(key => isA(byId.get(key)?.type ?? '', 'Project'));
    }))];
    // 排期核算采用不含结束日的边界，明细展示实际覆盖的最后一天。
    const to = shanghaiDate(midnight(exclusiveTo) - 1);
    return [{ id: row.id || null, title: label(row), type: row.type, from, to, personnel: assigned, interval,
      hours: unknownEnd || partial ? null : row.data.effortValue ?? null, unit: row.data.effortUnit ?? null, status: status(row, byId),
      work, projects, exclusiveTo }];
  });
  const staff = [...active].map(([id, jobs]) => ({ ...reference(roster.get(id)!), employment: jobs.map(reference),
    teams: [...new Set(jobs.flatMap(job => strings(job.data.employmentUnit)))].flatMap(orgId => byId.has(orgId) ? [reference(byId.get(orgId)!)] : []) }));
  const incomplete = scoped.filter(row => !active.has(row.id) && !inactive.has(row.id)).map(reference);
  const outsideEffectiveDates = [...inactive].filter(([id]) => !active.has(id))
    .map(([id, jobs]) => ({ ...reference(roster.get(id)!), employment: jobs.map(reference) }));
  let supportOptions: ReturnType<typeof compareSupport> | undefined;
  const staffing = staff.map(row => {
    const allocations = workload.filter(item => item.personnel.includes(row.id) && item.type !== 'WorkLog');
    const logs = workload.filter(item => item.personnel.includes(row.id) && item.type === 'WorkLog');
    const scheduled = allocations.filter(item => item.type !== 'LeaveRequest' && !/草稿|待确认|申请中/u.test(item.status));
    const leaves = allocations.filter(item => item.type === 'LeaveRequest' && /批准|同意|生效/u.test(item.status) && !/未|待/u.test(item.status));
    const intervals = (items: typeof allocations) => items.flatMap(item => item.interval ? [item.interval] : []);
    const reserved = [...scheduled, ...leaves];
    const timedHours = coveredTime(intervals(reserved));
    const hours = logs.map(item => effortHours(item.hours, item.unit));
    const calendar = capacityFor(records, byId, row.id, start, until);
    // 日期排期只登记总工时。跨查询边界或与其他安排相交时，无法从现有记录分摊或去重。
    const dateOnly = reserved.filter(item => !item.interval);
    const fixed = (item: typeof reserved[number]) => item.type !== 'WorkAllocation' || item.status !== '已生效';
    const compare = supportHours !== undefined && row.id === person;
    let fixedHours = compare ? coveredTime(intervals(reserved.filter(fixed))) : 0;
    let bookedHours: number | null = timedHours;
    for (const item of dateOnly) {
      const effort = effortHours(item.hours, item.unit);
      if (effort === null || item.from < start || item.exclusiveTo > until
        || reserved.some(other => item !== other && item.from < other.exclusiveTo && other.from < item.exclusiveTo)) {
        bookedHours = null;
        break;
      }
      bookedHours += effort;
      if (compare && fixed(item)) fixedHours += effort;
    }
    const candidateGapHours = calendar.hours !== null && bookedHours !== null && reserved.length > 0 && reserved.length === allocations.length
      ? Math.max(0, calendar.hours - bookedHours) : null;
    if (compare && candidateGapHours !== null && bookedHours !== null
      && calendar.hours !== null && bookedHours <= calendar.hours) {
      // 已批准请假、培训和已有支持互相重叠时只保留一次，不能挪作新增支援。
      supportOptions = compareSupport(bookedHours - fixedHours, supportHours, candidateGapHours, fixedHours);
    }
    return { id: row.id, scheduledTimedHours: coveredTime(intervals(scheduled)),
      approvedLeaveTimedHours: coveredTime(intervals(leaves)), totalReservedTimedHours: timedHours, bookedHours,
      dateOnlyOrUnconfirmed: allocations.filter(item => !item.interval || !reserved.includes(item)).flatMap(item => item.id ? [item.id] : []),
      availableHours: calendar.hours, calendarSources: calendar.sources,
      candidateGapHours,
      actualReportedHours: hours.length && hours.every(h => h !== null) ? hours.reduce((sum, h) => sum + h, 0) : null,
      actualLogCount: logs.length, affectedProjects: [...new Set(scheduled.flatMap(item => item.projects))].map(id => reference(byId.get(id)!)) };
  });
  const refs = [...staff, ...staff.flatMap(row => [...row.employment, ...row.teams]), ...incomplete,
    ...outsideEffectiveDates.flatMap(row => [row, ...row.employment]), ...workload].map(row => row.id)
    .concat(workload.flatMap(item => [...item.work, ...item.projects]), staffing.flatMap(item => item.calendarSources));
  const availableHours = !incomplete.length && staffing.length && staffing.every(item => item.availableHours !== null)
    ? staffing.reduce((sum, item) => sum + item.availableHours!, 0) : null;
  const availability = availableHours !== null ? '按已确认应出勤工时和已知占用核算，可能的空档须由本人或负责人确认。'
    : !staffing.length ? `${today} 未查到有效任职，暂不能核算人员负荷。`
    : person ? `${start} 至 ${end} 缺少完整的个人应出勤工时，未登记工作不能算空闲。`
    : `团队应出勤合计待核对，${staffing.length} 名在岗人员中有 ${staffing.filter(item => item.availableHours !== null).length} 人的应出勤完整。`;
  return { snapshot: today, from: start, through: end, rosterPeople: scoped.length,
    confirmedPeople: !staff.length && incomplete.length ? null : staff.length,
    unverifiedPeople: incomplete.length, staff, unverified: incomplete, outsideEffectiveDates, workload,
    staffing, availableHours, availability, ...(supportOptions && { supportOptions }),
    references: [...new Set(refs.filter((id): id is string => id !== null))] };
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
  const totals = [...new Set(prepared.map(item => item.currency))].map(currency => {
    const rows = prepared.filter(item => item.currency === currency);
    const costs = rows.filter(item => item.kind === '实际成本');
    const costKeys = new Set(costs.map(item => item.row.id));
    const centerCosts = rows.filter(item => item.kind === '实际成本' || (item.kind === '成本分摊'
      && !strings(item.row.data.allocatedFromCost).some(id => costKeys.has(id))));
    const income = rows.filter(item => item.kind === '已确认收入');
    const belongsToProject = (item: typeof rows[number]) => item.owners.some(id => projectIds.has(id));
    const allocatedByCost = new Map<string, bigint>();
    for (const item of rows) {
      if (item.kind !== '成本分摊' || !belongsToProject(item)) continue;
      const costId = strings(item.row.data.allocatedFromCost).find(id => costKeys.has(id));
      if (costId) allocatedByCost.set(costId, (allocatedByCost.get(costId) ?? 0n) + item.cents);
    }
    const sum = (values: typeof rows) => values.reduce((total, row) => total + row.cents, 0n);
    const internalCost = centerCosts.filter(item => !belongsToProject(item)).reduce((total, item) =>
      total + item.cents - (allocatedByCost.get(item.row.id) ?? 0n), 0n);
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
      internalOrUnallocatedCosts: moneyText(internalCost), budget: money('预算'),
      contractTotal: money('合同额'), stageSettlement: money('阶段结算收入'), collected: money('回款'),
      recordedCenterBalance: income.length && centerCosts.length ? moneyText(scopedIncome - sum(centerCosts)) : null,
      projects: projectSummary, projectsWithCalculableBalance: knownProjects.length };
  });
  return { from, through: to, totals, unconfirmed: missing, fullCoverageVerified: false,
    references: [...new Set([...projects.map(row => row.id), ...prepared.map(item => item.row.id), ...missing.map(row => row.id)])] };
}
