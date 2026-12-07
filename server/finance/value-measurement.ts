import { getActions, runAction } from '../workflows/workflows.mjs';

type ValueRecord = {
  id: string;
  type: string;
  version: number;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
  data: Record<string, unknown>;
};
type ValueUser = { role: string; personId?: string | null };
type ValueAccess = (user: ValueUser, record: ValueRecord, records: ValueRecord[]) => boolean;
type ValueSource = {
  contextId: string;
  records: ValueRecord[];
  user: ValueUser;
  canRead: ValueAccess;
  canWrite: ValueAccess;
};

const valueActions = ['value.calculate', 'value.confirm'];
const reference = ({ id, type, version, data }: ValueRecord) => ({ id, type, version, title: string(data.nameZh) || id });
const string = (value: unknown) => typeof value === 'string' ? value : '';
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const ids = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
  : typeof value === 'string' && value ? [value] : [];
const basisFields = ['calculationFor', 'calculationRule', 'inPeriod', 'baselinePrice', 'actualPrice', 'calculationInput', 'calculationUsage'];

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

function sourceOf({ contextId, records, user, canRead, canWrite }: ValueSource) {
  const live = records.filter(record => !record.deleted && !record.archived);
  const index = new Map(live.map(record => [record.id, record]));
  const get = (id: unknown) => index.get(string(id));
  const readable = (record?: ValueRecord): record is ValueRecord => !!record && canRead(user, record, records);
  const record = get(contextId);
  if (record?.type !== 'ValueCalculation' || !readable(record)) fail(404, '请选择可查看的价值测算');
  const data = record.data;
  const read = (id: unknown) => { const item = get(id); return readable(item) ? item : null; };
  const link = (id: unknown) => { const item = read(id); return item ? reference(item) : null; };
  const recordsFor = (value: unknown) => ids(value).map(get).filter(readable);
  const basisIds = basisFields.flatMap(key => ids(data[key]));
  const restricted = basisIds.some(id => get(id) && !read(id));
  const editable = !record.frozen && canWrite(user, record, records) && !restricted;
  return { live, record, data, get, read, link, recordsFor, basisIds, restricted, editable };
}

function estimateOf(data: ValueRecord['data']) {
  const calculatedSaving = numeric(data.calculatedSaving);
  const baselineCost = numeric(data.baselineCost), actualComparableCost = numeric(data.actualComparableCost);
  const incrementalCost = numeric(data.incrementalCost);
  if (calculatedSaving == null || baselineCost == null || actualComparableCost == null || incrementalCost == null) return null;
  let terms: Record<string, unknown>;
  try { terms = JSON.parse(string(data.inputBindings)); }
  catch { return null; }
  if (!terms || !valueMethods.has(string(terms.method))) return null;
  const quantity = numeric(terms.quantity), actualQuantity = numeric(terms.actualQuantity);
  return {
    method: string(terms.method), quantity, actualQuantity, quantityUnit: string(terms.quantityUnit),
    baselineUnitPrice: numeric(terms.baselineUnitPrice) ?? (quantity ? baselineCost / quantity : null),
    actualUnitPrice: numeric(terms.actualUnitPrice) ?? (actualQuantity ? actualComparableCost / actualQuantity : null),
    baselineRevision: string(terms.baselineRevision), actualRevision: string(terms.actualRevision),
    baselineCost, actualComparableCost, incrementalCost, calculatedSaving,
    currency: string(terms.currency) || string(data.currency), taxBasis: string(terms.taxBasis),
    scopeKey: string(terms.scopeKey) || string(data.scopeKey), ruleVersion: string(terms.ruleVersion),
  };
}

const valueMethods = new Set(['价格差法', '效率换算法']);

function priceView(record: ValueRecord | null) {
  if (!record) return null;
  const data = record.data;
  return { ...reference(record), unitPrice: numeric(data.unitPrice), unitCode: string(data.unitCode),
    currency: string(data.currency), taxBasis: string(data.taxBasis), scopeKey: string(data.scopeKey),
    revisionId: string(data.revisionId), effectiveFrom: string(data.effectiveFrom), effectiveTo: string(data.effectiveTo) };
}

function claimView({ amount, currency, attributionShare }: ValueRecord['data']) {
  const value = numeric(amount);
  return value == null ? null : { amount: value, currency: string(currency), share: numeric(attributionShare) };
}

export function valueMeasurement(args: ValueSource) {
  const { live, record, data, read, link, recordsFor, restricted, editable } = sourceOf(args);
  const rule = read(data.calculationRule), period = read(data.inPeriod);
  const usages = live.filter(item => item.type === 'VersionUsageRecord' && item.data.usageFor === data.calculationFor && read(item.id)).flatMap(item => {
    const fields = item.data;
    const usedVersion = link(fields.usedVersion);
    if (!usedVersion) return [];
    return [{ ...reference(item), usedVersion, reportedDate: string(fields.reportedDate), description: string(fields.description),
      effectiveFrom: string(fields.effectiveFrom), effectiveTo: string(fields.effectiveTo), environment: link(fields.usageEnvironment),
      evidence: recordsFor(fields.supportedBy).map(reference) }];
  });
  const claims = restricted ? [] : live.filter(item => item.type === 'ValueClaim' && ids(item.data.valueCalculatedFrom).includes(record.id) && read(item.id)).flatMap(item => {
    const claim = claimView(item.data);
    return claim ? [{ ...reference(item), ...claim }] : [];
  });
  return {
    record: { ...reference(record), status: link(data.currentStatus)?.title || '草稿', description: string(data.description),
      scopeKey: string(data.scopeKey), currency: string(data.currency), costCategory: string(data.costCategory) },
    scope: link(data.calculationFor),
    rule: rule ? { ...reference(rule), versionLabel: string(rule.data.versionLabel) || string(rule.data.revisionId),
      formulaText: string(rule.data.formulaText), description: string(rule.data.description) } : null,
    period: period ? { ...reference(period), start: string(period.data.periodStart), end: string(period.data.periodEnd) } : null,
    baselinePrice: priceView(read(data.baselinePrice)), actualPrice: priceView(read(data.actualPrice)),
    inputs: recordsFor(data.calculationInput).map(reference),
    usages,
    confirmedUsageIds: recordsFor(data.calculationUsage).map(item => item.id),
    claims,
    actions: getActions(record, live, args.user).filter(item => valueActions.includes(item.id)).map(({ id, label, applicable, enabled, reason }) => ({
      id, label, applicable, enabled: enabled && editable, reason: reason || (restricted ? '请由有权查看测算依据的负责人办理' : ''),
    })),
    calculation: restricted ? null : estimateOf(data),
  };
}

export function previewValueMeasurement(args: ValueSource & { actionId: string; input: Record<string, unknown> }) {
  const { record, read, get, basisIds, restricted, editable, live } = sourceOf(args);
  if (!valueActions.includes(args.actionId)) fail(400, '请选择价值测算或归因复核');
  if (!editable) fail(403, restricted ? '请由有权查看测算依据的负责人办理' : '请由该业务的负责人办理');
  if (args.actionId === 'value.confirm' && args.input.usageId) {
    const usage = read(args.input.usageId);
    if (!usage || !read(usage.data.usedVersion)) fail(403, '请选择可查看的实际版本使用记录');
    basisIds.push(usage.id, string(usage.data.usedVersion), ...ids(usage.data.supportedBy));
  }
  // 回收站的编号与正式办理保持一致，测算只作用于业务引擎生成的副本。
  const outcome: { records: ValueRecord[] } = runAction(
    args.records.map(item => item.deleted ? { ...item, archived: true } : item),
    record.id, args.actionId, args.input, args.user,
  );
  const next = outcome.records.find(item => item.id === record.id)!;
  const previousIds = new Set(live.map(item => item.id));
  const claim = outcome.records.find(item => item.type === 'ValueClaim' && ids(item.data.valueCalculatedFrom).includes(record.id) && !previousIds.has(item.id));
  const basis = [...new Set([record.id, ...basisIds])].sort().flatMap(id => {
    const source = get(id);
    return source && read(id) ? [{ id, version: source.version }] : [];
  });
  return { calculation: estimateOf(next.data), claim: claim ? claimView(claim.data) : null, basis };
}

export type ValueEstimate = NonNullable<ReturnType<typeof estimateOf>>;
export type ValueMeasurement = ReturnType<typeof valueMeasurement>;
export type ValueMeasurementPreview = ReturnType<typeof previewValueMeasurement>;
