import { randomUUID } from 'node:crypto';
import { isA } from './catalog.mjs';
import { validCalendarDate } from './time.mjs';

type CostRecord = {
  id: string;
  type: string;
  version: number;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
  data: {
    nameZh?: string | null;
    currentStatus?: string | null;
    amountFor?: string | null;
    amount?: number | null;
    amountKind?: string | null;
    inPeriod?: string | null;
    currency?: string | null;
    taxBasis?: string | null;
    accountingBasis?: string | null;
    periodStart?: string | null;
    periodEnd?: string | null;
    taskInProject?: string | null;
    addressesRequirement?: string[] | null;
    workFor?: string | null;
    workAssignee?: string | null;
    reportedDate?: string | null;
    effortValue?: number | null;
    effortUnit?: string | null;
    priceFor?: string | null;
    unitPrice?: number | null;
    unitCode?: string | null;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
    replacesPrice?: string | null;
    revisionId?: string | null;
    scopeKey?: string | null;
  };
};
type CostUser = { role: string; personId?: string | null; expiresAt?: string | null };
type CostAccess = (user: CostUser, record: CostRecord, records: CostRecord[]) => boolean;
type CostSourceArgs = { contextId: string; records: CostRecord[]; user: CostUser; canRead: CostAccess };
type CostReviewArgs = CostSourceArgs & { fields?: { budgetId?: unknown }; canWrite?: CostAccess };

export const costCheckCapability = {
  id: 'cost.check', label: '投入成本核对助手', description: '核对已确认人工预算、工时和适用费率，保存核对结果。',
  contextTypes: ['Project', 'POCProject', 'Requirement', 'MarketRequirement', 'CustomerRequirement', 'TechnicalRequirement'],
  fields: [], readOnly: false,
};

const active = (record: CostRecord) => !record.deleted && !record.archived;
const brief = ({ id, type, version, data }: CostRecord) => ({ id, title: data.nameZh || id, type, version });
const nonnegative = (value?: number | null): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const calendarDate = (value?: string | null): value is string => validCalendarDate(value);
const laborBudget = (label: string) => /^(?:研发|项目)?(?:人工|人员|人力|工时)(?:成本|投入|费用|费|支出)?(?:预算)?$/u.test(label);

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

function costSource({ contextId, records, user, canRead }: CostSourceArgs) {
  const live = records.filter(active);
  const index = new Map(live.map(record => [record.id, record]));
  const get = (id?: string | null) => id ? index.get(id) : undefined;
  const readable = (record?: CostRecord): record is CostRecord => !!record && canRead(user, record, records);
  const scope = get(contextId);
  if (!readable(scope) || !costCheckCapability.contextTypes.includes(scope.type)) fail(404, '请选择可查看的项目或需求');
  const confirmed = (record: CostRecord) => record.frozen && get(record.data.currentStatus)?.data.nameZh === '已确认';
  const budgets = live.filter(record => record.type === 'Budget' && record.data.amountFor === scope.id
    && laborBudget(record.data.amountKind?.trim() || '') && confirmed(record) && readable(record)).map(record => {
    const { amount, amountKind, inPeriod, currency, taxBasis, accountingBasis } = record.data;
    const period = get(inPeriod);
    return { ...brief(record), amount: nonnegative(amount) ? amount : null, amountKind: amountKind || '', currency: currency || '',
      taxBasis: taxBasis?.trim() || '', accountingBasis: accountingBasis?.trim() || '',
      period: readable(period) && period.type === 'TimePeriod' ? { ...brief(period), start: period.data.periodStart || '', end: period.data.periodEnd || '' } : null };
  });
  return { live, get, readable, confirmed, scope, budgets, defaultBudgetId: budgets.length === 1 ? budgets[0].id : null };
}

export function costCheckCandidates(args: CostSourceArgs) {
  const { scope, budgets, defaultBudgetId } = costSource(args);
  return { scope: brief(scope), budgets, defaultBudgetId };
}

function currentRates(prices: CostRecord[], date: string) {
  const applicable = prices.filter(rule => {
    const { effectiveFrom, effectiveTo } = rule.data;
    return calendarDate(effectiveFrom) && effectiveFrom <= date && (!effectiveTo || (calendarDate(effectiveTo) && date < effectiveTo));
  });
  const byId = new Map(prices.map(rule => [rule.id, rule]));
  const replaced = new Set<string>();
  for (const rate of applicable) {
    let previous = byId.get(rate.data.replacesPrice || '');
    while (previous && previous.data.scopeKey === rate.data.scopeKey && !replaced.has(previous.id)) {
      replaced.add(previous.id);
      previous = byId.get(previous.data.replacesPrice || '');
    }
  }
  return applicable.filter(rule => !replaced.has(rule.id));
}

function decimal(number: number) {
  const [mantissa, exponent = '0'] = number.toString().split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  return { coefficient: BigInt(integer + fraction), places: fraction.length - Number(exponent) };
}

// 按日报逐笔舍入到分后汇总，保留十进制半分的四舍五入口径。
function cents(amount: number, factor = 1) {
  const left = decimal(amount), right = decimal(factor);
  const places = left.places + right.places - 2;
  const product = left.coefficient * right.coefficient;
  if (places <= 0) return product * 10n ** BigInt(-places);
  const divisor = 10n ** BigInt(places);
  return (product + divisor / 2n) / divisor;
}

function rateView(record: CostRecord) {
  const { unitPrice, unitCode, currency, taxBasis, effectiveFrom, effectiveTo, scopeKey, revisionId } = record.data;
  return { ...brief(record), unitPrice: nonnegative(unitPrice) ? unitPrice : null, unitCode: unitCode || '', currency: currency || '',
    taxBasis: taxBasis?.trim() || '', effectiveFrom: effectiveFrom || '', effectiveTo: effectiveTo || null, scopeKey: scopeKey || '', revisionId: revisionId || null };
}

export function reviewCost(args: CostReviewArgs) {
  const { live, get, readable, confirmed, scope, budgets, defaultBudgetId } = costSource(args);
  const { records, user, fields, canWrite } = args;
  const selected = fields?.budgetId ?? defaultBudgetId;
  const budget = budgets.find(item => item.id === selected) ?? null;
  if (fields?.budgetId && !budget) fail(400, '请选择本项目或需求的已确认人工预算');
  const period = budget?.period ?? null;
  const sources = new Map<string, { id: string; name: string; type: string }>();
  const remember = (record: CostRecord) => {
    const { id, type, title } = brief(record);
    sources.set(id, { id, name: title, type });
  };
  remember(scope);
  const issues: { code: string; label: string; sourceIds: string[] }[] = [];
  function issue(code: string, label: string, ...related: (CostRecord | undefined)[]) {
    const visible = related.filter(readable);
    visible.forEach(remember);
    const sourceIds = visible.length ? [...new Set(visible.map(record => record.id))] : [scope.id];
    if (!issues.some(item => item.code === code && item.sourceIds.join() === sourceIds.join())) issues.push({ code, label, sourceIds });
  }
  const rows: {
    log: ReturnType<typeof brief>; task: ReturnType<typeof brief> | null; person: ReturnType<typeof brief> | null;
    reportedDate: string; hours: number | null; effortUnit: string; rate: ReturnType<typeof rateView> | null; amount: number | null;
  }[] = [];
  let totalCents = 0n;
  if (!budget) issue('budget', budgets.length ? '选择本次核对的人工预算' : '登记并确认人工预算');
  else {
    const budgetRecord = get(budget.id);
    const periodRecord = get(period?.id);
    if (budgetRecord) remember(budgetRecord);
    if (periodRecord) remember(periodRecord);
    if (budget.amount == null || !budget.currency || !budget.taxBasis || !budget.accountingBasis) {
      issue('basis', '核对预算金额、币种、税口径和核算口径', budgetRecord);
    }
    if (!period || !calendarDate(period.start) || !calendarDate(period.end) || period.start >= period.end) {
      issue('period', '核对预算的起止日期', budgetRecord, periodRecord);
    } else {
      const isProject = isA(scope.type, 'Project');
      const taskMatches = (task?: CostRecord) => task && isA(task.type, 'Task')
        && (isProject ? task.data.taskInProject === scope.id : task.data.addressesRequirement?.includes(scope.id));
      const logs = live.filter(log => log.type === 'WorkLog' && confirmed(log)
        && (log.data.workFor === scope.id || taskMatches(get(log.data.workFor)))
        && (!calendarDate(log.data.reportedDate) || (period.start <= log.data.reportedDate && log.data.reportedDate < period.end)))
        .sort((a, b) => (a.data.reportedDate || '').localeCompare(b.data.reportedDate || '') || a.id.localeCompare(b.id));
      const prices = live.filter(rate => rate.type === 'PriceRecord' && rate.data.priceFor === scope.id
        && rate.data.currency === budget.currency && rate.data.taxBasis?.trim() === budget.taxBasis && rate.data.unitCode === 'person-hour');
      if (!logs.length) issue('worklogs', '本期暂无已确认日报', periodRecord);
      for (const log of logs) {
        const task = log.data.workFor === scope.id ? undefined : get(log.data.workFor);
        const person = get(log.data.workAssignee);
        if (!readable(log) || (task && !readable(task)) || (person && !readable(person))) {
          issue('worklogAccess', '请由有权查看本期日报的经办人完成核对');
          continue;
        }
        remember(log);
        if (task) remember(task);
        if (person) remember(person);
        const { reportedDate, effortValue, effortUnit } = log.data;
        const hours = effortUnit === 'person-hour' && nonnegative(effortValue) && effortValue > 0 ? effortValue : null;
        const shared = !isProject && (task?.data.addressesRequirement?.length || 0) > 1;
        const valid = !!person && hours != null && calendarDate(reportedDate);
        const applied = valid && !shared ? currentRates(prices, reportedDate) : [];
        const price = applied.length === 1 && readable(applied[0]) ? applied[0] : undefined;
        const rate = price && rateView(price);
        if (price) remember(price);
        if (!valid) issue('worklog', '核对日报的日期、人员及人时', log);
        else if (shared) issue('worklogScope', '核对该日报在关联需求间的工时归属', log, task);
        else if (applied.length > 1) issue('rateOverlap', '核对重叠的费率生效区间', log, ...applied);
        else if (!rate || rate.unitPrice == null) issue('rate', '补齐本日适用的同口径人时费率', log, price);
        const rowCents = hours != null && rate?.unitPrice != null ? cents(hours, rate.unitPrice) : null;
        if (rowCents !== null) totalCents += rowCents;
        rows.push({ log: brief(log), task: task ? brief(task) : null, person: person ? brief(person) : null,
          reportedDate: reportedDate || '', hours, effortUnit: effortUnit || '', rate: rate || null,
          amount: rowCents != null ? Number(rowCents) / 100 : null });
      }
    }
  }
  const comparable = !issues.length && budget?.amount != null && rows.length > 0;
  const hours = rows.length && !issues.some(item => ['worklog', 'worklogAccess', 'worklogScope'].includes(item.code))
    ? rows.reduce((sum, row) => sum + (row.hours ?? 0), 0) : null;
  const costCheck = { scope: brief(scope), budget, period, rows, issues, hours,
    actualAmount: comparable ? Number(totalCents) / 100 : null,
    difference: comparable ? Number(totalCents - cents(budget.amount!)) / 100 : null,
    canSave: comparable && !!canWrite?.(user, scope, records) };
  return { id: randomUUID(), role: 'assistant' as const, content: `已核对「${brief(scope).title}」的投入成本。`,
    steps: [], references: [...sources.values()], costCheck };
}

export type CostCheckCandidates = ReturnType<typeof costCheckCandidates>;
export type CostCheckReview = ReturnType<typeof reviewCost>;
export type CostCheckResult = CostCheckReview['costCheck'];
