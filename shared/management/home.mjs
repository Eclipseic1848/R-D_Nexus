export function homeRouteFor(type, catalog) {
  const seen = new Set();
  while (type && !seen.has(type)) {
    const group = catalog.groups.find(item => item.members.includes(type));
    if (group) return group.id;
    seen.add(type);
    const definition = catalog.classes[type];
    const named = definition && catalog.groups.find(item => item.id === definition.group || item.name === definition.group);
    if (named) return named.id;
    type = definition?.parent;
  }
  return 'D11';
}

// 仅从本次已验权的记录取最近四条。负责人和状态仍由当前岗位可见的关联记录解析。
export function recentlyUpdatedRecords(records, catalog) {
  const included = new Map();
  return records.filter(({ type, archived, deleted }) => {
    if (archived || deleted) return false;
    if (!included.has(type)) included.set(type, ['D02', 'D03', 'D04'].includes(homeRouteFor(type, catalog)));
    return included.get(type);
  }).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 4)
    .map(({ id, type, frozen, data: { nameZh, ownedBy, currentStatus } }) => ({
      id, type, frozen, data: { nameZh, ownedBy, currentStatus },
    }));
}
