export const accountRoleNames = Object.freeze({
  admin: '系统管理员',
  director: '研发中心总监',
  manager: '部门经理',
  member: '业务成员',
  viewer: '只读访客',
});

export const managementRoles = Object.freeze(['manager', 'director']);
export const isManagementRole = role => managementRoles.includes(role);

const organizationTypes = new Set(['Organization', 'OrganizationalUnit', 'Team']);
export const isManagedOrganization = record => !!record && !record.deleted && !record.archived && organizationTypes.has(record.type);

function directOrganizations(personId, records) {
  const person = records.find(item => item.id === personId && item.type === 'Person' && !item.deleted && !item.archived);
  const assigned = person?.data.belongsToOrg;
  return (Array.isArray(assigned) ? assigned : [assigned])
    .filter(id => records.some(record => record.id === id && isManagedOrganization(record)));
}

export function containsOrganization(scopeId, targetId, records) {
  const visited = new Set();
  let current = records.find(record => record.id === targetId && isManagedOrganization(record));
  while (current && !visited.has(current.id)) {
    if (current.id === scopeId) return true;
    visited.add(current.id);
    current = records.find(record => record.id === current.data.orgUnitOf && isManagedOrganization(record));
  }
  return false;
}

export function canChooseManagementOrganization(role, personId, scopeId, records) {
  const scope = records.find(record => record.id === scopeId && isManagedOrganization(record));
  if (!scope || scope.type === 'Organization') return false;
  const direct = directOrganizations(personId, records);
  if (role === 'director') return scope.type === 'OrganizationalUnit'
    && direct.some(id => id !== scopeId && containsOrganization(scopeId, id, records));
  return role === 'manager' && direct.some(id => containsOrganization(id, scopeId, records));
}

export function effectiveManagementOrganizationId(user, records) {
  if (user.managementOrgId != null) {
    return canChooseManagementOrganization(user.role, user.personId, user.managementOrgId, records) ? user.managementOrgId : null;
  }
  if (user.role !== 'manager') return null;
  const direct = directOrganizations(user.personId, records)
    .filter(id => records.some(record => record.id === id && record.type !== 'Organization'));
  return direct.length === 1 ? direct[0] : null;
}
