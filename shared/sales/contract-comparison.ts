type CustomerDocument = {
  id: string; type: string; deleted?: boolean; archived?: boolean;
  data: { hasCustomer?: unknown; nameZh?: unknown; forOpportunity?: unknown; contractFrom?: unknown };
};

const ids = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter(id => typeof id === 'string' && id.length);

export function comparisonCustomers<T extends CustomerDocument>(item: CustomerDocument, records: readonly T[]) {
  const explicit = ids(item.data.hasCustomer);
  if (explicit.length) return { ids: explicit };
  const linked = ids(item.type === 'Quote' ? item.data.forOpportunity : item.data.contractFrom);
  // 旧单据可沿唯一来源商机核对客户；多商机报价须由经办人登记本单客户。
  const origin = linked.length === 1 ? records.find(row => row.id === linked[0]
    && row.type === 'Opportunity' && !row.deleted && !row.archived) : undefined;
  return { ids: ids(origin?.data.hasCustomer), origin };
}

export function contractCounterparts<T extends CustomerDocument>(context: CustomerDocument | undefined, records: readonly T[]): T[] {
  if (!context || !['Contract', 'Quote'].includes(context.type)) return [];
  const type = context.type === 'Contract' ? 'Quote' : 'Contract';
  const customers = new Set(comparisonCustomers(context, records).ids);
  if (!customers.size) return [];
  return records.filter(item => item.type === type && !item.deleted && !item.archived
    && comparisonCustomers(item, records).ids.some(id => customers.has(id)))
    .sort((a, b) => String(a.data.nameZh || a.id).localeCompare(String(b.data.nameZh || b.id), 'zh-CN') || a.id.localeCompare(b.id));
}
