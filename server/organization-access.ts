import { isA } from './catalog.mjs';

type ScopeRecord = {
  id: string;
  type: string;
  data: Record<string, unknown>;
  archived?: boolean;
  deleted?: boolean;
};
type ScopeUser = { personId?: string | null; managementOrgId?: string | null };

const organizationTypes = ['Organization', 'OrganizationalUnit'];
const authorityTypes = [...organizationTypes, 'Person', 'Position', 'AccessGrant'];
const businessParents: Record<string, string> = {
  RequirementRevision: 'revisionOfRequirement',
  ProductVersion: 'versionOf',
  DocumentVersion: 'documentVersionOf',
  ProcurementLine: 'procurementLineOf',
  QuoteLine: 'quoteLineOf',
  InspectionFinding: 'foundDuring',
};
const ids = (value: unknown) => (Array.isArray(value) ? value : [value])
  .filter((id): id is string => typeof id === 'string' && id.length > 0);

export function isManagedOrganization(record?: ScopeRecord) {
  return !!record && !record.deleted && !record.archived && organizationTypes.some(type => isA(record.type, type));
}

export function isOrganizationAuthority(type: string) {
  return authorityTypes.some(parent => isA(type, parent));
}

export function isPersonalBusinessRecord(record: ScopeRecord) {
  return record.type === 'LeaveRequest' || record.type === 'WorkLog';
}

export function isAssignedTo(user: ScopeUser, record: ScopeRecord) {
  return !!user.personId && (record.data.ownedBy === user.personId || record.data.workAssignee === user.personId);
}

export function managerCanMaintain(
  user: ScopeUser, record: ScopeRecord, records: ScopeRecord[], projectIds: string[],
) {
  const find = (id: unknown) => records.find(item => item.id === id && !item.deleted && !item.archived);
  const departmentsOf = (id: unknown) => {
    const person = find(id);
    return person && isA(person.type, 'Person') ? ids(person.data.belongsToOrg) : [];
  };
  const direct = departmentsOf(user.personId).filter(id => isManagedOrganization(find(id)));
  const scope = find(user.managementOrgId ?? (direct.length === 1 ? direct[0] : null));
  const inScope = (orgId: unknown) => {
    const visited = new Set<string>();
    let org = find(orgId);
    while (org && isManagedOrganization(org) && !visited.has(org.id)) {
      if (org.id === scope?.id) return true;
      visited.add(org.id);
      org = find(org.data.orgUnitOf);
    }
    return false;
  };
  const belongsToScope = (item: ScopeRecord) => {
    const visited = new Set<string>();
    let current: ScopeRecord | undefined = item;
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      const data: ScopeRecord['data'] = current.data;
      const explicit = ids(data.belongsToOrg);
      if (explicit.length) return explicit.every(inScope);
      const assignmentOrg = data.employmentUnit ?? data.assignmentScope;
      if (isManagedOrganization(find(assignmentOrg))) return inScope(assignmentOrg);
      const departments = departmentsOf(data.workAssignee ?? data.assignmentAgent ?? data.ownedBy);
      if (departments.length) return departments.every(inScope);
      if (isAssignedTo(user, current)) return true;
      current = current.type === 'ChangeRequest'
        ? ids(data.aboutEntity).map(find).find(item => item?.type === 'RequirementRevision')
        : find(data[businessParents[current.type]]);
    }
    return false;
  };
  // 项目引用需求时，仍由该需求原来的责任组织办理。
  if (isA(record.type, 'Requirement')) return belongsToScope(record);
  if (record.type === 'RequirementRevision') {
    const requirement = find(record.data.revisionOfRequirement);
    return !!requirement && belongsToScope(requirement);
  }
  if (projectIds.length) {
    if (record.type === 'ChangeRequest' && !belongsToScope(record)) return false;
    return projectIds.every(id => {
      const project = find(id);
      return project && (project.data.ownedBy === user.personId || belongsToScope(project));
    });
  }
  return belongsToScope(record);
}
