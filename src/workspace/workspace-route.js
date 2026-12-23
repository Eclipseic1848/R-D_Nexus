// @ts-check

/**
 * @typedef {{
 *   id: string, type: string, archived?: boolean,
 *   data: { nameZh?: unknown, businessCode?: unknown, description?: unknown, testCaseKey?: unknown, externalTicketCode?: unknown, belongsToOrg?: string | string[] | null }
 * }} SearchRecord
 */

/** @param {string} location */
export function parseWorkspaceRoute(location) {
  const separator = location.indexOf('?');
  return {
    route: separator < 0 ? location : location.slice(0, separator),
    params: new URLSearchParams(separator < 0 ? '' : location.slice(separator + 1)),
  };
}

/** @param {string} hash */
export function readWorkspaceHash(hash) {
  try { return parseWorkspaceRoute(decodeURIComponent(hash.slice(1)) || 'D02'); }
  catch { return parseWorkspaceRoute('invalid-link'); }
}

/** @param {string} route @param {URLSearchParams} params */
export function workspaceRoute(route, params) {
  const query = new URLSearchParams(params).toString();
  return query ? route + '?' + query : route;
}

export function listState(params = new URLSearchParams()) {
  return {
    query: params.get('q') || '', type: params.get('type') || '',
    stage: params.get('status') || '', owner: params.get('owner') || '',
    sort: params.get('sort') || 'updated',
    page: Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1),
  };
}

/** @param {unknown} value */
const normalized = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const internalTypes = new Set([
  'ActionDefinition', 'ActionExecution', 'AuditRecord', 'ControlledConcept', 'StateRecord',
  'SourceSystem', 'SourceRecord', 'DataSource', 'SourceNamespace',
]);

/** @param {SearchRecord} record */
function identifiers(record) {
  return [record.data.nameZh, record.id, record.data.businessCode, record.data.testCaseKey, record.data.externalTicketCode].map(normalized);
}

/**
 * @param {SearchRecord} record
 * @param {string} query
 * @param {Record<string, SearchRecord | undefined>} byId
 * @param {string} [typeName]
 */
export function matchesRecordSearch(record, query, byId, typeName) {
  if (!query.trim()) return true;
  const affiliation = record.type === 'Person' ? record.data.belongsToOrg : null;
  const organizationIds = Array.isArray(affiliation) ? affiliation : affiliation ? [affiliation] : [];
  const organizations = organizationIds.flatMap(id => {
    const organization = byId[id];
    return organization && !organization.archived ? [organization.data.nameZh, organization.data.businessCode] : [];
  });
  const text = [...identifiers(record), record.data.description, typeName, ...organizations].map(normalized).join(' ');
  return normalized(query).split(/\s+/).every(word => text.includes(word));
}

/** 普通浏览优先看业务名称，按编号搜索时显示完整命中值。
 * @param {SearchRecord & { frozen?: boolean }} record
 * @param {string} query
 * @param {boolean} [recycled]
 */
export function recordListNote(record, query, recycled = false) {
  const id = normalized(record.id);
  const name = normalized(record.data.nameZh);
  const matched = normalized(query).split(/\s+/).some(term => term && id.includes(term) && !name.includes(term));
  return [
    recycled ? record.id : name && matched && '编号 ' + record.id,
    record.archived && '已归档',
    record.frozen && '已冻结',
  ].filter(Boolean).join(' · ');
}

/** @param {SearchRecord} record @param {string} query */
export function globalSearchRank(record, query) {
  const search = normalized(query), keys = identifiers(record);
  if (search && keys.includes(search)) return 0;
  if (internalTypes.has(record.type)) return 3;
  return search && keys.some(key => key.startsWith(search)) ? 1 : 2;
}
