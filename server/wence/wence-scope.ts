import { containsOrganization, isManagedOrganization } from '../../shared/organization/account-roles.mjs';
import { catalog, isA } from '../ontology/catalog.mjs';
import { isSensitivePersonnelRecord } from '../organization/organization-access.ts';
import { shanghaiDate } from '../../shared/time/time.mjs';

export type WenceRecord = { id: string; type: string; data: Record<string, unknown>; deleted?: boolean; archived?: boolean; frozen?: boolean; createdAt?: string; updatedAt?: string; version?: number; allocationEndedAt?: number; wenceEvidence?: 'record' | 'limited'; wenceOccupiedWindows?: { from: string; to: string }[]; wenceProjectDuty?: '本人负责' | '本部协作'; wenceSharedStaffing?: Pick<WenceRecord, 'type' | 'data'>[] };
export type WenceUser = { id: string; role: string; personId?: string | null; managementOrgId?: string | null };
export type WenceRole = 'knowledge' | 'ip' | 'quality' | 'algorithm' | 'product' | 'project';
export type WenceProfile = { role: 'center' | WenceRole; label: string; organizationId?: string; personId?: string };
type Account = { id: string; personId?: string | null; active: boolean; expiresAt?: string | null };

export function canUseCenterWence(user: WenceUser | null, administrator: string) {
  return !!user && ((user.id === 'lipengbo' && user.role === 'director')
    || (user.id === administrator && user.role === 'admin'));
}

export const strings = (value: unknown): string[] => [value].flat().filter((id): id is string => typeof id === 'string' && !!id);
export const label = (row: WenceRecord) => strings(row.data.nameZh)[0] ?? row.id;

const nominated: Record<string, [WenceRole, department: string, position: string, focus: string]> = {
  A00007: ['knowledge', '总监办', '首席知识官', '知识维护与复用'],
  A01665: ['quality', '测试部', '经理', '提测、缺陷与回归'],
  A02148: ['ip', '知识产权部', '经理', '我负责的申报与办理'],
  A03983: ['product', '产品部', '产品总监', '我负责的产品'],
  A06626: ['project', '研发二部', '经理', '本部排期与我负责的项目'],
  A10851: ['project', '研发一部', '经理', '本部排期与我负责的项目'],
  A12719: ['algorithm', '算法部', '经理', '算法评测与资源排期'],
  A09454: ['product', '产品部', '产品总监', '我负责的产品'],
};

export function wenceCenter(user: WenceUser, active: WenceRecord[]) {
  const centers = active.filter(row => row.type === 'OrganizationalUnit' && row.data.nameZh === '研发中心');
  return centers.length === 1 ? centers[0] : centers.find(row => row.id === user.managementOrgId);
}

export function wenceProfile(user: WenceUser | null, administrator: string, records: WenceRecord[], accounts: Account[]): WenceProfile | null {
  if (canUseCenterWence(user, administrator)) return { role: 'center', label: '研发中心' };
  if (!user?.personId || ['viewer', 'admin'].includes(user.role)) return null;
  const active = records.filter(row => !row.deleted && !row.archived);
  const person = active.find(row => row.id === user.personId && row.type === 'Person');
  const codes = [...new Set(strings(person?.data.businessCode).filter(code => Object.hasOwn(nominated, code)))];
  if (!person || codes.length !== 1) return null;
  const [code] = codes;
  if (active.filter(row => row.type === 'Person' && strings(row.data.businessCode).includes(code)).length !== 1) return null;
  const bound = accounts.filter(account => account.active && account.personId === person.id
    && (!account.expiresAt || Date.parse(account.expiresAt) > Date.now()));
  if (bound.length !== 1 || bound[0].id !== user.id) return null;
  const [role, department, position, focus] = nominated[code];
  const center = wenceCenter(user, active);
  const byId = new Map(active.map(row => [row.id, row]));
  const organizations = strings(person.data.belongsToOrg).filter(id => center && isManagedOrganization(byId.get(id))
    && byId.get(id)?.data.nameZh === department && containsOrganization(center.id, id, active));
  if (organizations.length !== 1) return null;
  const organizationId = organizations[0], today = shanghaiDate();
  const jobs = active.filter(({ type, data }) => type === 'Employment' && data.assignmentAgent === person.id
    && data.employmentUnit === organizationId && (!data.effectiveFrom || String(data.effectiveFrom) <= today)
    && (!data.effectiveTo || today < String(data.effectiveTo))
    && (!data.currentStatus || ['已确认', '已生效'].includes(String(byId.get(String(data.currentStatus))?.data.nameZh))));
  const latest = jobs.map(row => String(row.data.effectiveFrom || '')).sort().at(-1);
  const positions = new Set(jobs.filter(row => String(row.data.effectiveFrom || '') === latest).map(row => row.data.holdsPosition));
  const current = byId.get(String([...positions][0]));
  if (positions.size !== 1 || current?.type !== 'Position' || current.data.nameZh !== position) return null;
  return { role, label: department + ' · ' + focus, organizationId, personId: person.id };
}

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
  const center = wenceCenter(user, active);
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
  const business = readable.filter(row => scope.has(row.id));
  const customers = new Set(business.flatMap(row => strings(row.data.hasCustomer)));
  const supports = new Set(business.flatMap(row => [
    ...strings(row.data.metricDefinition),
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
    && ['MetricDefinition', 'DataSource', 'SourceRecord', 'ControlledConcept', 'TimePeriod'].includes(row.type)));
  // 业务关系只用于识别客户。中心外客户只带出名称，不沿其组织或其他业务继续扩展。
  for (const row of readable) {
    if (!scope.has(row.id) && customers.has(row.id) && isA(row.type, 'Agent')) {
      records.push({ id: row.id, type: row.type, data: { nameZh: label(row) }, wenceEvidence: 'limited' });
    }
  }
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
      const name = catalog.attributes[key].name + (key === 'effectiveTo' ? '（不含当日）' : '');
      fields[name] = typeof value === 'string' ? value.slice(0, 3000) : value;
    }
  }
  return fields;
}
