import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { catalog, isA } from '../ontology/catalog.mjs';
import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';

type ProcurementRecord = {
  id: string;
  type: string;
  version: number;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
  data: Record<string, unknown>;
};
type ProcurementUser = { role: string; personId?: string | null };
type ProcurementAccess = (user: ProcurementUser, record: ProcurementRecord, records: ProcurementRecord[]) => boolean;
type ProcurementSource = {
  records: ProcurementRecord[];
  user: ProcurementUser;
  canRead: ProcurementAccess;
  canWrite: ProcurementAccess;
  filesForRecord?: (id: string) => { id: string; name: string }[];
  orderId?: string;
};

export type ProcurementLineInput = {
  id?: string;
  itemId: string;
  title: string;
  quantity: number;
  unitCode: string;
  currency: string;
  unitPrice: number;
  priceId?: string;
  note: string;
  basisToken: string;
};
export type ProcurementDraftInput = {
  orderId?: string;
  version?: number;
  draftToken?: string;
  title: string;
  purpose: string;
  projectId?: string;
  lines: ProcurementLineInput[];
  requestId: string;
};

const string = (value: unknown) => typeof value === 'string' ? value : '';
const ids = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : typeof value === 'string' ? [value] : [];
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const live = (record?: ProcurementRecord): record is ProcurementRecord => !!record && !record.deleted && !record.archived;
const reference = ({ id, version, type, data }: ProcurementRecord) => ({ id, version, type, title: string(data.nameZh) || id });
const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title, 'zh-CN');
const purchasable = (record?: ProcurementRecord): record is ProcurementRecord =>
  !!record && catalog.relations.purchasesItem.to.some((type: string) => isA(record.type, type));
const canPrepare = (user: ProcurementUser) => (user.role === 'admin' || user.role === 'member' || isManagementRole(user.role));
function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

export function canPrepareProcurement(record: ProcurementRecord, records: ProcurementRecord[], user: ProcurementUser, canWrite: ProcurementAccess) {
  if (!canPrepare(user) || record.type !== 'ProcurementOrder' || !live(record) || record.frozen) return false;
  const status = records.find(item => item.id === record.data.currentStatus && live(item));
  return (string(status?.data.nameZh) || '草稿') === '草稿' && canWrite(user, record, records);
}

function preparationSource({ records, user, canRead, canWrite, orderId }: ProcurementSource) {
  if (!canPrepare(user)) fail(403, '请由采购经办人整理申请');
  const current = records.filter(live);
  const index = new Map(current.map(record => [record.id, record]));
  const get = (id: unknown) => index.get(string(id));
  const readable = (record?: ProcurementRecord): record is ProcurementRecord => !!record && canRead(user, record, records);
  const evidenceFor = (record: ProcurementRecord) => ids(record.data.supportedBy).map(get).filter(readable).map(reference);
  const order = get(orderId);
  if (orderId && (!readable(order) || !canPrepareProcurement(order, records, user, canWrite))) fail(404, '请选择可编辑的采购申请');
  return { current, get, readable, order, evidenceFor };
}

export function procurementOptions(args: ProcurementSource) {
  const { current, get, order, readable } = preparationSource(args);
  const project = ids(order?.data.aboutEntity).map(get).find(item => readable(item) && isA(item.type, 'Project'));
  const items = current.filter(record => purchasable(record) && readable(record)).map(reference).sort(byTitle);
  const projects = current.filter(record => isA(record.type, 'Project') && readable(record)
    && (!isManagementRole(args.user.role) || args.canWrite(args.user, record, args.records) || record.id === project?.id))
    .map(reference).sort(byTitle);
  if (!order) return { items, projects, draft: null };
  const lines = current.filter(record => record.type === 'ProcurementLine' && record.data.procurementLineOf === order.id);
  if (lines.some(record => !readable(record) || !readable(get(record.data.purchasesItem)))) {
    fail(403, '请由有权查看完整采购明细的经办人整理该申请');
  }
  const draft = {
    id: order.id, version: order.version, title: reference(order).title, purpose: string(order.data.description), projectId: project?.id ?? '',
    lines: lines.map(line => {
      const { purchasesItem, quantity, unitCode, currency, unitPrice, description, supportedBy } = line.data;
      const price = ids(supportedBy).map(get).find(record => readable(record) && record.type === 'PriceRecord' && record.data.priceFor === purchasesItem);
      return { id: line.id, version: line.version, itemId: string(purchasesItem), title: reference(line).title, quantity: numeric(quantity),
        unitCode: string(unitCode), currency: string(currency), unitPrice: numeric(unitPrice), priceId: price?.id ?? '', note: string(description) };
    }),
  };
  return { items, projects, draft };
}

function periodIncludes(record: ProcurementRecord, today: string) {
  const { effectiveFrom: start, effectiveTo: end } = record.data;
  return validCalendarDate(start) && string(start) <= today && (!end || validCalendarDate(end) && today < string(end));
}

function businessDate(record: ProcurementRecord) {
  const { reportedDate, effectiveFrom, recordedAt } = record.data;
  if (validCalendarDate(reportedDate)) return string(reportedDate);
  if (validCalendarDate(effectiveFrom)) return string(effectiveFrom);
  const time = Date.parse(string(recordedAt));
  return Number.isFinite(time) ? shanghaiDate(new Date(time)) : '';
}

export function procurementEvidence(args: ProcurementSource & { itemId: string }) {
  const { current, get, readable, evidenceFor } = preparationSource(args);
  const item = get(args.itemId);
  if (!purchasable(item) || !readable(item)) fail(404, '请选择可查看的采购标的');
  const today = shanghaiDate();
  const inventory = current.flatMap(record => {
    if (record.type !== 'InventoryRecord' || !readable(record)) return [];
    const { inventoryOf, inventoryAt, recordBasis, unitCode, quantity, effectiveTo, aboutEntity } = record.data;
    const lot = get(inventoryOf), location = get(inventoryAt);
    if (!readable(lot) || !readable(location) || lot.data.materialOfLot !== item.id
        || !['Actual', 'DeclaredSummary'].includes(string(recordBasis))) return [];
    const receipt = ids(aboutEntity).some(id => get(id)?.type === 'ProcurementLine');
    const date = businessDate(record);
    const historical = validCalendarDate(effectiveTo) && string(effectiveTo) <= today;
    const basis = receipt ? '到货入库' : recordBasis === 'DeclaredSummary' ? '库存快照' : '库存实录';
    return [{ ...reference(record), lot: reference(lot), location: reference(location), quantity: numeric(quantity),
      unitCode: string(unitCode), basis: historical && !receipt ? `${basis}（历史）` : basis, date, evidence: evidenceFor(record) }];
  }).sort((a, b) => b.date.localeCompare(a.date) || byTitle(a, b));
  const priceRecords = current.filter(record => record.type === 'PriceRecord' && record.data.priceFor === item.id);
  const replaced = new Set<string>();
  for (const record of priceRecords.filter(record => periodIncludes(record, today))) {
    let previous = get(record.data.replacesPrice);
    while (previous?.type === 'PriceRecord' && previous.data.priceFor === item.id
        && previous.data.scopeKey === record.data.scopeKey && !replaced.has(previous.id)) {
      replaced.add(previous.id);
      previous = get(previous.data.replacesPrice);
    }
  }
  const prices = priceRecords.filter(readable).map(record => {
    const { priceSupplier, unitPrice, unitCode, currency, taxBasis, effectiveFrom, effectiveTo, revisionId, scopeKey } = record.data;
    const supplier = get(priceSupplier);
    const supplierRef = readable(supplier) && isA(supplier.type, 'Agent') ? reference(supplier) : null;
    const price = numeric(unitPrice);
    const usable = !!supplierRef && price !== null && !!string(unitCode).trim() && /^[A-Z]{3}$/.test(string(currency))
      && periodIncludes(record, today) && !replaced.has(record.id);
    const validThrough = validCalendarDate(effectiveTo) ? new Date(Date.parse(string(effectiveTo)) - 86_400_000).toISOString().slice(0, 10) : '';
    const availability = usable ? '可采用' : validThrough && validThrough < today ? '已超过适用期限'
      : string(effectiveFrom) > today ? '尚未生效' : replaced.has(record.id) ? '已有替代修订' : '询价资料不完整';
    return { ...reference(record), supplier: supplierRef, unitPrice: price, unitCode: string(unitCode), currency: string(currency),
      taxBasis: string(taxBasis), start: string(effectiveFrom), end: string(effectiveTo), revision: string(revisionId), scopeKey: string(scopeKey),
      validThrough, availability, description: string(record.data.description), usable, evidence: evidenceFor(record),
      attachments: (args.filesForRecord?.(record.id) ?? []).map(({ id, name }) => ({ id, name })) };
  }).sort((a, b) => Number(b.usable) - Number(a.usable) || b.start.localeCompare(a.start) || byTitle(a, b));
  const conditions = [];
  const model = string(item.data.modelText);
  const description = string(item.data.description);
  const evidence = evidenceFor(item);
  if (!model.trim() && !description.trim() && !evidence.length) conditions.push('补充采购规格或技术要求');
  if (item.type === 'MaterialSpec' && !inventory.some(row => ['库存快照', '库存实录'].includes(row.basis) && row.quantity !== null && row.unitCode.trim())) {
    conditions.push('核对当前库存');
  }
  if (!prices.some(price => price.usable)) conditions.push('补充有效询价、单位和币种');
  return { item: { ...reference(item), description, model, revision: string(item.data.revisionId) || string(item.data.versionLabel), evidence },
    inventory, prices, conditions };
}

export type ProcurementOptions = ReturnType<typeof procurementOptions>;
export type ProcurementEvidence = ReturnType<typeof procurementEvidence>;
