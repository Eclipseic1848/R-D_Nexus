import { createHash } from 'node:crypto';
import { catalog, isA } from '../ontology/catalog.mjs';
import { amountInCents, quoteLineAmount, quoteNumber } from '../finance/money.ts';
import { nextCalendarDate, validCalendarDate } from '../../shared/time/time.mjs';

type QuoteRecord = {
  id: string;
  type: string;
  version: number;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
  data: Record<string, unknown>;
};

type QuoteSource = {
  records: QuoteRecord[];
  opportunities: QuoteRecord[];
  opportunityId?: string;
  quoteId?: string;
};

export type QuoteDraftLine = {
  id?: string;
  version?: number;
  itemId: string;
  title: string;
  quantity: number | string;
  unitCode: string;
  currency: string;
  taxBasis: string;
  unitPrice: number | string;
  serviceTerm: string;
  note: string;
  costIds: string[];
};

const active = (record: QuoteRecord) => !record.archived && !record.deleted;
const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const ids = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string')
  : typeof value === 'string' && value ? [value] : [];
const reference = ({ id, type, version, data }: QuoteRecord) => ({ id, title: string(data.nameZh) || id, type, version });
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
const currencyCode = /^[A-Z]{3}$/;
const taxOptions = ['含税', '不含税'];
const serviceDuration = new RegExp(catalog.schema.$defs.QuoteLine.properties.serviceTerm.pattern);
const isDocument = (record: QuoteRecord) => isA(record.type, 'Document') || isA(record.type, 'DocumentVersion');
const quoteItem = (record: QuoteRecord) => catalog.relations.quotedItem.to.some((type: string) => isA(record.type, type));
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };

export function quotePreparation({ records, opportunities, opportunityId, quoteId }: QuoteSource) {
  const live = records.filter(active);
  const index = new Map(live.map(record => [record.id, record]));
  const get = (value: unknown) => index.get(string(value));
  const refs = (values: unknown) => [...new Set(ids(values))].flatMap(id => {
    const record = get(id);
    return record ? [reference(record)] : [];
  }).sort(byId);
  const quote = get(quoteId);
  if (quoteId && quote?.type !== 'Quote') fail(404, '请选择可查看的报价方案');
  const linkedOpportunities = ids(quote?.data.forOpportunity);
  if (opportunityId && linkedOpportunities.length && !linkedOpportunities.includes(opportunityId)) {
    fail(422, '请选择该报价关联的商机');
  }
  const choices = opportunities.filter(record => active(record)
    && (!linkedOpportunities.length || linkedOpportunities.includes(record.id)));
  const selectedId = opportunityId || (linkedOpportunities.length === 1 ? choices[0]?.id : undefined);
  const scope = get(selectedId);
  if (selectedId && scope?.type !== 'Opportunity') fail(404, '请选择可查看的商机');
  const customerIds = ids(scope?.data.hasCustomer);
  const opportunity = scope ? {
    ...reference(scope), description: string(scope.data.description), customers: refs(customerIds),
  } : null;
  const evidenceFor = (record: QuoteRecord) => refs([...ids(record.data.supportedBy), ...ids(record.data.sourcedFrom)]);
  const detail = (record: QuoteRecord) => ({
    ...reference(record), description: string(record.data.description), revision: string(record.data.versionLabel) || string(record.data.revisionId),
    evidence: evidenceFor(record),
  });
  const sameCustomer = (record: QuoteRecord) => {
    const customers = ids(record.data.hasCustomer);
    return !customerIds.length || !customers.length || customerIds.some(id => customers.includes(id));
  };
  const linkedToScope = (record: QuoteRecord) => !!scope && ids(record.data.forOpportunity).includes(scope.id) && sameCustomer(record);
  const relatedEntities = new Set(ids(scope?.data.aboutEntity));
  const projects = live.filter(record => isA(record.type, 'Project')
    && (linkedToScope(record) || relatedEntities.has(record.id) && sameCustomer(record)));
  const requirements = scope ? live.filter(record =>
    (isA(record.type, 'Requirement') && [...ids(scope.data.convertedToRequirement), ...ids(scope.data.aboutEntity)].includes(record.id))
    || (record.type === 'CustomerInteraction' && linkedToScope(record))).map(detail).sort(byId) : [];
  const scopes = new Set(scope ? [scope.id, ...projects.map(record => record.id)] : []);
  const costEvidence = new Set(live.filter(record => record.type === 'CostRecord').flatMap(record => ids(record.data.supportedBy)));
  const costDocuments = new Set([...costEvidence, ...[...costEvidence].flatMap(id => ids(get(id)?.data.documentVersionOf))]);
  const scopeEvidence = requirements.flatMap(item => item.evidence.map(evidence => evidence.id));
  const businessDocuments = new Set([...costDocuments, ...scopeEvidence, ...scopeEvidence.flatMap(id => ids(get(id)?.data.documentVersionOf))]);
  const planIds = new Set([
    ...relatedEntities,
    ...projects.flatMap(record => ids(record.data.produces)).filter(id => !costDocuments.has(id)),
    ...[...ids(scope?.data.supportedBy), ...projects.flatMap(record => ids(record.data.supportedBy))].filter(id => !businessDocuments.has(id)),
  ]);
  const relatedPlans = live.filter(record => isDocument(record)
    && (planIds.has(record.id) || !businessDocuments.has(record.id) && ids(record.data.aboutEntity).some(id => scopes.has(id))));
  const planSet = new Set(relatedPlans.map(record => record.id));
  const versions = live.filter(record => record.type === 'DocumentVersion'
    && (planSet.has(record.id) || !businessDocuments.has(record.id) && planSet.has(string(record.data.documentVersionOf))));
  const explicit = new Set(versions.filter(item => planIds.has(item.id)).map(item => string(item.data.documentVersionOf)));
  const replaced = new Set(versions.flatMap(item => ids(item.data.supersedes)));
  const current = versions.filter(item => planIds.has(item.id) || (!explicit.has(string(item.data.documentVersionOf)) && !replaced.has(item.id)));
  const withVersion = new Set(current.map(item => string(item.data.documentVersionOf)));
  const plans = [...relatedPlans.filter(item => item.type !== 'DocumentVersion' && !withVersion.has(item.id)), ...current].map(detail).sort(byId);
  const costs = live.flatMap(record => {
    const { amountFor, amount, currency, taxBasis, accountingBasis, inPeriod, amountKind, recordBasis, currentStatus } = record.data;
    const legacy = !recordBasis && (/预测|预计/u.test(string(amountKind)) ? 'Forecast'
      : /实际|已发生/u.test(string(amountKind)) ? 'Actual' : null);
    const basis = recordBasis || legacy;
    if (record.type !== 'CostRecord' || !scopes.has(string(amountFor)) || !['Actual', 'Forecast'].includes(string(basis)) || !record.frozen
        || get(currentStatus)?.data.nameZh !== '已确认' || typeof amount !== 'number' || !Number.isFinite(amount)) return [];
    const period = get(inPeriod), owner = get(amountFor);
    return [{ ...reference(record), amount, basis: basis === 'Actual' ? '实际成本' : '预测成本', currency: string(currency), taxBasis: string(taxBasis),
      accountingBasis: string(accountingBasis), scope: owner ? reference(owner) : null, period: period ? reference(period) : null,
      evidence: evidenceFor(record) }];
  }).sort(byId);
  const pricedItems = (scope || quote ? live.filter(quoteItem).map(reference) : []).sort(byId);
  const costIds = new Set(costs.map(cost => cost.id));
  const lines = quote ? live.filter(record => record.type === 'QuoteLine' && record.data.quoteLineOf === quote.id)
    .map((record): QuoteDraftLine => {
      const { quotedItem, quantity, unitCode, currency, taxBasis, unitPrice, serviceTerm, description, supportedBy } = record.data;
      return { id: record.id, version: record.version, itemId: string(quotedItem), title: reference(record).title,
        quantity: quoteNumber(quantity) ?? '', unitCode: string(unitCode), currency: string(currency), taxBasis: string(taxBasis),
        unitPrice: quoteNumber(unitPrice) ?? '', serviceTerm: string(serviceTerm), note: string(description),
        costIds: ids(supportedBy).filter(id => costIds.has(id)) };
    }) : [];
  const draft = quote ? {
    ...reference(quote), code: string(ids(quote.data.businessCode)[0]), status: string(get(quote.data.currentStatus)?.data.nameZh) || '草稿',
    description: string(quote.data.description), start: string(quote.data.effectiveFrom),
    end: validCalendarDate(quote.data.effectiveTo) ? previousDate(string(quote.data.effectiveTo)) : '', lines,
  } : null;
  const basis = { opportunity, requirements, plans, costs, draft, projects: projects.map(reference).sort(byId) };
  const basisToken = createHash('sha256').update(JSON.stringify(basis)).digest('hex');
  return { opportunities: choices.map(reference).sort(byId),
    opportunity, requirements, plans, costs, pricedItems, draft, basisToken };
}

function previousDate(value: string) {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function inputObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(422, '请核对报价信息');
  return value as Record<string, unknown>;
}

export function parseQuoteDraft(value: unknown, context: QuotePreparation) {
  const input = inputObject(value);
  const { opportunityId, quoteId, basisToken } = input;
  if (!context.opportunity || opportunityId !== context.opportunity.id || (quoteId || undefined) !== context.draft?.id) {
    fail(422, '请选择报价草稿及关联商机');
  }
  if (!context.opportunity?.customers.length) fail(422, '请先在商机详情登记报价客户');
  if (basisToken !== context.basisToken) fail(409, '报价草稿或依据有更新，请重新核对后保存');
  const title = string(input.title), description = string(input.description), requestId = string(input.requestId);
  const start = string(input.start), lastDay = string(input.end);
  if (!title || title.length > 240) fail(422, '请填写报价名称，限 240 字');
  if (description.length > 6000) fail(422, '报价说明限 6000 字');
  if (!requestId) fail(422, '请重新保存报价');
  if (!validCalendarDate(start) || !validCalendarDate(lastDay) || start > lastDay) fail(422, '请填写有效的报价起止日期');
  const end = nextCalendarDate(lastDay);
  if (!validCalendarDate(end) || end <= lastDay) fail(422, '请检查报价截止日期');
  if (!Array.isArray(input.lines) || !input.lines.length) return fail(422, '请添加至少一项报价明细');
  const existingIds = new Set(context.draft?.lines.map(line => line.id));
  const selectedIds = new Set<string>();
  const itemIds = new Set(context.pricedItems.map(item => item.id));
  const availableCosts = new Set(context.costs.map(cost => cost.id));
  const totals = new Map<string, { currency: string; taxBasis: string; cents: bigint }>();
  const lines = input.lines.map((entry, index) => {
    const line = inputObject(entry);
    const check = (message: string): never => fail(422, `第 ${index + 1} 项：${message}`);
    const id = string(line.id), itemId = string(line.itemId), title = string(line.title);
    if (line.id != null && (!id || !existingIds.has(id) || selectedIds.has(id))) check('请选择当前草稿中的报价明细');
    if (id) selectedIds.add(id);
    if (!itemIds.has(itemId)) check('请选择可报价的产品、能力或资源');
    if (!title || title.length > 240) check('请填写明细名称，限 240 字');
    const quantity = quoteNumber(line.quantity), unitPrice = quoteNumber(line.unitPrice);
    if (quantity == null || unitPrice == null) return check('请填写大于零的数量和有效对客单价');
    const amount = quoteLineAmount(quantity, unitPrice);
    if (amount == null) return check('请核对数量、对客单价和金额');
    const unitCode = string(line.unitCode), currency = string(line.currency).toUpperCase(), taxBasis = string(line.taxBasis);
    if (!unitCode) check('请填写数量单位');
    if (!currencyCode.test(currency)) check('请填写三字母币种代码');
    if (!taxOptions.includes(taxBasis)) check('请选择含税或不含税');
    const serviceTerm = string(line.serviceTerm), note = string(line.note);
    if (serviceTerm && (serviceTerm.startsWith('-') || !serviceDuration.test(serviceTerm))) check('请填写有效服务期限');
    if (!note || note.length > 6000) check('请填写测算依据，限 6000 字');
    if (!Array.isArray(line.costIds) || line.costIds.some(id => typeof id !== 'string' || !availableCosts.has(id))) {
      return check('请选择当前商机的已确认成本依据');
    }
    const key = JSON.stringify([currency, taxBasis]);
    const cents = (totals.get(key)?.cents ?? 0n) + amountInCents(amount);
    const subtotal = Number(cents) / 100;
    if (cents > BigInt(Number.MAX_SAFE_INTEGER) || amountInCents(subtotal) !== cents) check('同币种和税口径的金额小计超出可用范围');
    totals.set(key, { currency, taxBasis, cents });
    return { id: id || undefined, itemId, title, quantity, unitCode, currency, taxBasis, unitPrice,
      serviceTerm, note, costIds: [...new Set<string>(line.costIds)], amount };
  });
  return { opportunityId: string(opportunityId), quoteId: string(quoteId) || undefined, basisToken: context.basisToken,
    title, description, start, end, lines, requestId,
    totals: [...totals.values()].map(({ currency, taxBasis, cents }) => ({ currency, taxBasis, amount: Number(cents) / 100 })) };
}

export type QuotePreparation = ReturnType<typeof quotePreparation>;
