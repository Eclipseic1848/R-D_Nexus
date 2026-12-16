import { containsOrganization, isManagedOrganization } from '../../shared/organization/account-roles.mjs';
import { knowledgeSourceTypes } from '../../shared/knowledge/knowledge-passages.mjs';
import { catalog, isA } from '../ontology/catalog.mjs';
import { canReadSharedKnowledge } from '../knowledge/knowledge-access.ts';
import { resourceWindow } from '../organization/resource-scheduling.ts';
import { nextCalendarDate, shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';
import type { WenceRecord, WenceRole, WenceUser } from './wence-scope.ts';

type Publication = { status: string; organizationId: string; seriesId: string; revision: number };
type PolicyRecord = WenceRecord & { knowledgeLibrary?: Publication };
type OccupiedWindow = { from: string; to: string };
export type ScopedWenceRecord = PolicyRecord & { wenceEvidence: 'record' | 'limited'; wenceOccupiedWindows?: OccupiedWindow[] };

const ids = (value: unknown): string[] => (Array.isArray(value) ? value : [value])
  .filter((item): item is string => typeof item === 'string' && item.length > 0);
const links = (row: WenceRecord, fields: string[]) => fields.flatMap(field => ids(row.data[field]));
const matches = (row: WenceRecord, types: string[]) => types.some(type => isA(row.type, type));
const nonemptySubset = (values: string[], scope: Set<string>) => values.length > 0 && values.every(id => scope.has(id));
const active = (row: WenceRecord) => !row.deleted && !row.archived;

const testTypes = ['TestPlan', 'TestRequest', 'TestCase', 'TestExecution', 'TestResult', 'Defect'];
const projectTypes = ['Task', 'Milestone', 'Sprint', 'Risk', 'Issue', 'Review', 'Decision', 'TestPlan', 'TestRequest', 'TestCase',
  'TestExecution', 'TestResult', 'Release', 'Deliverable', 'DeliveryBatch', 'AcceptanceRecord', 'WorkAllocation', 'WorkLog'];
const productTypes = ['ProductVersion', 'Requirement', 'RequirementRevision', 'ChangeRequest', 'Feedback', 'Project', 'Milestone', 'Task',
  'TestPlan', 'TestRequest', 'TestCase', 'TestExecution', 'TestResult', 'Defect', 'Release', 'Deliverable', 'DeliveryBatch', 'AcceptanceRecord'];
const evidenceTypes = ['Document', 'DocumentVersion', 'SourceRecord'];
const linksByType: Record<string, string[]> = {
  Product: ['inProductLine'], ProductVersion: ['versionOf'], Requirement: ['targetsVersion', 'parentRequirement'],
  RequirementRevision: ['revisionOfRequirement', 'targetsVersion'], ChangeRequest: ['affects', 'aboutEntity'], Feedback: ['feedbackAbout', 'convertedToRequirement'],
  Project: ['supportsProduct', 'subprojectOf'], Task: ['taskInProject', 'parentTask'], Milestone: ['milestoneOf'],
  Sprint: ['contributesTo', 'aboutEntity'], Risk: ['affects'], Issue: ['affects'], Review: ['reviews'], Decision: ['decisionAbout'],
  TestPlan: ['targetsVersion'], TestRequest: ['requestPlan', 'targetsVersion'], TestCase: ['coversRequirement', 'tracesRequirement'],
  TestExecution: ['executionRequest', 'executionPlan', 'executesCase', 'targetsVersion'], TestResult: ['resultOfExecution'],
  Defect: ['affects', 'blocks'], Release: ['targetsVersion'], Deliverable: ['deliverableOf'], DeliveryBatch: ['batchOf'],
  AcceptanceRecord: ['acceptanceOf'], WorkAllocation: ['workFor'], WorkLog: ['workFor'], FilingSubmission: ['submissionFor'],
  ExaminationRound: ['examinationCase'], FeeObligation: ['feeCase'], DocumentVersion: ['documentVersionOf'],
  SourceRecord: ['sourceOfRecord'], VersionUsageRecord: ['usedVersion'],
};
const identity = ['nameZh', 'businessCode', 'currentStatus'];
const dates = ['plannedStart', 'plannedEnd', 'actualStart', 'actualEnd', 'effectiveFrom', 'effectiveTo',
  'reportedDate', 'recordedAt', 'confirmedDate', 'inPeriod'];
const schedule = [...identity, ...dates, 'belongsToOrg', 'ownedBy', 'workAssignee', 'workFor', 'effortValue', 'effortUnit', 'participatedBy'];
const contextFields = [...schedule, 'taskInProject', 'targetsVersion', 'versionOf', 'milestoneOf', 'resultCode', 'priorityRank', 'severityCode'];
const businessFields = [...contextFields, 'description', 'acceptanceCriteria', 'testScope', 'entryCriteria', 'exitCriteria', 'testCaseKey',
  'dependsOn', 'blocks', 'planCase', 'planRequirement', 'resultForCase', 'produces', 'plannedEnvironment', 'testedIn', 'usesResource',
  'supportedBy', 'sourcedFrom', 'aboutEntity', 'governedBy',
  'capturesKnowledge', 'revealsDefect', 'versionLabel', 'revisionId', 'likelihood', 'impactScore', 'trackingInterval', 'verificationResult',
  'hasCustomer', 'requestedBy', 'resultCode', 'usedVersion', 'usageFor', 'usageEnvironment', 'classifiedAs'];
const applicationFields = ['applicationKind', 'procedureKind', 'jurisdiction', 'filingRoute', 'handlingMode', 'externalCaseNumber',
  'internalDueOn', 'applicationSubject', 'applicationOffice', 'applicationProject', 'protects', 'submittedAt', 'submissionChannel',
  'receiptNumber', 'submittedMaterial', 'noticeVersion', 'noticeKind', 'noticeReceivedOn', 'replySubmission', 'replyDueOn', 'roundNumber',
  'programDeadline', 'feeKind', 'feeDueOn', 'maintenanceYear'];
const financeFields = [...identity, 'amountFor', 'inPeriod', 'amount', 'currency', 'confirmedDate', 'effectiveFrom', 'effectiveTo', 'allocatedFromCost'];
const allocationFields = [...identity, ...dates, 'allocatedResource', 'allocatedTo', 'quantity', 'unitCode', 'calibrationOf'];
const readingFields = [...businessFields, 'questionText', 'answerText', 'sourceSheet', 'sourceCell', 'sourceField', 'decisionReason'];
const settled = /^(已确认|已批准|已生效|已发布)$/u;
const published = /^(已确认|已发表|已发布|已归档|已生效)$/u;
const reported = /^(已提交|待评审|已确认)$/u;

function relationshipFields(row: WenceRecord, relations: Record<string, string[]>) {
  return relations[row.type] ?? Object.entries(relations).find(([type]) => isA(row.type, type))?.[1] ?? [];
}

export function scopeWenceRole(
  profile: WenceRole, user: WenceUser, records: PolicyRecord[], centerId: string, authorizationRecords: PolicyRecord[] = records,
  organizationId?: string,
): ScopedWenceRecord[] {
  const all = authorizationRecords.filter(active);
  const readable = records.filter(active);
  const byId = new Map(all.map(row => [row.id, row]));
  const read = new Map(readable.map(row => [row.id, row]));
  const actor = user.personId && byId.get(user.personId);
  if (!actor || actor.type !== 'Person') return [];
  const inCenter = (id: string) => containsOrganization(centerId, id, all);
  const departments = ids(actor.data.belongsToOrg).filter(id => id !== centerId && inCenter(id) && (!organizationId || id === organizationId));
  if (departments.length !== 1) return [];
  const department = departments[0];
  const belongs = (value: unknown, scope: string) => {
    const organizations = ids(value);
    return organizations.length > 0 && organizations.every(id => containsOrganization(scope, id, all));
  };
  const organizationsOf = (row: WenceRecord) => ids(row.data.belongsToOrg).length ? row.data.belongsToOrg
    : ids(row.data.workAssignee ?? row.data.ownedBy).flatMap(id => ids(byId.get(id)?.data.belongsToOrg));
  const inDepartment = (row: WenceRecord) => belongs(organizationsOf(row), department);
  const inCenterOrUnassigned = (row: WenceRecord) => !ids(row.data.belongsToOrg).length || belongs(row.data.belongsToOrg, centerId);
  const status = (row: WenceRecord) => String(byId.get(ids(row.data.currentStatus)[0])?.data.nameZh ?? '');
  const personalKnowledge = (row: WenceRecord) => row.type === 'KnowledgeItem' && row.data.securityLevel === 'restricted'
    && (ids(row.data.ownedBy).includes(actor.id) || canReadSharedKnowledge(row, actor.id, all));
  const today = shanghaiDate();
  const activeDuties = (names: RegExp) => readable.filter(row => row.type === 'RoleAssignment'
    && names.test(String(byId.get(ids(row.data.assignmentRole)[0])?.data.nameZh ?? ''))
    && /^(已生效|已确认|生效中)$/u.test(status(row))
    && (!row.data.effectiveFrom || String(row.data.effectiveFrom).slice(0, 10) <= today)
    && (!row.data.effectiveTo || String(row.data.effectiveTo).slice(0, 10) > today));
  const duty = (types: string[], appointments: PolicyRecord[]) => {
    const official = new Set(appointments.filter(row => ids(row.data.assignmentAgent).includes(actor.id)
      || profile === 'product' && ids(row.data.assignmentAgent).includes(department))
      .flatMap(row => ids(row.data.assignmentScope)));
    return readable.filter(row => matches(row, types)
      && inCenterOrUnassigned(row)
      && (ids(row.data.ownedBy).includes(actor.id) || official.has(row.id)));
  };
  const selections = new Map<string, { fields: string[]; original: boolean }>();
  const managedProjects = new Set<string>();
  const productResponsibilities: PolicyRecord[] = [];
  function add(row: PolicyRecord, fields: string[], original = false) {
    if (selections.has(row.id)) return false;
    selections.set(row.id, { fields: [...fields, ...relationshipFields(row, linksByType)], original });
    return true;
  }
  const addLinks = (rows: PolicyRecord[], fields: string[], eligible: (row: PolicyRecord) => boolean, fieldsToKeep: string[], original = false) => {
    for (const id of rows.flatMap(row => links(row, fields))) {
      const target = read.get(id);
      if (target && eligible(target)) add(target, fieldsToKeep, original);
    }
  };
  function expand(roots: PolicyRecord[], types: string[], fields: (row: PolicyRecord) => string[] = () => businessFields,
    parentsOf = (row: PolicyRecord) => links(row, relationshipFields(row, linksByType))) {
    const scope = new Set(roots.map(row => row.id));
    for (const root of roots) add(root, fields(root));
    // 只有业务归属往下传递，引用、客户和协作依赖不会扩展到其他业务。
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of readable) {
        if (!matches(row, types) || scope.has(row.id) || !inCenterOrUnassigned(row)) continue;
        if (row.type === 'WorkLog' && !reported.test(status(row))) continue;
        const parents = parentsOf(row);
        if (nonemptySubset(parents, scope)) {
          scope.add(row.id);
          add(row, fields(row));
          changed = true;
        }
      }
    }
    return readable.filter(row => scope.has(row.id));
  }

  if (profile === 'knowledge') {
    const knowledge = readable.filter(row => knowledgeSourceTypes.includes(row.type)
      && (row.knowledgeLibrary ? row.knowledgeLibrary.status === 'published'
        && (inCenter(row.knowledgeLibrary.organizationId) || personalKnowledge(row))
        : published.test(status(row)) && (personalKnowledge(row) || belongs(organizationsOf(row), centerId)
          || row.type === 'DocumentVersion' && inCenterOrUnassigned(row) && ids(row.data.documentVersionOf).some(id => {
            const document = read.get(id);
            return document && belongs(organizationsOf(document), centerId);
          }))));
    for (const row of knowledge) add(row, readingFields, true);
    const retrospectives = readable.filter(row => row.type === 'Retrospective'
      && (belongs(organizationsOf(row), centerId) || links(row, ['capturesKnowledge']).some(id => selections.has(id)))
      && /^(已完成|已确认|已发布)$/u.test(status(row)));
    for (const row of retrospectives) add(row, businessFields);
    const publishedIds = new Set(knowledge.map(row => row.id));
    for (const row of readable) {
      if (row.type === 'VersionUsageRecord' && nonemptySubset(ids(row.data.usedVersion), publishedIds)) add(row, businessFields);
    }
  } else if (profile === 'ip') {
    const roots = readable.filter(row => inDepartment(row) && matches(row, ['ApplicationCase', 'IPRecord']));
    const cases = expand(roots, ['FilingSubmission', 'ExaminationRound', 'FeeObligation', 'Decision', 'Issue'],
      () => [...businessFields, ...applicationFields]);
    addLinks(cases, ['applicationSubject', 'applicationOffice', 'applicationProject', 'protects'],
      row => matches(row, ['IPRecord', 'FundingProgram', 'Project', 'Product', 'ProductVersion', 'Organization', 'OrganizationalUnit']),
      [...identity, ...applicationFields]);
    addLinks(cases, ['governedBy'], row => matches(row, ['Standard', 'EvaluationRule']), readingFields);
    const caseIds = new Set(cases.filter(row => row.type === 'ApplicationCase').map(row => row.id));
    const isCaseEvidence = (row: PolicyRecord) => matches(row, evidenceTypes)
      && ids(row.data.aboutEntity).every(id => byId.get(id)?.type !== 'ApplicationCase' || caseIds.has(id));
    addLinks(cases, ['submittedMaterial', 'noticeVersion', 'supportedBy'], isCaseEvidence, readingFields, true);
    const documents = new Set<string>();
    for (const row of readable) {
      if (!nonemptySubset(ids(row.data.aboutEntity), caseIds) || !isCaseEvidence(row)) continue;
      add(row, readingFields, true);
      if (row.type === 'Document') documents.add(row.id);
    }
    for (const row of readable) {
      if (row.type !== 'DocumentVersion') continue;
      if (ids(row.data.aboutEntity).every(id => caseIds.has(id)) && nonemptySubset(ids(row.data.documentVersionOf), documents))
        add(row, readingFields, true);
      if (!selections.has(row.id)) continue;
      for (const parentId of ids(row.data.documentVersionOf)) {
        const parent = read.get(parentId);
        if (parent?.type !== 'Document' || !isCaseEvidence(parent)) continue;
        // 没有直接案件归属时，只有唯一修订能确定父文档附件的用途。
        if (documents.has(parent.id) || (!ids(parent.data.aboutEntity).length
          && all.filter(item => item.type === 'DocumentVersion' && ids(item.data.documentVersionOf).includes(parentId)).length === 1)) {
          add(parent, readingFields, true);
        }
      }
    }
  } else if (profile === 'product') {
    const appointments = activeDuties(/^(产品总监|产品负责人|产品经理|共同产品负责人|产品线负责人)$/u);
    const portfolio = duty(['Product', 'ProductLine'], appointments);
    const rows = expand(portfolio, ['Product', ...productTypes], row => isA(row.type, 'Task') ? contextFields : businessFields);
    const productIds = new Set(rows.filter(row => matches(row, ['Product', 'ProductLine'])).map(row => row.id));
    const responsibilities = appointments.filter(row => {
      const [agent, other] = ids(row.data.assignmentAgent);
      return !other && (agent === department || read.get(agent)?.type === 'Person')
        && nonemptySubset(ids(row.data.assignmentScope), productIds);
    });
    for (const row of responsibilities) add(row, [...identity, 'assignmentAgent', 'assignmentRole', 'assignmentScope', 'effectiveFrom', 'effectiveTo']);
    addLinks(responsibilities, ['assignmentRole'], row => row.type === 'RoleDefinition', ['nameZh']);
    productResponsibilities.push(...responsibilities, ...rows.filter(row => productIds.has(row.id)));
  } else if (profile === 'project') {
    const projects = duty(['Project'], activeDuties(/^(项目经理|项目负责人|共同项目负责人)$/u));
    for (const project of projects) managedProjects.add(project.id);
    const managed = expand(projects, projectTypes, row => row.type === 'WorkLog' || row.type === 'WorkAllocation' ? schedule : businessFields);
    const local = readable.filter(row => inDepartment(row) && matches(row, ['Task', 'WorkAllocation', 'WorkLog'])
      && (row.type !== 'WorkLog' || reported.test(status(row))));
    for (const row of local) add(row, row.type === 'Task' ? businessFields : schedule);
    addLinks([...managed, ...local], ['dependsOn', 'taskInProject', 'targetsVersion', 'addressesRequirement'],
      row => matches(row, ['Project', 'Task', 'Milestone', 'Requirement', 'ProductVersion']), contextFields);
    for (const row of readable) {
      const owners = ids(row.data.amountFor);
      if (['Budget', 'CostRecord', 'CostAllocation'].includes(row.type) && row.frozen && settled.test(status(row))
        && owners.length === 1 && managedProjects.has(owners[0])) add(row, financeFields);
    }
  } else {
    const assignedTypes = profile === 'algorithm' ? [...testTypes, 'Task', 'Milestone', 'Review', 'VersionUsageRecord'] : testTypes;
    const roots = readable.filter(row => matches(row, assignedTypes) && (inDepartment(row)
      || (row.type === 'TestExecution' && inCenterOrUnassigned(row)
        && ids(row.data.participatedBy).some(id => belongs(byId.get(id)?.data.belongsToOrg, department)))));
    const tested = expand(roots, testTypes, () => businessFields, row => {
      if (row.type === 'TestCase') return [];
      if (row.type === 'TestRequest') return ids(row.data.requestPlan);
      if (row.type === 'TestExecution') {
        const basis = ['executionRequest', 'executionPlan', 'executesCase'].find(field => ids(row.data[field]).length);
        return basis ? ids(row.data[basis]) : [];
      }
      return links(row, relationshipFields(row, linksByType));
    });
    if (profile === 'algorithm') addLinks(tested, ['taskInProject', 'milestoneOf'],
      row => isA(row.type, 'Project') && inCenterOrUnassigned(row), identity);
    addLinks(tested, ['planCase', 'executesCase', 'revealsDefect'], row => matches(row, ['TestCase', 'Defect']), businessFields);
    addLinks(tested, ['targetsVersion', 'coversRequirement', 'tracesRequirement', 'planRequirement'],
      row => matches(row, ['ProductVersion', 'Requirement', 'RequirementRevision']), [...contextFields, 'acceptanceCriteria']);
    const requests = tested.filter(row => row.type === 'TestRequest');
    addLinks(requests, ['aboutEntity'], row => row.type === 'TestCase', businessFields);
    addLinks(requests, ['aboutEntity'], row => row.type === 'RequirementRevision', [...contextFields, 'acceptanceCriteria']);
    const bases = new Set(selections.keys());
    for (const row of readable) {
      if (row.type === 'Release' && nonemptySubset(ids(row.data.targetsVersion), bases)) add(row, contextFields);
      if (profile === 'quality' && row.type === 'Defect' && nonemptySubset(links(row, ['affects', 'blocks']), bases)) add(row, businessFields);
      if (matches(row, ['Deliverable', 'DeliveryBatch', 'AcceptanceRecord'])
        && nonemptySubset(links(row, ['aboutEntity', ...relationshipFields(row, linksByType)]), bases)) add(row, contextFields);
    }
  }

  const workProfiles: WenceRole[] = ['product', 'project', 'quality', 'algorithm'];
  const sharedStaffing = new Map<string, NonNullable<WenceRecord['wenceSharedStaffing']>>();
  if (workProfiles.includes(profile)) {
    const team = readable.filter(row => row.type === 'Person' && inDepartment(row)
      && (profile !== 'product' || row.id === actor.id || ids(row.data.ownedBy).includes(actor.id)));
    const people = new Set(team.map(row => row.id));
    for (const row of team) add(row, [...identity, 'belongsToOrg']);
    const staffingUnits = new Set([department, ...team.flatMap(row => ids(row.data.belongsToOrg))]);
    for (const row of readable) {
      const activity = row.type === 'TrainingActivity' || row.type === 'SupportActivity';
      const persons = ids(row.type === 'AttendanceSummary' ? row.data.aboutEntity
        : activity ? row.data.participatedBy ?? (row.type === 'SupportActivity' ? row.data.ownedBy : undefined)
          : row.data.assignmentAgent ?? row.data.workAssignee ?? row.data.ownedBy);
      if (!nonemptySubset(persons, people)) {
        if (activity) for (const person of new Set(persons.filter(id => people.has(id)))) {
          const { effectiveFrom, effectiveTo, plannedStart, plannedEnd, actualStart, actualEnd, effortValue, effortUnit } = row.data;
          const summary = { type: row.type, data: { effectiveFrom, effectiveTo, plannedStart, plannedEnd, actualStart, actualEnd, effortValue, effortUnit,
            currentStatus: status(row), nameZh: row.type === 'TrainingActivity' ? '培训占用' : '支撑工作' } };
          const activities = sharedStaffing.get(person) ?? [];
          activities.push(summary);
          sharedStaffing.set(person, activities);
        }
        continue;
      }
      if (row.type === 'Employment' && belongs(row.data.employmentUnit, department)) {
        add(row, [...schedule, 'employmentUnit', 'assignmentAgent']);
        for (const unit of ids(row.data.employmentUnit)) staffingUnits.add(unit);
      }
      if (row.type === 'AttendanceSummary') add(row, [...schedule, 'aboutEntity', 'isComplete', 'classifiedAs', 'recordBasis']);
      if (['WorkAllocation', 'WorkLog', 'LeaveRequest', 'TrainingActivity', 'SupportActivity'].includes(row.type)
        && (row.type !== 'WorkLog' || reported.test(status(row)))) add(row, schedule);
    }
    for (const unit of staffingUnits) {
      let organization = read.get(unit);
      while (organization && isManagedOrganization(organization) && add(organization, [...identity, 'orgUnitOf'])) {
        if (organization.id === department) break;
        organization = read.get(ids(organization.data.orgUnitOf)[0]);
      }
    }
  }
  const occupied = new Map<string, OccupiedWindow[]>();
  if (profile === 'quality' || profile === 'algorithm' || profile === 'project') {
    const use = new Set(selections.keys());
    for (const row of readable) {
      if (row.type === 'ResourceAllocation' && (inDepartment(row) || nonemptySubset(ids(row.data.allocatedTo), use))) add(row, allocationFields);
      if (isA(row.type, 'Resource') && inDepartment(row)) add(row, [...identity, 'modelText', 'environmentResource']);
    }
    addLinks(readable.filter(row => selections.has(row.id)), ['allocatedResource', 'plannedEnvironment', 'testedIn', 'usesResource'],
      row => isA(row.type, 'Resource'), [...identity, 'modelText', 'environmentResource']);
    const resources = new Set(selections.keys());
    for (const row of readable) {
      if (row.type === 'CalibrationRecord' && nonemptySubset(ids(row.data.calibrationOf), resources)) add(row, allocationFields);
    }
    const outsideReservations = readable.filter(row => row.type === 'ResourceAllocation' && !selections.has(row.id)
      && resources.has(String(row.data.allocatedResource))
      && validCalendarDate(row.data.effectiveFrom) && validCalendarDate(row.data.effectiveTo)
      && String(row.data.effectiveFrom) < String(row.data.effectiveTo));
    const scheduleRecords = outsideReservations.length ? all.map(row => ({ ...row, version: row.version ?? 1 })) : [];
    for (const resourceId of new Set(outsideReservations.map(row => String(row.data.allocatedResource)))) {
      const target = read.get(resourceId);
      if (!target || !isA(target.type, 'Resource')) continue;
      const reservations = outsideReservations.filter(row => row.data.allocatedResource === resourceId);
      const start = reservations.map(row => String(row.data.effectiveFrom)).sort()[0];
      const exclusive = reservations.map(row => String(row.data.effectiveTo)).sort().at(-1)!;
      const end = new Date(Date.parse(exclusive) - 86_400_000).toISOString().slice(0, 10);
      // 原预约只用于计算本设备的匿名占用时段，任何项目名、预约编号和用量都不随结果下发。
      const { bookings } = resourceWindow({ user: { role: 'manager', personId: actor.id }, records: scheduleRecords,
        canRead: (_user, row) => read.has(row.id), canWrite: () => false, resourceId, start, end });
      const windows: OccupiedWindow[] = [];
      for (const booking of bookings.filter(row => !selections.has(row.id)).sort((a, b) => a.start.localeCompare(b.start))) {
        const previous = windows.at(-1);
        if (!previous || booking.start > nextCalendarDate(previous.to)) windows.push({ from: booking.start, to: booking.end });
        else if (booking.end > previous.to) previous.to = booking.end;
      }
      if (windows.length) occupied.set(resourceId, windows);
    }
  }
  const selected = readable.filter(row => selections.has(row.id));
  if (profile === 'project') addLinks(selected.filter(row => matches(row, ['Task', 'Milestone'])), ['belongsToOrg'],
    row => ['OrganizationalUnit', 'Team'].includes(row.type) && containsOrganization(centerId, row.id, all), ['nameZh']);
  if (profile === 'project' || profile === 'quality' || profile === 'algorithm') {
    addLinks(selected.filter(row => matches(row, ['Project', 'Task', 'Milestone', 'TestPlan', 'TestRequest', 'TestExecution', 'Defect', 'WorkAllocation'])),
      ['ownedBy', 'workAssignee'], row => row.type === 'Person', ['nameZh']);
  }
  addLinks(selected, ['supportedBy', 'sourcedFrom'], row => matches(row, evidenceTypes)
    && (profile !== 'ip' || ids(row.data.aboutEntity).every(id => byId.get(id)?.type !== 'ApplicationCase' || selections.has(id))),
  readingFields, true);
  for (const row of readable) {
    if (profile === 'knowledge') continue;
    const available = row.knowledgeLibrary ? row.knowledgeLibrary.status === 'published'
      : personalKnowledge(row) && (!status(row) || published.test(status(row)));
    if (available) add(row, readingFields, true);
  }
  addLinks(readable.filter(row => selections.has(row.id)), ['currentStatus', 'classifiedAs', 'inPeriod'],
    row => matches(row, ['ControlledConcept', 'TimePeriod']), [...identity, 'periodStart', 'periodEnd']);
  // 最后补充产品相关人员和客户名称，避免按身份扩展其名下的其他材料。
  if (profile === 'product') {
    addLinks(productResponsibilities, ['ownedBy', 'assignmentAgent'], row => row.type === 'Person', ['nameZh']);
    addLinks(selected.filter(row => selections.get(row.id)?.fields.includes('hasCustomer')),
      ['requestedBy', 'hasCustomer'], row => isA(row.type, 'Agent'), ['nameZh']);
  }
  const ended = new Map<string, number>();
  for (const row of readable) {
    if (row.type !== 'StateRecord' || row.data.stateDimension !== '业务办理' || row.data.effectiveTo) continue;
    const allocation = read.get(ids(row.data.stateOf)[0]);
    if (allocation?.type !== 'WorkAllocation' || !selections.has(allocation.id)
      || row.data.stateValue !== allocation.data.currentStatus || status(allocation) !== '已结束') continue;
    const at = Date.parse(String(row.data.recordedAt ?? ''));
    if (Number.isFinite(at)) ended.set(allocation.id, at);
  }
  return readable.flatMap(({ id, type, data: source, version, createdAt, updatedAt, frozen, allocationEndedAt, knowledgeLibrary }) => {
    const selection = selections.get(id);
    if (!selection) return [];
    const data: Record<string, unknown> = {};
    for (const key of selection.fields) {
      if (!Object.hasOwn(source, key)) continue;
      if (catalog.relations[key]) {
        const values = ids(source[key]).filter(value => selections.has(value));
        if (values.length) data[key] = Array.isArray(source[key]) ? values : values[0];
      } else data[key] = source[key];
    }
    if (['LeaveRequest', 'WorkLog'].includes(type)) {
      data.nameZh = type === 'LeaveRequest' ? '请假占用' : '已填报工时';
      delete data.businessCode;
    }
    const work = ids(source.workFor);
    if (type === 'WorkAllocation' && (!work.length || work.some(key => !selections.has(key)))) {
      data.nameZh = '已排工作';
      delete data.businessCode;
    }
    if (type === 'SupportActivity') {
      data.nameZh = '支撑工作';
      delete data.businessCode;
    }
    if (type === 'AttendanceSummary') {
      if (typeof data.recordBasis === 'string' && data.recordBasis.trim() === '应出勤工时') data.recordBasis = '应出勤工时';
      else delete data.recordBasis;
    }
    return [{ id, type, data, version, createdAt, updatedAt, frozen, allocationEndedAt: ended.get(id) ?? allocationEndedAt,
      ...(selection.original && knowledgeLibrary ? { knowledgeLibrary: { status: knowledgeLibrary.status, organizationId: knowledgeLibrary.organizationId,
        seriesId: knowledgeLibrary.seriesId, revision: knowledgeLibrary.revision } } : {}),
      ...(occupied.has(id) ? { wenceOccupiedWindows: occupied.get(id) } : {}),
      ...(sharedStaffing.has(id) ? { wenceSharedStaffing: sharedStaffing.get(id) } : {}),
      ...(profile === 'project' && isA(type, 'Project') && { wenceProjectDuty: managedProjects.has(id) ? '本人负责' : '本部协作' }),
      wenceEvidence: selection.original ? 'record' : 'limited' }];
  });
}
