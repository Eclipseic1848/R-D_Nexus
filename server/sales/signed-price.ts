import { contractCounterparts } from '../../shared/sales/contract-comparison.ts';

type Row = { id: string; type: string; frozen?: boolean; archived?: boolean; deleted?: boolean; data: Record<string, unknown> };
type File = { id: string; recordId: string; name: string };
const ids = (value: unknown): unknown[] => Array.isArray(value) ? value : value ? [value] : [];
const title = (item: Row) => String(item.data.nameZh || item.id);
export const signedPriceScope = '合同签约单价';
export const isSignedPrice = (row?: Row) => row?.type === 'PriceRecord' && row.frozen === true
  && row.data.scopeKey === signedPriceScope && row.data.recordBasis === 'Actual';

export function signedPriceOptions(obligation: Row, readable: Row[], filesForRecord: (id: string) => File[]) {
  const rows = readable.filter(item => !item.archived && !item.deleted);
  const byId = new Map(rows.map(item => [item.id, item]));
  const status = (item: Row) => byId.get(String(item.data.currentStatus))?.data.nameZh;
  const contract = byId.get(String(obligation.data.obligationOf));
  if (!contract || contract.type !== 'Contract' || !contract.frozen || status(contract) !== '已生效') {
    return { reason: '请先核对所属合同并登记签约生效。', lines: [], files: [] };
  }
  const quotes = new Map(contractCounterparts(contract, rows).filter(item => item.frozen && status(item) === '已批准').map(item => [item.id, item]));
  const lines = rows.flatMap(item => {
    const quote = item.type === 'QuoteLine' && quotes.get(String(item.data.quoteLineOf));
    return quote ? [{ value: item.id, label: title(quote) + ' · ' + title(item) + '（' + item.id + '）' }] : [];
  });
  const documents = new Set([contract.id, obligation.id]);
  const related = [...ids(contract.data.supportedBy), ...ids(obligation.data.supportedBy)];
  for (const row of rows) {
    if (['Document', 'DocumentVersion'].includes(row.type) && (related.includes(row.id)
        || ids(row.data.aboutEntity).some(id => id === contract.id || id === obligation.id))) {
      documents.add(row.id);
    }
  }
  for (const row of rows) if (row.type === 'DocumentVersion' && documents.has(String(row.data.documentVersionOf))) documents.add(row.id);
  const files = [...documents].flatMap(id => filesForRecord(id).map(file => ({
    ...file, label: title(byId.get(id)!) + ' · ' + file.name,
  })));
  const reason = !lines.length ? '请先准备同一客户的已批准报价及明细。'
    : !files.length ? '请先在本条合同义务或关联的合同文档中上传签约原件。' : '';
  return { reason, lines, files };
}
