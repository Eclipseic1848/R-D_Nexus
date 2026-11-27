import { containsOrganization, isManagedOrganization } from '../shared/account-roles.mjs';
import { catalog, isA } from './catalog.mjs';
import { isSensitivePersonnelRecord } from './organization-access.ts';

export type WenceRecord = { id: string; type: string; data: Record<string, unknown>; deleted?: boolean; archived?: boolean; frozen?: boolean; createdAt?: string; updatedAt?: string; version?: number; allocationEndedAt?: number };
export type WenceUser = { id: string; role: string; personId?: string; managementOrgId?: string | null };

export function canUseWence(user: WenceUser | null, administrator: string) {
  return !!user && ((user.id === 'lipengbo' && user.role === 'director')
    || (user.id === administrator && user.role === 'admin'));
}

export const strings = (value: unknown): string[] => [value].flat().filter((id): id is string => typeof id === 'string' && !!id);
export const label = (row: WenceRecord) => strings(row.data.nameZh)[0] ?? row.id;

const sourceRelations: Record<string, string[]> = {
  RequirementRevision: ['revisionOfRequirement'], ChangeRequest: ['affects', 'aboutEntity'],
  Task: ['taskInProject'], Sprint: ['sprintOf', 'inProject'], Milestone: ['milestoneOf'],
  ProductVersion: ['versionOf'], ModuleVersion: ['moduleVersionOf'], Baseline: ['baselineFor'],
  TestPlan: ['targetsVersion', 'tests'], TestCase: ['coversRequirement', 'testCaseOf'],
  TestRequest: ['targetsVersion', 'executionPlan', 'aboutEntity'], TestExecution: ['executionRequest', 'executionPlan', 'resultForCase'],
  TestResult: ['resultOfExecution'], Defect: ['affects', 'resultForCase'], Release: ['targetsVersion'],
  Deliverable: ['deliverableOf'], DeliveryBatch: ['batchOf'], AcceptanceRecord: ['acceptanceOf'],
  Risk: ['affects'], Issue: ['affects'], Decision: ['decisionAbout'], Review: ['reviews'],
  InspectionFinding: ['foundDuring'], ResourceAllocation: ['allocatedTo', 'workFor'],
  ProcurementLine: ['procurementLineOf'], QuoteLine: ['quoteLineOf'], ContractObligation: ['obligationOf'],
  Feedback: ['feedbackAbout'], Quote: ['forOpportunity'], SupportActivity: ['forOpportunity', 'aboutEntity'],
  ApplicationCase: ['aboutEntity'], MetricObservation: ['observes', 'aboutEntity'],
  KeyResult: ['keyResultOf'], DocumentVersion: ['documentVersionOf'], SourceRecord: ['sourceOfRecord', 'aboutEntity'],
  CalibrationRecord: ['calibrationOf'], WorkAllocation: ['workFor'], WorkLog: ['workFor'], ExternalWorkOrder: ['aboutEntity', 'affects'],
};
// 只有业务归属关系能传递范围。客户、供应商和引用资料不会授权其其他业务。
const exclude = new Set(['AccessGrant', 'PermissionPolicy', 'CredentialReference', 'ActionDefinition', 'ActionExecution', 'AuditRecord', 'StateRecord']);

export function wenceScope(user: WenceUser, all: WenceRecord[], canRead: (row: WenceRecord) => boolean) {
  const active = all.filter(row => !row.deleted && !row.archived);
  const byId = new Map(active.map(row => [row.id, row]));
  const centers = active.filter(row => row.type === 'OrganizationalUnit' && row.data.nameZh === '研发中心');
  const center = centers.length === 1 ? centers[0] : centers.find(row => row.id === user.managementOrgId);
  if (!center) return { records: [], center: undefined };
  const inCenter = (id: string) => containsOrganization(center.id, id, active);
  const organizations = new Set(active.filter(row => isManagedOrganization(row) && inCenter(row.id)).map(row => row.id));
  const scope = new Set<string>();
  const readable = active.filter(row => canRead(row) && !exclude.has(row.type));
  const parents = (row: WenceRecord) => {
    if (row.type === 'AttendanceSummary') {
      const subjects = strings(row.data.aboutEntity);
      return subjects.length === 1 && byId.get(subjects[0])?.type === 'Person' ? subjects : [];
    }
    const keys = isA(row.type, 'FinancialRecord') ? ['amountFor'] : sourceRelations[row.type] ?? [];
    return keys.flatMap(key => strings(row.data[key]));
  };
  for (const row of readable) {
    const direct = strings(row.data.belongsToOrg);
    const assignment = strings(row.data.employmentUnit ?? row.data.assignmentScope).filter(id => isManagedOrganization(byId.get(id)));
    const person = byId.get(strings(row.data.workAssignee ?? row.data.assignmentAgent ?? row.data.ownedBy)[0]);
    const owners = person?.type === 'Person' ? strings(person.data.belongsToOrg) : [];
    const explicit = direct.length ? direct : assignment;
    const ownerScope = parents(row).length ? [] : owners;
    const attribution = explicit.length ? explicit : ownerScope;
    if (organizations.has(row.id) || (attribution.length && attribution.every(id => organizations.has(id)))) scope.add(row.id);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of readable) {
      if (scope.has(row.id) || strings(row.data.belongsToOrg).length || isManagedOrganization(row)) continue;
      const ids = parents(row);
      if (ids.length && ids.every(id => scope.has(id))) { scope.add(row.id); changed = true; }
    }
  }
  const supports = new Set(readable.filter(row => scope.has(row.id)).flatMap(row => [
    ...strings(row.data.hasCustomer), ...strings(row.data.hasParty), ...strings(row.data.requestedBy), ...strings(row.data.metricDefinition),
    ...strings(row.data.supportedBy), ...strings(row.data.sourcedFrom),
    ...strings(row.data.currentStatus), ...strings(row.data.inPeriod),
    ...(row.type === 'AttendanceSummary' ? strings(row.data.classifiedAs) : []),
  ]));
  // 仅带出可见工作安排的实际结束时刻，办理历史本身不进入模型检索。
  const endedAt = new Map<string, number>();
  for (const state of active) {
    if (state.type !== 'StateRecord' || state.data.stateDimension !== '业务办理' || state.data.effectiveTo) continue;
    const allocation = byId.get(strings(state.data.stateOf)[0]);
    if (allocation?.type !== 'WorkAllocation' || !scope.has(allocation.id)) continue;
    const value = strings(state.data.stateValue)[0];
    if (value !== allocation.data.currentStatus || byId.get(value)?.data.nameZh !== '已结束' || !canRead(state)) continue;
    const time = Date.parse(strings(state.data.recordedAt)[0]);
    if (Number.isFinite(time)) endedAt.set(allocation.id, time);
  }
  const records = readable.filter(row => scope.has(row.id) || (supports.has(row.id)
    && ['Customer', 'MetricDefinition', 'DataSource', 'SourceRecord', 'ControlledConcept', 'TimePeriod'].includes(row.type)));
  return { records: records.map(row => endedAt.has(row.id) ? { ...row, allocationEndedAt: endedAt.get(row.id) } : row), center };
}

export function scopedRecordFields(row: WenceRecord, visible: Map<string, WenceRecord>) {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row.data)) {
    if (['contactReference', 'entityId', 'securityLevel', 'fileLocation', 'isSynthetic'].includes(key)) continue;
    if (catalog.relations[key]) {
      const related = strings(value).flatMap(id => visible.has(id) && !isSensitivePersonnelRecord(visible.get(id)!.type)
        ? [{ id, title: label(visible.get(id)!) }] : []);
      if (related.length) fields[catalog.relations[key].name] = related.slice(0, 15);
    } else if (catalog.attributes[key] && (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string')) {
      fields[catalog.attributes[key].name] = typeof value === 'string' ? value.slice(0, 3000) : value;
    }
  }
  return fields;
}
