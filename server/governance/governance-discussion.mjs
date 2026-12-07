import { governanceReview } from './governance-review.ts';
import { catalog } from '../ontology/catalog.mjs';

export function governanceScope({ contextId, catalogKind, catalogId, candidate }, digest) {
  if (candidate || catalogKind || catalogId) return `governance:${digest({ contextId, catalogKind, catalogId, candidate })}`;
  return contextId || 'governance:overview';
}

export function governanceFacts(records, selection, fields) {
  const view = governanceReview({ ...selection, records });
  const findings = fields.findingId ? view.findings.filter(item => item.id === fields.findingId) : view.findings;
  const targets = [view.context, ...findings.flatMap(item => item.records),
    ...(!fields.findingId ? view.affected.flatMap(item => item.records) : [])].filter(Boolean);
  const known = new Map(targets.map(item => [item.id, item]));
  if (fields.findingId && !findings.length || fields.recordId && !known.has(fields.recordId)) {
    return { 说明: '请选择本次核对发现或其涉及的记录。', references: [] };
  }
  const fieldValues = (type, data) => {
    const keys = [...findings.flatMap(item => item.fields), ...view.affected.filter(item => item.type === type).flatMap(item => item.fields)];
    return Object.fromEntries(keys.filter(field => field.type === type && Object.hasOwn(data, field.key)).map(field => [field.key, data[field.key]]));
  };
  const sources = fields.recordId ? [known.get(fields.recordId)] : [...known.values()];
  const raw = fields.recordId || fields.findingId ? new Map(records.map(record => [record.id, record])) : null;
  const originals = raw && sources.map(ref => {
    const values = fieldValues(ref.type, raw.get(ref.id).data);
    for (const [key, value] of Object.entries(values)) {
      if (!catalog.relations[key]) continue;
      for (const id of [value].flat()) {
        const target = raw.get(id);
        if (target && !target.archived && !target.deleted) known.set(id, { id, type: target.type, title: target.data.nameZh || id });
      }
    }
    return { id: ref.id, 版本: ref.version, 字段: values };
  });
  const candidate = selection.candidate;
  return { 本体版本: view.modelVersion, 本体条目: view.catalogSelection, 当前记录: view.context,
    冲突判定: { 存在冲突: findings.length > 0, 待核对项数: findings.length,
      身份映射规则: '同一来源命名空间和编号指向不同目标时才构成身份映射冲突。多条映射指向同一目标不构成该冲突。映射确认状态与此判定分别核对。' },
    ...(candidate && { 导入行: { 行号: candidate.row, 类型: candidate.type, 名称: candidate.data.nameZh, 原字段值: fieldValues(candidate.type, candidate.data) } }),
    核对发现: findings.map(item => ({ id: item.id, 问题: item.title, 依据: item.detail, 字段: item.fields, 记录: item.records.map(ref => ref.id) })),
    影响范围: view.affected.map(item => ({ 对象: item.label, 字段: item.fields, 页面: item.pages.map(page => page.label), 记录数: item.records.length })),
    ...(originals && { 原始字段: originals }),
    references: [...known.values()].map(item => ({ id: item.id, type: item.type, name: item.title })) };
}
