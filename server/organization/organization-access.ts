import { isA } from '../ontology/catalog.mjs';
import { containsOrganization, effectiveManagementOrganizationId, isManagedOrganization } from '../../shared/organization/account-roles.mjs';

type ScopeRecord = {
  id: string;
  type: string;
  data: Record<string, unknown>;
  archived?: boolean;
  deleted?: boolean;
};
type ScopeUser = { personId?: string | null; managementOrgId?: string | null };
type OrganizationIndex = { byId: Map<string, ScopeRecord>; organizationRows: ScopeRecord[] };
type ManagementUser = ScopeUser & { role: string };

const organizationTypes = ['Organization', 'OrganizationalUnit'];
const authorityTypes = [...organizationTypes, 'Person', 'Position', 'AccessGrant'];
const sensitivePersonnelTypes = new Set(['CompensationRecord', 'PerformanceAssessment', 'CultureAssessment']);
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

export function isOrganizationAuthority(type: string) {
  return authorityTypes.some(parent => isA(type, parent));
}

export function isPersonalBusinessRecord(record: ScopeRecord) {
  return record.type === 'LeaveRequest' || record.type === 'WorkLog';
}

export function isSensitivePersonnelRecord(type: string) {
  return sensitivePersonnelTypes.has(type);
}

// 只复用当前业务快照的记录查找。调岗、封存与权限决定仍按本次登录重新判断。
function liveRecord(records: ScopeRecord[], id: unknown, index?: OrganizationIndex) {
  if (!index) return records.find(item => item.id === id && !item.deleted && !item.archived);
  const item = typeof id === 'string' ? index.byId.get(id) : undefined;
  return item && !item.deleted && !item.archived ? item : undefined;
}

export function directorCanReviewPersonnel(user: ManagementUser, record: ScopeRecord, records: ScopeRecord[], index?: OrganizationIndex) {
  if (user.role !== 'director' || !isSensitivePersonnelRecord(record.type)) return false;
  const organizationsByPerson = index?.organizationRows ?? records;
  const centerId = effectiveManagementOrganizationId(user, organizationsByPerson);
  if (!centerId) return false;
  const subjectId = record.type === 'CompensationRecord' ? record.data.amountFor : record.data.assessesAgent;
  const subject = liveRecord(records, subjectId, index);
  if (!subject) return false;
  const organizations = isManagedOrganization(subject) ? [subject.id] : ids(subject.data.belongsToOrg);
  return organizations.length > 0
    && [...organizations, ...ids(record.data.belongsToOrg)].every(id => containsOrganization(centerId, id, organizationsByPerson));
}

export function isAssignedTo(user: ScopeUser, record: ScopeRecord) {
  return !!user.personId && (record.data.ownedBy === user.personId || record.data.workAssignee === user.personId);
}

export function managerCanMaintain(
  user: ManagementUser, record: ScopeRecord, records: ScopeRecord[], projectIds: string[], index?: OrganizationIndex,
) {
  const find = (id: unknown) => liveRecord(records, id, index);
  const departmentsOf = (id: unknown) => {
    const person = find(id);
    return person && isA(person.type, 'Person') ? ids(person.data.belongsToOrg) : [];
  };
  const scope = find(effectiveManagementOrganizationId(user, index?.organizationRows ?? records));
  if (!scope && user.role === 'manager' && projectIds.length === 0 && isAssignedTo(user, record)) return true;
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
      // 回收站按目标项目原有的归属核对当前权限，关联的其他项目仍须有效。
      const project = record.deleted && !record.archived && record.id === id && isA(record.type, 'Project')
        ? record : find(id);
      return project && (project.data.ownedBy === user.personId || belongsToScope(project));
    });
  }
  return belongsToScope(record);
}
