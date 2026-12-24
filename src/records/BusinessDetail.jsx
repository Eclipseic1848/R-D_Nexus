import { useEffect } from 'react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { ArrowRight, ArrowUpRight, FileText, LockKeyhole, Pencil, Plus, Sparkles } from 'lucide-react';
import { dateText, formatIndicatorValue, formatMappingStatus, formatTestOutcome, isA, previousCalendarDate, showsWorkflowStatus, titleOf, workflowStatus } from '../api/api';
import { testRequestProgress } from '../../shared/quality/test-request.ts';
import { formatQuoteDuration, formatTrackingInterval } from '../sales/quote-duration.ts';
import { Badge } from '../components/Badge';
import './business-detail.css';

const values = value => value == null || value === '' ? [] : Array.isArray(value) ? value : [value];
const pointsTo = (record, key, id) => values(record?.data?.[key]).includes(id);
const available = record => record && !record.archived && !record.deleted && !record.deletedAt;
const unique = records => [...new Map(records.filter(Boolean).map(record => [record.id, record])).values()];
const editable = (record, user) => available(record) && record.canEdit === true && !record.frozen && user?.role !== 'viewer';
const effortUnits = new Map([['hour', '小时'], ['person-hour', '人时'], ['person-day', '人日']]);
const effortNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 12 });
const effortText = ({ effortValue, effortUnit }) => effortValue == null ? ''
  : [effortNumber.format(effortValue), effortUnits.get(effortUnit) || effortUnit].filter(Boolean).join(' ');
const worklogColumns = { reportedDate: '工作日期', workAssignee: '填报人', effortValue: '实际投入', status: '状态' };
const testOutcomes = { Pass: formatTestOutcome('Pass'), Fail: formatTestOutcome('Fail'), Blocked: formatTestOutcome('Blocked'), pending: '待执行' };
const acceptanceAnchor = id => `acceptance-${id}`;
const caseDesign = description => {
  const parts = /^验收条件原文\n([\s\S]+?)\n\n操作步骤\n([\s\S]+?)\n\n预期结果\n([\s\S]+)$/u.exec(description || '');
  return parts && { quote: parts[1], steps: parts[2], expected: parts[3] };
};
const acceptanceColumns = (cases, otherColumns) => [
  'testCaseKey', ...(cases.some(item => caseDesign(item.data.description)) ? ['coveredCriterion'] : []), ...otherColumns, 'status',
];
function indicatorNotes(record, byId) {
  const observation = record.type === 'MetricObservation';
  const snapshot = record.type === 'DocumentVersion' && record.frozen
    && byId.get(record.data.documentVersionOf)?.data.nameZh === '指标计算输入快照';
  if (!observation && !snapshot) return null;
  let details;
  try { details = JSON.parse(record.data.description || ''); } catch { return null; }
  if (typeof details?.method !== 'string' || typeof details.formulaVersion !== 'string') return null;
  const { period, numerator, denominator } = details;
  return [
    ['计算口径', details.method], ['口径版本', details.formulaVersion],
    ['计算公式', details.formula], ['统计口径', details.population],
    ['统计期间', period?.periodStart && Number.isFinite(Date.parse(period.periodEnd))
      ? `${period.periodStart} 至 ${previousCalendarDate(period.periodEnd)}` : ''],
    ['分子与分母', Number.isFinite(numerator) && Number.isFinite(denominator) ? `${numerator} / ${denominator}` : ''],
    ['统计截止', details.cutoff && dateText(details.cutoff)],
    ['统计说明', details.explanation],
  ].filter(([, value]) => typeof value === 'string' && value);
}
const businessFields = {
  requirement: ['ownedBy', 'priorityRank', 'requestedBy', 'currentStatus', 'plannedStart', 'plannedEnd', 'reportedDate', 'parentRequirement'],
  project: ['ownedBy', 'currentStatus', 'plannedStart', 'plannedEnd', 'actualStart', 'actualEnd', 'hasCustomer', 'supportsProduct', 'forOpportunity', 'participatedBy'],
  product: ['ownedBy', 'currentStatus', 'inProductLine', 'supportsCapability', 'usesTechnology', 'licensedBy'],
  version: ['versionOf', 'versionLabel', 'ownedBy', 'currentStatus', 'plannedStart', 'plannedEnd', 'supersedes', 'usesTechnology'],
};

// 关联新建只填模型声明的字段，并保持单值与多值关系的原始形态。
export function businessInitialData(catalog, type, fields) {
  const schema = catalog.schema?.$defs?.[type]?.properties || {};
  return Object.fromEntries(Object.entries(fields).filter(([key, value]) => schema[key] && value != null && (!Array.isArray(value) || value.length)).map(([key, value]) => [key,
    values(schema[key].type).includes('array') ? values(value) : Array.isArray(value) ? value[0] : value,
  ]));
}

export function buildBusinessDetail(record, allRecords, catalog, user) {
  const records = allRecords.filter(available);
  const byId = new Map(records.map(item => [item.id, item]));
  const ofType = type => records.filter(item => isA(catalog, item.type, type));
  const linked = (item, key) => values(item.data[key]).map(id => byId.get(id)).filter(Boolean);
  const kind = isA(catalog, record.type, 'Requirement') ? 'requirement' : isA(catalog, record.type, 'Project') ? 'project' : record.type === 'ProductVersion' ? 'version' : isA(catalog, record.type, 'Product') ? 'product' : 'other';
  const actor = byId.has(user?.personId) ? user.personId : undefined;
  const resource = isA(catalog, record.type, 'Resource') || record.type === 'Seat';
  const applicationFollowUp = record.type === 'Issue' && record.data.recordBasis === 'ApplicationMaterialFollowUp';
  const reservationColumns = ['effectiveFrom', 'effectiveTo', 'quantity', 'status'];
  const sections = [];
  let rectification = [];
  const testProgress = record.type === 'TestRequest' ? testRequestProgress(records, record) : null;
  const add = (id, title, rows, columns, type, data, description) => sections.push({ id, title, rows: unique(rows), columns, createType: type, initialData: type ? businessInitialData(catalog, type, { ownedBy: actor, ...data }) : undefined, description });
  const versionRequirements = versions => {
    const ids = new Set(versions.map(item => item.id));
    const baselines = ofType('Baseline').filter(item => values(item.data.baselineFor).some(id => ids.has(id)));
    const contained = new Set(baselines.flatMap(item => values(item.data.baselineContains)));
    return ofType('RequirementRevision').filter(item => values(item.data.targetsVersion).some(id => ids.has(id)) || contained.has(item.id));
  };
  if (kind === 'requirement') {
    const revisions = ofType('RequirementRevision').filter(item => item.data.revisionOfRequirement === record.id).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || String(b.data.versionLabel || '').localeCompare(String(a.data.versionLabel || ''), 'zh-CN', { numeric: true }));
    const versions = unique([...linked(record, 'targetsVersion'), ...revisions.flatMap(item => linked(item, 'targetsVersion'))]).filter(item => item.type === 'ProductVersion');
    const versionPlans = ofType('ProductPlan').filter(item => pointsTo(item, 'aboutEntity', record.id) && linked(item, 'plansFor').some(target => target.type === 'ProductVersion'));
    const tasks = ofType('Task').filter(item => pointsTo(item, 'addressesRequirement', record.id));
    const projects = unique([...ofType('Project').filter(item => pointsTo(item, 'addressesRequirement', record.id)), ...tasks.map(item => byId.get(item.data.taskInProject))]);
    const revisionIds = new Set(revisions.map(item => item.id));
    const cases = ofType('TestCase').filter(item => values(item.data.coversRequirement).some(id => revisionIds.has(id)) || pointsTo(item, 'tracesRequirement', record.id));
    add('revisions', '需求修订', revisions, ['versionLabel', 'acceptanceCriteria', 'status', 'targetsVersion'], 'RequirementRevision', { revisionOfRequirement: record.id, targetsVersion: versions.map(item => item.id) });
    add('versions', '所属产品版本', versions, ['versionOf', 'versionLabel', 'status', 'plannedEnd']);
    if (versionPlans.length) add('version-plans', '版本范围规划', versionPlans, ['plansFor', 'ownedBy', 'status']);
    add('projects', '承接项目', projects, ['ownedBy', 'status', 'plannedEnd']);
    add('tasks', '实现与交付任务', tasks, ['taskInProject', 'ownedBy', 'status', 'plannedEnd'], 'Task', { addressesRequirement: [record.id], taskInProject: projects.length === 1 ? projects[0].id : undefined, targetsVersion: versions.length === 1 ? [versions[0].id] : undefined });
    add('cases', '验收用例', cases, acceptanceColumns(cases, ['coversRequirement']), 'TestCase', { coversRequirement: revisions.length === 1 ? [revisions[0].id] : undefined, tracesRequirement: [record.id] });
  } else if (kind === 'project') {
    const tasks = ofType('Task').filter(item => item.data.taskInProject === record.id);
    const taskIds = new Set(tasks.map(item => item.id));
    const affected = item => values(item.data.affects).some(id => id === record.id || taskIds.has(id));
    add('tasks', '项目任务', tasks, ['ownedBy', 'addressesRequirement', 'status', 'plannedEnd'], 'Task', { taskInProject: record.id });
    add('milestones', '里程碑', ofType('Milestone').filter(item => pointsTo(item, 'milestoneOf', record.id)), ['ownedBy', 'plannedEnd', 'status'], 'Milestone', { milestoneOf: record.id });
    add('risks', '项目风险', ofType('Risk').filter(affected), ['ownedBy', 'likelihood', 'impactScore', 'status'], 'Risk', { affects: [record.id] });
    add('issues', '问题与整改', ofType('Issue').filter(affected), ['ownedBy', 'resolvedBy', 'status', 'plannedEnd'], 'Issue', { affects: [record.id] });
    add('deliverables', '交付成果', ofType('Deliverable').filter(item => pointsTo(item, 'deliverableOf', record.id)), ['acceptanceCriteria', 'hasArtifact', 'status'], 'Deliverable', { deliverableOf: [record.id] });
    const weeklyReports = ofType('Report').filter(item => item.data.reportKind === '项目周报' && values(item.data.aboutEntity)[0] === record.id)
      .sort((left, right) => String(right.data.plannedStart).localeCompare(String(left.data.plannedStart)));
    if (weeklyReports.length) add('weekly-reports', '项目周报', weeklyReports, ['plannedStart', 'plannedEnd', 'reportedDate']);
  } else if (kind === 'product') {
    const versions = unique([...ofType('ProductVersion').filter(item => item.data.versionOf === record.id), ...linked(record, 'hasVersion')]).filter(item => item.type === 'ProductVersion');
    const revisions = versionRequirements(versions);
    const versionIds = new Set(versions.map(item => item.id));
    const requirements = unique([...revisions.map(item => byId.get(item.data.revisionOfRequirement)), ...ofType('Requirement').filter(item => values(item.data.targetsVersion).some(id => versionIds.has(id)))]);
    const modules = unique(versions.flatMap(item => linked(item, 'usesModule')));
    add('versions', '产品版本', versions, ['versionLabel', 'ownedBy', 'status', 'plannedEnd'], 'ProductVersion', { versionOf: record.id });
    add('requirements', '产品需求', requirements, ['priorityRank', 'ownedBy', 'targetsVersion', 'status']);
    add('modules', '组成模块', modules, ['ownedBy', 'status'], undefined, undefined, '在产品版本中维护组成模块。');
    add('projects', '支撑项目', ofType('Project').filter(item => pointsTo(item, 'supportsProduct', record.id)), ['ownedBy', 'status', 'plannedEnd']);
  } else if (kind === 'version') {
    const revisions = versionRequirements([record]);
    const requirements = unique([...revisions.map(item => byId.get(item.data.revisionOfRequirement)), ...ofType('Requirement').filter(item => pointsTo(item, 'targetsVersion', record.id))]);
    const plans = ofType('TestPlan').filter(item => pointsTo(item, 'targetsVersion', record.id));
    const versionPlans = ofType('ProductPlan').filter(item => pointsTo(item, 'plansFor', record.id));
    add('requirements', '版本需求', requirements, ['priorityRank', 'ownedBy', 'status'], 'Requirement', { targetsVersion: [record.id] });
    if (versionPlans.length) add('version-plans', '版本范围规划', versionPlans, ['ownedBy', 'status']);
    add('revisions', '需求修订范围', revisions, ['revisionOfRequirement', 'versionLabel', 'acceptanceCriteria', 'status']);
    add('plans', '测试计划', plans, ['testScope', 'plannedEnvironment', 'ownedBy', 'status'], 'TestPlan', { targetsVersion: [record.id], planRequirement: revisions.length === 1 ? [revisions[0].id] : undefined });
    add('test-requests', '提测单', ofType('TestRequest').filter(item => pointsTo(item, 'targetsVersion', record.id)), ['requestPlan', 'plannedEnvironment', 'ownedBy', 'status']);
    add('baselines', '配置基线', ofType('Baseline').filter(item => pointsTo(item, 'baselineFor', record.id)), ['versionLabel', 'baselineContains', 'status'], 'Baseline', { baselineFor: [record.id] });
    const releases = ofType('Release').filter(item => pointsTo(item, 'targetsVersion', record.id));
    if (releases.length) add('releases', '发布执行记录', releases, ['actualEnd', 'status', 'supportedBy', 'aboutEntity']);
    add('modules', '组成模块', linked(record, 'usesModule'), ['ownedBy', 'status']);
  } else if (isA(catalog, record.type, 'Task')) {
    const allocations = ofType('WorkAllocation').filter(item => pointsTo(item, 'workFor', record.id));
    if (allocations.length) add('allocations', '工作安排', allocations, ['workAssignee', 'effectiveFrom', 'effectiveTo', 'effortValue', 'status']);
    const reservations = ofType('ResourceAllocation').filter(item => pointsTo(item, 'allocatedTo', record.id));
    if (reservations.length) add('reservations', '资源预约', reservations, ['allocatedResource', ...reservationColumns]);
    if (record.type === 'Task') {
      const logs = ofType('WorkLog').filter(item => pointsTo(item, 'workFor', record.id))
        .sort((a, b) => (b.data.reportedDate || '').localeCompare(a.data.reportedDate || ''));
      add('worklogs', '日报与工时', logs, Object.keys(worklogColumns));
    }
  } else if (record.type === 'RequirementRevision') {
    const cases = ofType('TestCase').filter(item => pointsTo(item, 'coversRequirement', record.id));
    add('cases', '验收用例', cases, acceptanceColumns(cases, []), 'TestCase', { coversRequirement: [record.id], tracesRequirement: values(record.data.revisionOfRequirement) });
  } else if (record.type === 'TestRequest') {
    const scope = linked(record, 'aboutEntity');
    const executions = ofType('TestExecution').filter(item => pointsTo(item, 'executionRequest', record.id));
    const executionIds = new Set(executions.map(item => item.id));
    add('test-request-revisions', '提测需求修订', scope.filter(item => item.type === 'RequirementRevision'), ['versionLabel', 'acceptanceCriteria']);
    const cases = scope.filter(item => item.type === 'TestCase');
    add('test-request-cases', '提测用例', cases, acceptanceColumns(cases, ['coversRequirement', 'requestCaseOutcome']));
    add('test-request-executions', '测试执行', executions, ['executesCase', 'testedIn', 'actualEnd', 'participatedBy']);
    add('test-request-results', '测试结果', ofType('TestResult').filter(item => executionIds.has(item.data.resultOfExecution)), ['resultForCase', 'resultCode', 'supportedBy']);
  } else if (record.type === 'TestPlan') {
    add('test-requests', '提测单', ofType('TestRequest').filter(item => pointsTo(item, 'requestPlan', record.id)), ['targetsVersion', 'plannedEnvironment', 'ownedBy', 'status']);
  } else if (record.type === 'ProcurementOrder') {
    const lines = ofType('ProcurementLine').filter(item => pointsTo(item, 'procurementLineOf', record.id));
    const draft = (byId.get(record.data.currentStatus)?.data.nameZh || '草稿') === '草稿';
    add('procurement-lines', '采购明细', lines, ['purchasesItem', 'quantity', 'unitPrice', 'amount', 'supportedBy'],
      draft ? 'ProcurementLine' : undefined, { procurementLineOf: record.id, amountFor: record.id });
  } else if (record.type === 'ApplicationCase') {
    const followUps = ofType('Issue').filter(item => item.data.recordBasis === 'ApplicationMaterialFollowUp' && pointsTo(item, 'affects', record.id));
    if (followUps.length) add('application-follow-ups', '申报待办', followUps, ['ownedBy', 'plannedEnd', 'status']);
  } else if (record.type === 'Opportunity') {
    const quotes = ofType('Quote').filter(item => pointsTo(item, 'forOpportunity', record.id));
    add('opportunity-quotes', '关联报价', quotes, ['hasCustomer', 'effectiveTo', 'status']);
  } else if (record.type === 'Quote') {
    const lines = ofType('QuoteLine').filter(item => pointsTo(item, 'quoteLineOf', record.id));
    add('quote-lines', '报价明细', lines, ['quantity', 'unitPrice', 'taxBasis', 'amount', 'description', 'supportedBy']);
  } else if (record.type === 'InspectionFinding') {
    const tasks = linked(record, 'resolvedBy').filter(item => isA(catalog, item.type, 'Task'));
    const evidence = linked(record, 'supportedBy');
    const closing = evidence.filter(item => pointsTo(item, 'aboutEntity', record.id) && titleOf(item).startsWith('复核问题关闭 · '));
    rectification = [
      ['原巡检', linked(record, 'foundDuring')],
      ['原巡检证据', evidence.filter(item => !closing.includes(item))],
      ['整改任务', tasks],
      ['整改与复验证据', unique(tasks.flatMap(task => linked(task, 'produces')))],
      ['关闭复核证据', closing],
    ].filter(([, items]) => items.length);
  }
  if (resource) {
    const reservations = ofType('ResourceAllocation').filter(item => pointsTo(item, 'allocatedResource', record.id));
    if (reservations.length) add('reservations', '资源预约', reservations, ['allocatedTo', ...reservationColumns]);
    const calibrations = ofType('CalibrationRecord').filter(item => pointsTo(item, 'calibrationOf', record.id));
    if (calibrations.length) add('calibrations', '校准记录', calibrations, ['effectiveFrom', 'effectiveTo', 'status', 'supportedBy']);
  }
  if (kind === 'project' || kind === 'requirement') {
    const reviews = ofType('Report').filter(item => item.data.reportKind === '投入成本核对' && values(item.data.aboutEntity)[0] === record.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (reviews.length) add('cost-checks', '投入成本核对', reviews, ['reportedDate', 'ownedBy', 'status']);
  }
  const governanceBasis = linked(record, 'supportedBy').filter(item => item.type === 'DocumentVersion' && item.data.nameZh === '治理核对依据 · 1.0');
  if (governanceBasis.length) add('governance-basis', '治理核对依据', governanceBasis, ['reportedDate']);
  const preferredFields = [...(record.type === 'WorkAllocation' ? ['workAssignee', 'workFor', 'effectiveFrom', 'effectiveTo', 'effortValue', 'currentStatus', 'supportedBy']
    : record.type === 'TestRequest' ? ['targetsVersion', 'requestPlan', 'plannedEnvironment', 'ownedBy', 'currentStatus', 'reportedDate']
    : record.type === 'TestExecution' ? ['executionRequest', 'executionPlan', 'targetsVersion', 'executesCase', 'testedIn', 'participatedBy', 'actualEnd']
    : record.type === 'ResourceAllocation' ? ['allocatedResource', 'allocatedTo', 'effectiveFrom', 'effectiveTo', 'quantity', 'currentStatus', 'supportedBy']
    : record.type === 'CalibrationRecord' ? ['calibrationOf', 'effectiveFrom', 'effectiveTo', 'currentStatus', 'supportedBy']
    : record.type === 'ProcurementOrder' ? ['ownedBy', 'currentStatus', 'aboutEntity', 'suppliedBy', 'supportedBy']
    : record.type === 'ProcurementLine' ? ['procurementLineOf', 'purchasesItem', 'quantity', 'unitPrice', 'amount', 'supportedBy']
    : record.type === 'ApplicationCase' ? ['applicationSubject', 'applicationKind', 'applicationOffice', 'applicationProject', 'governedBy', 'ownedBy', 'internalDueOn', 'currentStatus']
    : record.type === 'ExternalWorkOrder' ? ['externalTicketCode', 'hasCustomer', 'ticketProject', 'ticketTask', 'ownedBy', 'currentStatus', 'plannedEnd', 'actualEnd', 'supportedBy']
    : record.type === 'Opportunity' ? ['hasCustomer', 'ownedBy', 'currentStatus', 'reportedDate', 'plannedEnd', 'convertedToRequirement', 'aboutEntity', 'supportedBy']
    : record.type === 'Quote' ? ['forOpportunity', 'hasCustomer', 'ownedBy', 'currentStatus', 'effectiveFrom', 'effectiveTo', 'supportedBy']
    : record.type === 'QuoteLine' ? ['quoteLineOf', 'quotedItem', 'quantity', 'unitCode', 'unitPrice', 'amount', 'taxBasis', 'serviceTerm', 'supportedBy']
    : record.type === 'MetricObservation' ? ['metricDefinition', 'observes', 'inPeriod', record.data.textValue ? 'textValue' : 'numericValue', 'currentStatus', 'supportedBy', 'aboutEntity']
    : record.type === 'EntityReference' ? ['sourceNamespace', 'sourceKey', 'mapsToEntity', 'mappingStatus', 'ownedBy', 'supportedBy']
    : applicationFollowUp ? ['ownedBy', 'currentStatus', 'plannedEnd', 'affects', 'governedBy', 'aboutEntity', 'supportedBy']
    : businessFields[kind] || ['ownedBy', 'currentStatus', 'plannedStart', 'plannedEnd', 'reportedDate', 'actualStart', 'actualEnd', 'versionLabel', 'revisionId']),
    ...(linked(record, 'sourcedFrom').length ? ['sourcedFrom'] : [])];
  const excluded = new Set(['entityId', 'nameZh', 'nameEn', 'description', 'acceptanceCriteria', 'isSynthetic']);
  if (!showsWorkflowStatus(record.type)) excluded.add('currentStatus');
  if (applicationFollowUp) excluded.add('recordBasis');
  if (record.type === 'Task') {
    excluded.add('effortValue');
    excluded.add('effortUnit');
  }
  if (record.type === 'WorkAllocation') excluded.add('effortUnit');
  if (record.type === 'ResourceAllocation') excluded.add('unitCode');
  if (record.type === 'MetricObservation' && Number.isFinite(record.data.numericValue)) excluded.add('unitCode');
  if (record.type === 'TimePeriod') excluded.add('timeZone');
  const fields = [...new Set([...preferredFields, ...(kind === 'other' ? Object.keys(record.data).filter(key => !catalog.relations[key]) : [])])].filter(key => !excluded.has(key) && catalog.schema?.$defs?.[record.type]?.properties[key] && (preferredFields.includes(key) || record.data[key] != null));
  const direct = [];
  const outgoing = Object.entries(record.data).filter(([key]) => catalog.relations[key] && !['currentStatus', 'ownedBy', 'sourcedFrom'].includes(key));
  for (const [key, ids] of outgoing) for (const id of values(ids)) {
    const target = byId.get(id);
    if (target && target.id !== record.id) direct.push({ key: `out:${key}:${id}`, relation: catalog.relations[key].name, direction: '关联至', record: target });
  }
  if (kind === 'other') for (const source of records) {
    if (source.id === record.id || ['StateRecord', 'AuditRecord', 'ActionExecution'].includes(source.type)) continue;
    for (const key of Object.keys(source.data)) if (catalog.relations[key] && !['currentStatus', 'ownedBy'].includes(key) && pointsTo(source, key, record.id)) direct.push({ key: `in:${key}:${source.id}`, relation: catalog.relations[key].name, direction: '被关联', record: source });
  }
  return { kind, fields, sections, direct, byId, rectification, resource, testProgress, canEdit: editable(record, user) };
}

export function actionInitialInput(action, record, records) {
  const result = {};
  const active = records.filter(available);
  const targets = values(record.data.targetsVersion);
  if (action.fields?.some(field => field.key === 'versionId')) {
    if (record.type === 'ProductVersion') result.versionId = record.id;
    else if (targets.length === 1 && active.some(item => item.id === targets[0])) result.versionId = targets[0];
  }
  if (record.type === 'TestCase') {
    const plans = active.filter(item => item.type === 'TestPlan' && pointsTo(item, 'planCase', record.id));
    if (plans.length === 1) {
      result.planId = plans[0].id;
      if (values(plans[0].data.targetsVersion).length === 1) result.versionId = values(plans[0].data.targetsVersion)[0];
      if (values(plans[0].data.plannedEnvironment).length === 1) result.environmentId = values(plans[0].data.plannedEnvironment)[0];
    }
  }
  if (action.id === 'test.request.submit') {
    const plans = active.filter(item => item.type === 'TestPlan' && pointsTo(item, 'targetsVersion', record.id));
    if (plans.length === 1) {
      result.planId = plans[0].id;
      const environments = values(plans[0].data.plannedEnvironment);
      if (environments.length === 1) result.environmentId = environments[0];
    }
  }
  return Object.fromEntries(Object.entries(result).filter(([key, id]) => action.fields?.some(field => field.key === key) && active.some(item => item.id === id)));
}

const columnLabels = { status: '状态', versionLabel: '版本', acceptanceCriteria: '验收条件', coveredCriterion: '验收条件原文', priorityRank: '优先级', ownedBy: '负责人', plannedEnd: '计划完成', taskInProject: '承接项目', revisionOfRequirement: '所属需求', targetsVersion: '适用版本', plansFor: '拟纳入版本', coversRequirement: '覆盖修订', testCaseKey: '用例编号', versionOf: '所属产品', baselineContains: '冻结范围', hasArtifact: '成果', resolvedBy: '整改任务', sourcedFrom: '业务来源' };
const allocationLabels = { workAssignee: '安排人员', workFor: '任务', effectiveFrom: '开始日期', effectiveTo: '结束日期', effortValue: '计划投入', supportedBy: '安排依据' };
const schedulingLabels = {
  ResourceAllocation: { allocatedResource: '预约资源', allocatedTo: '使用人员或工作', effectiveFrom: '开始日期', effectiveTo: '结束日期', quantity: '预约数量', supportedBy: '预约依据' },
  CalibrationRecord: { effectiveFrom: '有效期开始', effectiveTo: '有效截止日', supportedBy: '校准依据' },
};
const procurementLabels = {
  ProcurementOrder: { aboutEntity: '关联业务', suppliedBy: '供应商', supportedBy: '申请依据' },
  ProcurementLine: { procurementLineOf: '所属采购申请', purchasesItem: '采购标的', quantity: '采购数量', unitPrice: '预算单价', amount: '预算金额', supportedBy: '明细依据' },
};
const applicationLabels = { applicationSubject: '申报成果', applicationKind: '申报类别', applicationOffice: '受理机构', applicationProject: '关联项目', governedBy: '适用申报要求', internalDueOn: '内部办理期限' };
const applicationFollowUpLabels = { plannedEnd: '内部期限', affects: '所属申报', governedBy: '关联申报要求', aboutEntity: '关联审查轮次', supportedBy: '办理依据' };
const quoteLabels = {
  Opportunity: { convertedToRequirement: '客户需求', aboutEntity: '关联项目与报价标的', supportedBy: '方案与业务资料' },
  Quote: { forOpportunity: '关联商机', hasCustomer: '报价客户', effectiveFrom: '报价生效日期', effectiveTo: '报价有效截止日', supportedBy: '报价依据' },
  QuoteLine: { quoteLineOf: '所属报价', quotedItem: '报价标的', quantity: '报价数量', unitPrice: '报价单价', taxBasis: '税口径', amount: '报价小计', serviceTerm: '服务期限', supportedBy: '费用依据', description: '金额依据说明' },
};
const indicatorLabels = {
  MetricObservation: { metricDefinition: '指标定义', observes: '统计对象', inPeriod: '统计期间', numericValue: '观测结果', textValue: '观测结果',
    supportedBy: '统计快照', aboutEntity: '原始业务记录' },
  TimePeriod: { periodStart: '统计起始日', periodEnd: '统计截止日' },
};
const mappingLabels = { sourceNamespace: '来源命名空间', sourceKey: '外部编号', mapsToEntity: '映射对象', mappingStatus: '映射状态' };

function AcceptanceFocus({ id }) {
  useEffect(() => {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [id]);
  return null;
}

export function BusinessDetail({ record, records, catalog, status, open, create, edit, runAction, canMeasureValue, actions = [], busy, user, focusId, children }) {
  if (!record || record.deleted || record.deletedAt) return <div className="bd-empty">此记录已移除或不再可见。</div>;
  if (record.archived) actions = [];
  const model = buildBusinessDetail(record, records, catalog, user);
  const stateOf = item => typeof status === 'function' ? status(item) : workflowStatus(item, model.byId.get(item.data.currentStatus));
  const applicationFollowUp = record.type === 'Issue' && record.data.recordBasis === 'ApplicationMaterialFollowUp';
  const fieldName = (key, type = record.type) => (type === 'WorkAllocation' ? allocationLabels[key] : schedulingLabels[type]?.[key] || procurementLabels[type]?.[key] || quoteLabels[type]?.[key] || indicatorLabels[type]?.[key]
    || (key === 'requestCaseOutcome' && '本轮结论')
    || (key === 'resultCode' && ['TestResult', 'TestExecution'].includes(type) && '执行结论')
    || (type === 'PriceRecord' && key === 'effectiveTo' && '有效截止日')
    || (type === 'ExternalWorkOrder' && { plannedEnd: '计划关单日', actualEnd: '实际关单日' }[key])
    || (type === 'EntityReference' && mappingLabels[key])
    || (type === 'TestRequest' && { ownedBy: '测试负责人', requestPlan: '测试计划', plannedEnvironment: '提测环境' }[key])
    || (type === 'TestExecution' && key === 'executionRequest' && '提测单')
    || (type === 'ApplicationCase' ? applicationLabels[key] : applicationFollowUp && applicationFollowUpLabels[key]))
    || columnLabels[key] || catalog.attributes[key]?.name || catalog.relations[key]?.name || key;
  const objectLink = item => <button type="button" className="bd-object-link" title={'编号 ' + item.id} onClick={() => open(item.id)}>{titleOf(item)}<ArrowUpRight size={12} aria-hidden="true" /></button>;
  const value = (key, item) => {
    if (key === 'requestCaseOutcome') {
      const outcome = model.testProgress?.results.get(item.id);
      return outcome ? <button type="button" className="bd-object-link" onClick={() => open(outcome.id)}>{testOutcomes[outcome.code]}<ArrowUpRight size={12} aria-hidden="true" /></button> : testOutcomes.pending;
    }
    if (key === 'status' || key === 'currentStatus') return showsWorkflowStatus(item.type) ? <Badge>{stateOf(item)}</Badge> : null;
    const raw = item.data[key];
    if (raw == null || raw === '' || Array.isArray(raw) && !raw.length) return <span className="bd-unset">未填写</span>;
    if (key === 'resultCode' && ['TestResult', 'TestExecution'].includes(item.type)) return <span>{formatTestOutcome(raw)}</span>;
    if (key === 'effectiveTo' && (['WorkAllocation', 'Quote', 'PriceRecord'].includes(item.type) || schedulingLabels[item.type])) return <span>{previousCalendarDate(raw)}</span>;
    if (key === 'periodEnd' && item.type === 'TimePeriod') return <span>{previousCalendarDate(raw)}</span>;
    if (key === 'numericValue' && item.type === 'MetricObservation') return <span>{formatIndicatorValue(raw, item.data.unitCode)}</span>;
    if (key === 'trackingInterval' && item.type === 'Risk') return <span>{formatTrackingInterval(raw)}</span>;
    if (key === 'mappingStatus' && item.type === 'EntityReference') return <span>{formatMappingStatus(raw)}</span>;
    if (key === 'effortValue' && item.type === 'WorkAllocation') return <span>{effortText(item.data)}</span>;
    if (key === 'quantity' && ['ResourceAllocation', 'ProcurementLine', 'QuoteLine'].includes(item.type)) return <span>{[effortNumber.format(raw), item.data.unitCode].filter(Boolean).join(' ')}</span>;
    if (key === 'serviceTerm' && item.type === 'QuoteLine') return <span>{formatQuoteDuration(raw)}</span>;
    if (key === 'amount' && item.type === 'QuoteLine') {
      const { quantity, unitCode, unitPrice, currency } = item.data;
      return <span>
        {[effortNumber.format(raw), currency].filter(Boolean).join(' ')}
        {Number.isFinite(quantity) && Number.isFinite(unitPrice) && <small className="bd-direct-type">
          {[effortNumber.format(quantity), unitCode, '×', effortNumber.format(unitPrice), currency].filter(Boolean).join(' ')}
        </small>}
      </span>;
    }
    if ((key === 'unitPrice' || key === 'amount') && ['ProcurementLine', 'QuoteLine'].includes(item.type)) return <span>{[effortNumber.format(raw), item.data.currency].filter(Boolean).join(' ')}</span>;
    if (catalog.relations[key]) {
      const linked = values(raw).map(id => model.byId.get(id)).filter(Boolean);
      return linked.length ? <div className="bd-reference-values">{linked.map(target => <span key={target.id}>{objectLink(target)}</span>)}</div> : <span className="bd-unset">暂无可见记录</span>;
    }
    if (catalog.attributes[key]?.type === 'dateTime') return <span>{dateText(raw)}</span>;
    return <span className={['acceptanceCriteria', 'testScope', 'description'].includes(key) ? 'bd-long-value' : undefined}>{typeof raw === 'boolean' ? raw ? '是' : '否' : Array.isArray(raw) ? raw.join('、') : String(raw)}</span>;
  };
  const visibleActions = actions.filter(action => !action.roles || action.roles.includes(user?.role));
  const title = { requirement: '需求信息', project: '项目信息', product: '产品信息', version: '版本信息', other: '业务信息' }[model.kind];
  const observationNotes = indicatorNotes(record, model.byId);
  const design = record.type === 'TestCase' && caseDesign(record.data.description);
  const caseRevisions = design ? values(record.data.coversRequirement).map(id => model.byId.get(id))
    .filter(item => item?.type === 'RequirementRevision' && item.data.acceptanceCriteria?.includes(design.quote)) : [];
  const caseRequirements = design ? values(record.data.tracesRequirement).map(id => model.byId.get(id))
    .filter(item => isA(catalog, item?.type, 'Requirement')) : [];
  const coverageLinks = [
    ...caseRevisions.map(item => ({ item, label: '查看修订中的验收条件' })),
    ...caseRequirements.map(item => ({ item, label: '查看需求中的覆盖记录' })),
  ];
  const shown = new Set([...model.sections.flatMap(section => section.rows), ...model.rectification.flatMap(([, items]) => items)].map(item => item.id));
  const showAllRelations = model.kind === 'other' && !model.resource && !applicationFollowUp && !observationNotes && !isA(catalog, record.type, 'Task')
    && !['RequirementRevision', 'InspectionFinding', 'WorkAllocation', 'ResourceAllocation', 'CalibrationRecord', 'ProcurementOrder', 'ProcurementLine', 'ApplicationCase', 'Opportunity', 'Quote', 'QuoteLine'].includes(record.type);
  const extraRelations = showAllRelations ? model.direct : model.direct.filter(item => !shown.has(item.record.id) && !model.fields.some(key => pointsTo(record, key, item.record.id)));
  return <div className="business-detail" data-business-detail={model.kind}>
    {focusId && <AcceptanceFocus id={focusId} />}
    <div className={`bd-top ${visibleActions.length ? 'bd-top-with-actions' : ''}`}>
      <section className="bd-section bd-overview" aria-label={title}>
        <div className="bd-section-heading"><h2>{title}</h2>{model.canEdit && <button type="button" className="bd-subtle-button" onClick={() => edit(record)} aria-label="编辑当前业务信息"><Pencil size={14} />编辑信息</button>}{record.frozen && <span className="bd-readonly"><LockKeyhole size={13} />内容已冻结</span>}</div>
        <dl className="bd-fields">
          {design ? <>
            {[['验收条件原文', design.quote], ['操作步骤', design.steps], ['预期结果', design.expected]].map(([label, text]) =>
              <div className="bd-field bd-field-full" key={label}><dt>{label}</dt><dd className="bd-description">{text}</dd></div>)}
            {coverageLinks.length > 0 && <div className="bd-field bd-field-full"><dt>覆盖关系</dt><dd className="bd-reference-values">
              {coverageLinks.map(({ item, label }) => <div key={item.id} className="bd-coverage-link">
                <button type="button" className="bd-object-link" onClick={() => open(item.id, acceptanceAnchor(record.id))}>{label}<ArrowUpRight size={12} aria-hidden="true" /></button>
                <span className="bd-direct-type">{titleOf(item)}</span>
              </div>)}
            </dd></div>}
          </> : observationNotes ? observationNotes.map(([label, text]) =>
            <div className="bd-field" key={label}><dt>{label}</dt><dd className="bd-description">{text}</dd></div>)
            : <div className="bd-field bd-field-full"><dt>{model.kind === 'requirement' ? '需求描述' : record.type === 'ProcurementOrder' ? '采购用途' : record.type === 'Quote' ? '报价说明' : quoteLabels[record.type]?.description || '业务描述'}</dt><dd className="bd-description">{record.data.description || <span className="bd-unset">尚未填写业务描述</span>}</dd></div>}
          {model.fields.map(key => <div className="bd-field" key={key}><dt>{fieldName(key)}</dt><dd>{value(key, record)}</dd></div>)}
          {record.data.acceptanceCriteria && <div className="bd-field bd-field-full"><dt>验收条件</dt><dd className="bd-description">{record.data.acceptanceCriteria}</dd></div>}
        </dl>
      </section>
      {visibleActions.length > 0 && <aside className="bd-section bd-actions" aria-label="办理事项"><div className="bd-section-heading"><h2>办理事项</h2></div>
        <div className="bd-action-list">{visibleActions.map(action => {
          const valueAction = canMeasureValue && ['value.calculate', 'value.confirm'].includes(action.id);
          return <div className="bd-action" key={action.id}>
          <button {...assistantPurposeProps(valueAction ? 'value.measure' : undefined)} type="button" className="bd-action-button" data-action={action.id} disabled={busy || action.enabled === false} onClick={() => runAction(action, actionInitialInput(action, record, records))}>{valueAction ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Sparkles size={14} aria-hidden="true" />{action.label}</span> : action.label}<ArrowRight size={14} aria-hidden="true" /></button>
          {action.blockers?.length ? action.blockers.map(blocker => <div key={blocker.label}>
            <p>{blocker.label}</p>
            {blocker.recordIds.length > 0 && <div className="bd-reference-values">
              {blocker.recordIds.map(id => model.byId.get(id)).filter(Boolean).map(item => <span key={item.id}>{objectLink(item)}</span>)}
            </div>}
          </div>) : action.enabled === false ? <p>{action.reason}</p> : action.description && action.description !== action.label && <p>{action.description}</p>}
        </div>;
        })}</div>
      </aside>}
    </div>
    {children}
    {model.rectification.length > 0 && <section className="bd-section" aria-label="整改与复验">
      <div className="bd-section-heading"><h2>整改与复验</h2></div>
      <dl className="bd-fields">{model.rectification.map(([label, items]) => <div className="bd-field" key={label}>
        <dt>{label}</dt><dd className="bd-reference-values">{items.map(item => <span key={item.id}>{objectLink(item)}{label === '整改任务' && <span className="bd-direct-type">{stateOf(item)}</span>}</span>)}</dd>
      </div>)}</dl>
    </section>}
    {model.sections.map(section => {
      const allowCreate = model.canEdit && section.createType && catalog.classes[section.createType];
      const isWorklogs = section.id === 'worklogs';
      const hasEdit = !isWorklogs && section.rows.some(item => editable(item, user));
      const columnName = key => isWorklogs ? worklogColumns[key] : fieldName(key, section.rows[0].type);
      const confirmedHours = isWorklogs ? section.rows.reduce((total, item) => {
        const { effortValue, effortUnit } = item.data;
        return stateOf(item) === '已确认' && ['hour', 'person-hour'].includes(effortUnit) && Number.isFinite(effortValue)
          ? total + effortValue : total;
      }, 0) : 0;
      return <section className="bd-section" key={section.id} data-business-section={section.id} aria-label={section.title}>
        <div className="bd-section-heading"><div><h2>{section.title}<span className="bd-list-count">{section.rows.length}</span></h2>{section.description && <p>{section.description}</p>}</div>{allowCreate && <button type="button" className="bd-subtle-button" data-create-related={section.createType} onClick={() => create(section.createType, section.initialData)}><Plus size={15} />新增{catalog.classes[section.createType].name}</button>}</div>
        {section.id === 'test-request-cases' && section.rows.length > 0 && <dl className="bd-fields" aria-label="用例执行进度">
          {Object.entries(testOutcomes).map(([key, label]) => <div key={key} className="bd-field"><dt>{label}</dt><dd>{model.testProgress.counts[key]}</dd></div>)}
        </dl>}
        {isWorklogs && <dl className="bd-fields bd-worklog-summary">
          <div className="bd-field"><dt>预计开始</dt><dd>{record.data.plannedStart || '未安排'}</dd></div>
          <div className="bd-field"><dt>预计投入</dt><dd>{effortText(record.data) || '未估算'}</dd></div>
          <div className="bd-field"><dt>已确认实际工时</dt><dd>{effortText({ effortValue: confirmedHours, effortUnit: 'person-hour' })}</dd></div>
        </dl>}
        {section.rows.length ? <div className="bd-table-wrap responsive-rows"><table className="bd-table" aria-label={section.title}><thead><tr><th scope="col">{isWorklogs ? '日报' : '名称'}</th>{section.columns.map(key => <th scope="col" key={key}>{columnName(key)}</th>)}{hasEdit && <th scope="col" className="bd-row-operation">操作</th>}</tr></thead><tbody>{section.rows.map(item => {
          const quote = section.id === 'cases' ? caseDesign(item.data.description)?.quote : undefined;
          const rowId = quote ? acceptanceAnchor(item.id) : undefined;
          const focused = rowId && rowId === focusId;
          return <tr key={item.id} id={rowId} tabIndex={focused ? -1 : undefined} className={focused ? 'bd-current-coverage' : undefined}>
            <td className="bd-name-cell">{objectLink(item)}{item.frozen && <span className="bd-record-id"><LockKeyhole size={10} aria-hidden="true" />已冻结</span>}</td>
            {section.columns.map(key => <td key={key} data-label={columnName(key)}>{key === 'coveredCriterion' ? <span className="bd-long-value">{quote || '—'}</span>
              : isWorklogs && key === 'effortValue' ? effortText(item.data) || value(key, item) : value(key, item)}</td>)}
            {hasEdit && <td className="bd-row-operation">{editable(item, user) && <button type="button" className="bd-edit-row" onClick={() => edit(item)} aria-label={`编辑${titleOf(item)}`}><Pencil size={13} />编辑</button>}</td>}
          </tr>;
        })}</tbody></table></div> : <div className="bd-empty"><FileText size={19} aria-hidden="true" /><span>{isWorklogs ? '尚无日报' : `尚无${section.title}记录`}</span></div>}
      </section>;
    })}
    {(extraRelations.length > 0 || model.kind === 'other') && <section className="bd-section" aria-label="直接关联记录"><div className="bd-section-heading"><h2>{model.kind === 'other' ? '直接关联记录' : '其他业务关联'}</h2></div>{extraRelations.length ? <div className="bd-direct-list">{extraRelations.map(item => <div key={item.key}><span className="bd-relation-name">{item.direction === '被关联' && <small>被关联 · </small>}{item.relation}</span><div>{objectLink(item.record)}<span className="bd-direct-type">{catalog.classes[item.record.type]?.name}</span></div>{editable(item.record, user) && <button type="button" className="bd-edit-row" onClick={() => edit(item.record)} aria-label={`编辑${titleOf(item.record)}`}><Pencil size={13} />编辑</button>}</div>)}</div> : <div className="bd-empty"><FileText size={19} aria-hidden="true" /><span>尚无直接关联记录。</span></div>}</section>}
  </div>;
}
