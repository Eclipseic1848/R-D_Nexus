export function parseWorkspaceRoute(location) {
  const separator = location.indexOf('?');
  return {
    route: separator < 0 ? location : location.slice(0, separator),
    params: new URLSearchParams(separator < 0 ? '' : location.slice(separator + 1)),
  };
}

export function readWorkspaceHash(hash) {
  return parseWorkspaceRoute(decodeURIComponent(hash.slice(1)) || 'D02');
}

export function workspaceRoute(route, params) {
  const query = new URLSearchParams(params).toString();
  return query ? route + '?' + query : route;
}

export function listState(params = new URLSearchParams()) {
  return {
    query: params.get('q') || '', type: params.get('type') || '',
    stage: params.get('status') || '', owner: params.get('owner') || '',
    sort: params.get('sort') || 'updated',
    page: Math.max(1, Number.parseInt(params.get('page'), 10) || 1),
  };
}

const normalized = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const internalTypes = new Set([
  'ActionDefinition', 'ActionExecution', 'AuditRecord', 'ControlledConcept', 'StateRecord',
  'SourceSystem', 'SourceRecord', 'DataSource', 'SourceNamespace',
]);

function identifiers(record) {
  return [record.data.nameZh, record.id, record.data.businessCode].map(normalized);
}

export function matchesRecordSearch(record, query, byId, typeName) {
  if (!query.trim()) return true;
  const organizationIds = record.type === 'Person' ? [].concat(record.data.belongsToOrg || []) : [];
  const organizations = organizationIds.flatMap(id => {
    const organization = byId[id];
    return organization && !organization.archived ? [organization.data.nameZh, organization.data.businessCode] : [];
  });
  const text = [...identifiers(record), record.data.description, typeName, ...organizations].map(normalized).join(' ');
  return normalized(query).split(/\s+/).every(word => text.includes(word));
}

export function globalSearchRank(record, query) {
  const search = normalized(query), keys = identifiers(record);
  if (search && keys.includes(search)) return 0;
  if (internalTypes.has(record.type)) return 3;
  return search && keys.some(key => key.startsWith(search)) ? 1 : 2;
}
