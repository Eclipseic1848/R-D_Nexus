import { catalog } from '../ontology/catalog.mjs';

export function readExportSelection({ ids, fields, scope }) {
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id)
    || !Array.isArray(fields) || !fields.every(field => typeof field === 'string'
      && (field === 'deletedAt' || field === 'updatedAt' || Object.hasOwn(catalog.attributes, field) || Object.hasOwn(catalog.relations, field)))
    || !['current', 'includingArchived', 'recycle'].includes(scope)) {
    throw Object.assign(new Error('无法识别导出的记录或列，请刷新列表后重试'), { status: 400 });
  }
  return { ids: [...new Set(ids)], scope, fields: new Set(['nameZh', 'ownedBy', ...fields]) };
}

export function selectExportRecords({ ids, fields, scope }, visible, recycled) {
  const byId = new Map(visible.map(record => [record.id, record]));
  const source = scope === 'recycle' ? new Map([
    ...visible.filter(record => record.deleted).map(record => [record.id, record]),
    ...recycled.map(record => [record.id, record]),
  ]) : byId;
  const labels = new Map();
  function visibleLabel(id) {
    const record = byId.get(id);
    if (!record) return false;
    labels.set(id, { id, data: { nameZh: record.data.nameZh }, ...(record.deleted && { deleted: true }) });
    return true;
  }
  const records = ids.flatMap(id => {
    const record = source.get(id);
    if (!record || scope !== 'recycle' && (record.deleted || scope === 'current' && record.archived)) return [];
    const data = {};
    for (const field of fields) {
      if (!Object.hasOwn(record.data, field)
        || scope === 'recycle' && !['nameZh', 'ownedBy', 'currentStatus'].includes(field)) continue;
      const value = record.data[field];
      data[field] = !Object.hasOwn(catalog.relations, field) ? value
        : Array.isArray(value) ? value.filter(visibleLabel) : visibleLabel(value) ? value : null;
    }
    return [{
      id, type: record.type, data,
      ...(fields.has('deletedAt') && { deletedAt: record.deletedAt }),
      ...(fields.has('updatedAt') && { updatedAt: record.updatedAt }),
      ...(fields.has('currentStatus') && { frozen: record.frozen, ...(record.knowledgeLibrary && {
        knowledgeLibrary: { status: record.knowledgeLibrary.status, archive: Boolean(record.knowledgeLibrary.archive) },
      }) }),
    }];
  });
  return { records, labels: [...labels.values()] };
}
