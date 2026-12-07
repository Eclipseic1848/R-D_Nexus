import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { isLaborBudget } from '../../shared/finance/labor-budget.ts';
import { isA, shanghaiDate } from '../api/api.js';

const tab = (id, label, types, createType, columns = ['nameZh', 'ownedBy', 'currentStatus', 'plannedEnd']) => ({ id, label, types, createType, columns });

function periodProject(record, state, catalog) {
  if (isA(catalog, record.type, 'Project')) return record.id;
  if (record.type !== 'Budget') return;
  const targets = [].concat(record.data.amountFor || []);
  const project = targets.length === 1 && state.records?.find(item => item.id === targets[0]);
  if (project && !project.archived && !project.deleted && isA(catalog, project.type, 'Project')) return project.id;
}

export const assistantWorkspaces = [
  { path: 'assistant/knowledge/', capability: 'knowledge.search', title: '知识检索助手', module: 'D07', label: '查研发知识',
    listTabs: ['knowledge', 'documents', 'intellectual-property'], available: r => ['KnowledgeItem', 'LessonLearned', 'ResearchPaper'].includes(r.type) },
  { path: 'assistant/contract-comparison/', capability: 'contract.quote-diff', title: '核对合同与报价', module: 'D08', label: '核对合同与报价',
    listTabs: ['contracts', 'quotes'], available: r => ['Contract', 'Quote'].includes(r.type) },
  { path: 'assistant/application-deadlines/', capability: 'application.deadlines', title: '查看申报期限', module: 'D07', label: '查看申报期限',
    listTabs: ['applications'], available: r => r.type === 'ApplicationCase' },
  { path: 'assistant/period-cost/', capability: 'cost.period', title: '查询期间成本', module: 'D09', label: '查询期间成本',
    listTabs: ['budgets', 'costs', 'allocations'], available: periodProject, contextId: periodProject },
  { path: 'assistant/operations-brief/', capability: 'ops.brief', title: '查看本月经营简报', module: 'D10', label: '查看本月经营简报',
    listTabs: ['objectives', 'key-results', 'metrics', 'observations'] },
  { path: 'assistant/requirement-draft/', capability: 'requirement.draft', title: '需求草稿', back: '返回需求池', module: 'D02', label: '整理需求草稿' },
  { path: 'assistant/project-tasks/', capability: 'project.tasks', title: '项目任务编排', back: '返回项目详情', module: 'D04', label: '编排项目任务', available: (r, s, c) => r.canEdit && !r.frozen && isA(c, r.type, 'Project') && s.createTypes?.includes('Task') },
  { path: 'assistant/project-risk/', capability: 'project.execution', title: '项目执行与风险助手', back: '返回项目详情', module: 'D04', label: '核对项目风险', available: (r, s, c) => r.canEdit && isManagementRole(s.user.role) && isA(c, r.type, 'Project') },
  { path: 'assistant/change-impact/', capability: 'requirement.change-impact', title: '需求变更影响助手', back: '返回变更申请', module: 'D02', label: '核对变更影响', available: (r, s) => r.type === 'ChangeRequest' && r.canEdit && isManagementRole(s.user.role) },
  { path: 'assistant/requirement-links/', capability: 'requirement.impact', title: '需求关联查询', back: '返回需求档案', module: 'D02', label: '查看需求关联', available: (r, s, c) => isA(c, r.type, 'Requirement') || r.type === 'RequirementRevision' },
  { path: 'assistant/test-design/', capability: 'test.design', title: '测试设计助手', back: '返回需求修订', module: 'D05', label: '拟订测试用例', available: (r, s) => s.testDesignRevisionIds?.includes(r.id) },
  { path: 'assistant/release-readiness/', capability: 'version.check', title: '版本发布检查助手', back: '返回产品版本', module: 'D03', label: '检查发布准备', available: r => r.type === 'ProductVersion' },
  { path: 'assistant/inspection-rectification/', capability: 'inspection.rectify', title: '质量巡检整改助手', back: '返回巡检发现', module: 'D05', label: '拟订整改与复验', available: (r, s) => s.inspectionRectificationFindingIds?.includes(r.id) },
  { path: 'assistant/delivery-check/', capability: 'delivery.check', title: '交付验收与合同义务助手', back: '返回交付批次', module: 'D04', label: '核对交付验收', available: r => r.type === 'DeliveryBatch' },
  { path: 'assistant/cost-check/', capability: 'cost.check', title: '投入成本核对助手', back: '返回业务详情', module: 'D09', label: '核对投入成本', contextId: r => r.type === 'Budget' ? r.data.amountFor : r.id,
    available: (r, s) => r.type === 'Budget'
      ? isLaborBudget(r.data.amountKind) && s.costCheckContextIds?.includes(r.data.amountFor)
      : s.costCheckContextIds?.includes(r.id) },
  { path: 'assistant/daily/', capability: 'daily.compose', purpose: 'daily.history', title: '日报整理记录', back: '返回任务详情', module: 'work', label: '查看日报整理记录', available: (r, s) => s.dailyHistoryIds?.includes(r.id) },
];

const recordAssistantWorkspaces = [
  { path: 'feedback-analysis/', label: '从反馈整理需求', available: r => r.type === 'Feedback' && r.canEdit && !r.frozen },
  { path: 'project-weekly-review/', label: '整理项目周报', available: (r, s, c) => r.canEdit && isManagementRole(s.user.role) && isA(c, r.type, 'Project') },
  { path: 'product-version-planning/', label: '规划产品版本', readLabel: '查看版本范围', readPurpose: 'version.scope.view', readOnly: (r, s) => !(r.canEdit && (s.user.role === 'admin' || isManagementRole(s.user.role))), available: (r, s) => s.versionPlanningRequirementIds?.includes(r.id) },
  { path: 'project-planning/', label: (_r, s) => s.user.role === 'member' ? '讨论项目计划' : '拟订项目计划', readLabel: '查看计划建议', readPurpose: 'project-planning.view', readOnly: (_r, s) => s.user.role === 'viewer', available: (r, s) => s.projectPlanningRequirementIds?.includes(r.id) },
  { path: 'project-planning/', label: '按目标拆解任务', purpose: 'project-planning.goal', available: (r, s, c) => r.canEdit && !r.frozen && (s.user.role === 'admin' || isManagementRole(s.user.role)) && isA(c, r.type, 'Project') },
  { path: 'work-report/task/', label: '帮我填日报', available: (r, s) => s.user.role !== 'viewer' && s.workReportTaskIds?.includes(r.id) },
  { path: 'work-report/log/', label: '补写当天日报', available: (r, s) => r.type === 'WorkLog' && s.user.role !== 'viewer'
    && r.data.workAssignee === s.user.personId && s.createTypes?.includes('WorkLog') },
  ...assistantWorkspaces,
  { path: 'assistant/inspection-rectification/', label: '查看整改记录', purpose: 'inspection.history', available: (r, s) => !s.inspectionRectificationFindingIds?.includes(r.id) && s.inspectionRectificationHistoryIds?.includes(r.id) },
  { path: 'staffing-match/task/', label: '匹配人员与排期', available: (r, s) => s.staffingTaskIds?.includes(r.id) },
  { path: 'workbench/task/', label: '询问任务排期', purpose: (r, s) => s.staffingTaskIds?.includes(r.id) ? 'workbench.task' : 'workbench.own', available: (r, s) => s.staffingTaskIds?.includes(r.id) || s.workReportTaskIds?.includes(r.id) },
  { path: 'workbench/resource/', label: '询问预约时段', available: (r, s) => r.type !== 'ResourceAllocation' && s.resourceSchedulingIds?.includes(r.id) },
  { path: 'resource-scheduling/resource/', label: '核对可用时段', available: (r, s) => r.type !== 'ResourceAllocation' && s.resourceSchedulingIds?.includes(r.id) },
  { path: 'resource-scheduling/allocation/', label: '核对可用时段', available: (r, s) => r.type === 'ResourceAllocation' && s.resourceSchedulingIds?.includes(r.id) },
  { path: 'procurement-preparation/', label: '准备采购申请', available: (r, s) => r.type === 'ProcurementOrder' && s.procurementPreparationIds?.includes(r.id) },
  { path: 'application-preparation/', label: '核对申报材料', available: (r, s) => r.type === 'ApplicationCase' && s.applicationPreparationIds?.includes(r.id) },
  { path: 'quote-preparation/opportunity/', label: '准备报价', available: (r, s) => r.type === 'Opportunity' && s.quotePreparationOpportunityIds?.includes(r.id) },
  { path: 'quote-preparation/quote/', label: '调整报价草稿', available: (r, s) => r.type === 'Quote' && s.quotePreparationQuoteIds?.includes(r.id) },
  { path: 'indicator-inquiry/record/', label: '经营问数', available: (r, s) => s.indicatorInquiryIds?.includes(r.id) },
  { path: 'governance-review/record/', label: '核对治理影响', available: (r, s) => s.governanceReviewIds?.includes(r.id) },
  { path: 'value-measurement/', label: '测算研发价值', frozenLabel: '查看测算结果', frozenPurpose: 'value.measure.view', available: (r, s) => s.valueMeasurementIds?.includes(r.id) },
];

export function recordAssistantEntries(record, state, catalog) {
  if (!record || record.archived || record.deleted) return [];
  return recordAssistantWorkspaces.filter(item => item.available?.(record, state, catalog)).map(item => {
    const readOnly = item.readOnly?.(record, state);
    return {
      label: (record.frozen && item.frozenLabel) || (readOnly && item.readLabel)
        || (typeof item.label === 'function' ? item.label(record, state) : item.label),
      purpose: (record.frozen && item.frozenPurpose) || (readOnly && item.readPurpose)
        || (typeof item.purpose === 'function' ? item.purpose(record, state) : item.purpose) || item.capability || item.path,
      route: item.path + (item.contextId ? item.contextId(record, state, catalog) : record.id),
    };
  });
}

export function currentPositionTitle(personId, records, byId) {
  const person = byId[personId];
  if (!person || person.archived || person.deleted) return '';
  const direct = new Set([person.data.belongsToOrg].flat());
  const today = shanghaiDate();
  const positions = records.flatMap(record => {
    if (record.type !== 'Employment' || record.archived || record.deleted || record.data.assignmentAgent !== personId) return [];
    const { employmentUnit, holdsPosition, effectiveFrom, effectiveTo, currentStatus } = record.data;
    if (currentStatus && !['已确认', '已生效'].includes(byId[currentStatus]?.data.nameZh)) return [];
    if ((effectiveFrom && today < effectiveFrom) || (effectiveTo && today >= effectiveTo)) return [];
    const position = byId[holdsPosition];
    const title = position?.data.nameZh?.trim();
    if (!title || position.type !== 'Position' || position.archived || position.deleted) return [];
    return [{ title, direct: direct.has(employmentUnit), since: effectiveFrom || '', id: record.id }];
  });
  positions.sort((a, b) => Number(b.direct) - Number(a.direct) || b.since.localeCompare(a.since) || a.id.localeCompare(b.id));
  return positions[0]?.title || '';
}

export const assistantRecordTabs = {
  D03: { ...tab('version-scope', '版本范围规划', ['Requirement', 'MarketRequirement', 'CustomerRequirement', 'TechnicalRequirement'], 'Requirement', ['priorityRank', 'targetsVersion']), assistantPath: 'product-version-planning/' },
  D04: { ...tab('project-plans', '需求项目计划', ['Requirement', 'MarketRequirement', 'CustomerRequirement', 'TechnicalRequirement'], 'Requirement', ['priorityRank', 'targetsVersion']), assistantPath: 'project-planning/' },
  D05: { ...tab('test-design', '用例拟订', ['RequirementRevision'], 'RequirementRevision', ['revisionOfRequirement', 'versionLabel', 'targetsVersion']), assistantPath: 'assistant/test-design/' },
  work: { ...tab('tasks', '可填报任务', ['Task', 'DeploymentActivity'], 'Task', ['taskInProject', 'plannedEnd']), assistantPath: 'work-report/task/' },
};

export const businessModules = {
  D01: { label: '组织人才', tabs: [
    tab('people', '人员', ['Person'], 'Person', ['nameZh', 'businessCode', 'belongsToOrg', 'ownedBy', 'contactReference']),
    tab('organizations', '组织与团队', ['Organization', 'OrganizationalUnit', 'Team'], 'OrganizationalUnit', ['nameZh', 'orgUnitOf', 'ownedBy']),
    tab('roles', '岗位与任职', ['Position', 'RoleDefinition', 'RoleAssignment', 'Employment'], 'RoleAssignment', ['nameZh', 'assignmentAgent', 'assignmentRole', 'effectiveFrom']),
    tab('allocations', '工作安排', ['WorkAllocation'], 'WorkAllocation', ['nameZh', 'workAssignee', 'workFor', 'effortValue', 'effortUnit', 'effectiveFrom', 'effectiveTo']),
    tab('worklogs', '日报与工时', ['WorkLog'], 'WorkLog', ['nameZh', 'workAssignee', 'workFor', 'reportedDate', 'effortValue', 'effortUnit', 'currentStatus']),
    tab('capabilities', '能力与培训', ['Skill', 'Qualification', 'CapabilityAssessment', 'TrainingActivity'], 'CapabilityAssessment'),
    tab('talent', '人才与出勤', ['PerformanceAssessment', 'CompensationRecord', 'LeaveRequest', 'AttendanceSummary', 'CareerLevel', 'CareerEvent', 'CultureAssessment'], 'LeaveRequest'),
  ] },
  D02: { label: '需求管理', tabs: [
    tab('requirements', '需求池', ['Requirement', 'MarketRequirement', 'CustomerRequirement', 'TechnicalRequirement'], 'Requirement', ['nameZh', 'priorityRank', 'ownedBy', 'targetsVersion', 'currentStatus', 'plannedEnd']),
    tab('revisions', '需求修订', ['RequirementRevision'], 'RequirementRevision', ['nameZh', 'revisionOfRequirement', 'versionLabel', 'targetsVersion', 'currentStatus']),
    tab('changes', '需求变更', ['ChangeRequest'], 'ChangeRequest', ['nameZh', 'affects', 'ownedBy', 'currentStatus', 'reportedDate']),
    tab('feedback', '客户反馈', ['Feedback'], 'Feedback', ['nameZh', 'feedbackAbout', 'ownedBy', 'reportedDate']),
    tab('planning', '需求规划', ['ProductPlan', 'TechnologyRoadmap', 'RoadmapItem', 'BusinessGoal'], 'ProductPlan'),
  ] },
  D03: { label: '产品管理', tabs: [
    tab('products', '产品', ['Product', 'Platform'], 'Product', ['nameZh', 'inProductLine', 'ownedBy', 'hasVersion', 'currentStatus']),
    tab('versions', '产品版本', ['ProductVersion'], 'ProductVersion', ['nameZh', 'versionOf', 'versionLabel', 'currentStatus', 'plannedEnd']),
    tab('modules', '模块', ['Module', 'ModuleVersion'], 'Module', ['nameZh', 'moduleVersionOf', 'versionLabel', 'ownedBy']),
    tab('baselines', '配置基线', ['Baseline'], 'Baseline', ['nameZh', 'baselineFor', 'versionLabel', 'currentStatus']),
    tab('bom', '物料清单', ['BOM', 'BOMLine'], 'BOM', ['nameZh', 'bomForVersion', 'bomLineOf', 'quantity', 'unitCode']),
    tab('usage', '版本使用', ['VersionUsageRecord'], 'VersionUsageRecord', ['nameZh', 'usedVersion', 'usageFor', 'effectiveFrom']),
    tab('technology', '产品线与技术', ['ProductLine', 'Technology', 'Capability', 'Standard'], 'ProductLine'),
  ] },
  D04: { label: '项目管理', tabs: [
    tab('projects', '项目', ['Project', 'POCProject'], 'Project', ['nameZh', 'ownedBy', 'supportsProduct', 'currentStatus', 'plannedStart', 'plannedEnd']),
    tab('tasks', '任务', ['Task', 'DeploymentActivity'], 'Task', ['nameZh', 'taskInProject', 'ownedBy', 'priorityRank', 'currentStatus', 'plannedEnd']),
    tab('milestones', '里程碑与迭代', ['Milestone', 'Sprint'], 'Milestone', ['nameZh', 'milestoneOf', 'ownedBy', 'plannedEnd', 'currentStatus']),
    tab('deliverables', '交付成果', ['Deliverable', 'DeliveryBatch'], 'Deliverable', ['nameZh', 'deliverableOf', 'batchOf', 'ownedBy', 'currentStatus']),
    tab('risks', '风险', ['Risk'], 'Risk', ['nameZh', 'affects', 'likelihood', 'impactScore', 'ownedBy', 'currentStatus']),
    tab('issues', '问题与缺陷', ['Issue', 'Defect'], 'Issue', ['nameZh', 'affects', 'severityCode', 'ownedBy', 'currentStatus']),
    tab('changes', '变更与决策', ['ChangeRequest', 'Decision'], 'ChangeRequest', ['nameZh', 'affects', 'decisionAbout', 'ownedBy', 'currentStatus']),
  ] },
  D05: { label: '测试质量', tabs: [
    tab('plans', '测试计划与提测', ['TestPlan', 'TestRequest'], 'TestPlan', ['nameZh', 'targetsVersion', 'plannedEnvironment', 'ownedBy', 'currentStatus']),
    tab('cases', '测试用例', ['TestCase'], 'TestCase', ['nameZh', 'testCaseKey', 'coversRequirement', 'ownedBy']),
    tab('executions', '执行与结果', ['TestExecution', 'TestResult'], 'TestExecution', ['nameZh', 'executionRequest', 'executionPlan', 'resultOfExecution', 'resultCode', 'actualEnd', 'recordedAt']),
    tab('inspections', '质量巡检', ['Inspection', 'InspectionFinding'], 'Inspection'),
    tab('reviews', '评审与验收', ['Review', 'Approval', 'AcceptanceRecord'], 'Review', ['nameZh', 'reviews', 'acceptanceOf', 'ownedBy', 'currentStatus']),
    tab('releases', '发布记录', ['Release'], 'Release', ['nameZh', 'targetsVersion', 'ownedBy', 'actualEnd', 'currentStatus']),
    tab('meetings', '会议与复盘', ['Meeting', 'Retrospective', 'NotificationRecord'], 'Meeting'),
    tab('processes', '流程定义与执行', ['ProcessDefinition', 'ProcessStep', 'ProcessExecution', 'StageDefinition', 'StageExecution'], 'ProcessDefinition'),
  ] },
  D06: { label: '资源采购', tabs: [
    tab('resources', '设备与环境', ['Equipment', 'ComputeNode', 'VirtualResource', 'NetworkResource', 'Cluster', 'SoftwareTool', 'Environment', 'Laboratory', 'Seat'], 'Equipment', ['nameZh', 'modelText', 'ownedBy', 'currentStatus']),
    tab('reservations', '资源预约', ['ResourceAllocation'], 'ResourceAllocation', ['nameZh', 'allocatedResource', 'allocatedTo', 'quantity', 'effectiveFrom', 'effectiveTo']),
    tab('procurement', '采购申请与订单', ['ProcurementOrder', 'ProcurementLine'], 'ProcurementOrder', ['nameZh', 'suppliedBy', 'procurementLineOf', 'amount', 'currency', 'currentStatus']),
    tab('materials', '物料与库存', ['MaterialSpec', 'MaterialLot', 'InventoryRecord'], 'MaterialSpec', ['nameZh', 'materialOfLot', 'inventoryOf', 'quantity', 'unitCode']),
    tab('datasets', '数据集', ['Dataset', 'DatasetVersion'], 'Dataset', ['nameZh', 'datasetVersionOf', 'reportedDate', 'ownedBy']),
    tab('assets', '资产与校准', ['AssetRecord', 'CredentialReference', 'CalibrationRecord'], 'AssetRecord', ['nameZh', 'assetRepresents', 'calibrationOf', 'effectiveTo', 'currentStatus']),
  ] },
  D07: { label: '知识成果', tabs: [
    tab('documents', '文档与报告', ['Document', 'DocumentVersion', 'Report'], 'Document', ['nameZh', 'documentVersionOf', 'versionLabel', 'ownedBy', 'currentStatus']),
    tab('knowledge', '知识与代码', ['KnowledgeItem', 'LessonLearned', 'SourceCodeArtifact'], 'KnowledgeItem'),
    tab('intellectual-property', '知识产权', ['IPRecord', 'PatentRecord', 'SoftwareCopyright', 'ArtworkCopyright', 'TrademarkRecord', 'ResearchPaper'], 'PatentRecord'),
    tab('applications', '成果申报', ['ApplicationCase'], 'ApplicationCase', ['nameZh', 'applicationKind', 'applicationOffice', 'ownedBy', 'internalDueOn', 'currentStatus']),
    tab('filings', '材料与审查', ['FilingSubmission', 'ExaminationRound'], 'FilingSubmission', ['nameZh', 'submissionFor', 'examinationCase', 'roundNumber', 'currentStatus']),
    tab('certificates', '证书与发表', ['CertificateRecord', 'PublicationRecord'], 'CertificateRecord', ['nameZh', 'certificateNumber', 'issuedOn', 'validThrough', 'currentStatus']),
    tab('reuse', '许可与传播', ['LicenseAgreement', 'ContentItem', 'EngagementRecord'], 'LicenseAgreement'),
  ] },
  D08: { label: '客户经营', tabs: [
    tab('opportunities', '商机', ['Opportunity'], 'Opportunity', ['nameZh', 'hasCustomer', 'ownedBy', 'currentStatus']),
    tab('quotes', '报价', ['Quote', 'QuoteLine'], 'Quote', ['nameZh', 'quoteLineOf', 'amount', 'currency', 'currentStatus']),
    tab('contracts', '合同与义务', ['Contract', 'ContractObligation'], 'Contract', ['nameZh', 'hasParty', 'obligationOf', 'ownedBy', 'currentStatus']),
    tab('work-orders', '客户工单', ['ExternalWorkOrder'], 'ExternalWorkOrder', ['nameZh', 'externalTicketCode', 'ownedBy', 'currentStatus', 'plannedEnd']),
    tab('interactions', '客户活动', ['CustomerInteraction', 'SupportActivity', 'PromotionActivity'], 'CustomerInteraction'),
    tab('funding', '资金与荣誉计划', ['FundingProgram'], 'FundingProgram', ['nameZh', 'programBatch', 'programIssuer', 'programDeadline']),
  ] },
  D09: { label: '成本价值', tabs: [
    tab('budgets', '预算', ['Budget'], 'Budget', ['nameZh', 'amountFor', 'amount', 'currency', 'inPeriod', 'currentStatus']),
    tab('costs', '实际成本', ['CostRecord'], 'CostRecord', ['nameZh', 'amountFor', 'amount', 'currency', 'inPeriod', 'currentStatus']),
    tab('allocations', '成本分摊', ['CostAllocation'], 'CostAllocation', ['nameZh', 'allocatedFromCost', 'amountFor', 'amount', 'currency', 'allocationRatio', 'inPeriod']),
    tab('value', '价值测算与确认', ['ValueCalculation', 'ValueClaim'], 'ValueCalculation', ['nameZh', 'calculationFor', 'calculatedSaving', 'amount', 'currency', 'currentStatus']),
    tab('prices', '价格与费率', ['PriceRecord'], 'PriceRecord', ['nameZh', 'priceFor', 'unitPrice', 'unitCode', 'currency', 'effectiveTo']),
    tab('payments', '费用与金额记录', ['FinancialRecord', 'FeeObligation'], 'FinancialRecord', ['nameZh', 'amountFor', 'amountKind', 'amount', 'currency', 'currentStatus']),
  ] },
  D10: { label: '目标指标', tabs: [
    tab('objectives', '目标', ['Objective', 'BusinessGoal'], 'Objective'),
    tab('key-results', '关键结果', ['KeyResult'], 'KeyResult', ['nameZh', 'keyResultOf', 'metricDefinition', 'ownedBy', 'currentStatus']),
    tab('metrics', '指标定义', ['MetricDefinition'], 'MetricDefinition', ['nameZh', 'versionLabel', 'formulaText', 'ownedBy']),
    tab('observations', '指标观测', ['MetricObservation'], 'MetricObservation', ['nameZh', 'metricDefinition', 'observes', 'numericValue', 'unitCode', 'inPeriod']),
    tab('rules', '判定规则', ['EvaluationRule'], 'EvaluationRule', ['nameZh', 'versionLabel', 'ownedBy', 'currentStatus']),
  ] },
  D11: { label: '数据治理', tabs: [
    tab('sources', '数据来源', ['DataSource', 'SourceRecord', 'EntityReference'], 'DataSource', ['nameZh', 'sourceNamespace', 'sourceOfRecord', 'mappingStatus']),
    tab('authorizations', '授权依据', ['PermissionPolicy', 'AccessGrant'], 'AccessGrant', ['nameZh', 'assignmentAgent', 'assignmentScope', 'effectiveTo', 'currentStatus']),
    tab('actions', '业务动作', ['ActionDefinition', 'ActionExecution'], 'ActionDefinition', ['nameZh', 'executesAction', 'executionResult', 'reportedDate']),
    tab('history', '状态与审计', ['StateRecord', 'AuditRecord'], 'StateRecord', ['nameZh', 'stateOf', 'auditFor', 'recordedAt']),
    tab('foundations', '基础档案', ['Entity', 'Agent', 'Resource', 'PhysicalResource', 'DigitalResource', 'InformationObject', 'Specification', 'Record', 'Activity', 'Place', 'TimePeriod', 'ControlledConcept'], 'ControlledConcept', ['nameZh', 'businessCode', 'ownedBy', 'description']),
  ] },
};

const section = (id, label, fields) => ({ id, label, fields });
const profile = (label, sections, labels = {}, extra = {}) => ({ label, fields: [...new Set(sections.flatMap(item => item.fields))], sections, labels, ...extra });
const ownerLabels = { ownedBy: '负责人', belongsToOrg: '所属部门', description: '业务说明' };
const moneySections = [section('amount', '金额与归属', ['nameZh', 'amountFor', 'amount', 'currency', 'amountKind']), section('basis', '核算口径与依据', ['inPeriod', 'taxBasis', 'accountingBasis', 'supportedBy', 'ownedBy', 'description'])];

export const formProfiles = {
  Requirement: profile('需求', [section('content', '需求内容', ['nameZh', 'description', 'acceptanceCriteria']), section('source', '来源与责任', ['requestedBy', 'ownedBy', 'reportedDate', 'priorityRank']), section('scope', '安排与关联', ['targetsVersion', 'plannedEnd', 'parentRequirement'])], { ...ownerLabels, nameZh: '需求标题', description: '业务问题与期望', acceptanceCriteria: '验收标准草案', requestedBy: '提出人或客户', targetsVersion: '意向产品版本', priorityRank: '优先级', plannedEnd: '期望完成日期', parentRequirement: '上级需求' }, { description: '登记后，在需求详情建立初始修订并提交评审。', help: { acceptanceCriteria: '先记录可核对的标准；正式评审和测试引用需求修订中的验收条件。', priorityRank: '填写优先级序号，1表示最高优先级。' } }),
  RequirementRevision: profile('需求修订', [section('revision', '修订内容', ['revisionOfRequirement', 'nameZh', 'versionLabel', 'acceptanceCriteria', 'description']), section('scope', '适用范围', ['targetsVersion', 'ownedBy', 'supportedBy'])], { ...ownerLabels, nameZh: '修订标题', revisionOfRequirement: '所属需求', versionLabel: '修订版本', acceptanceCriteria: '本次验收条件', targetsVersion: '适用产品版本', supportedBy: '评审或来源依据' }),
  Project: profile('项目', [section('project', '项目信息', ['nameZh', 'description', 'ownedBy', 'hasCustomer']), section('plan', '项目计划', ['plannedStart', 'plannedEnd', 'participatedBy']), section('scope', '业务范围', ['supportsProduct', 'addressesRequirement', 'forOpportunity'])], { ...ownerLabels, nameZh: '项目名称', description: '项目目标与范围', hasCustomer: '服务客户', participatedBy: '项目成员', supportsProduct: '关联产品或能力', addressesRequirement: '承接需求', forOpportunity: '来源商机', plannedStart: '计划启动日期', plannedEnd: '计划完成日期' }),
  Product: profile('产品', [section('product', '产品信息', ['nameZh', 'description', 'inProductLine', 'ownedBy']), section('capability', '产品能力', ['supportsCapability', 'usesTechnology'])], { ...ownerLabels, nameZh: '产品名称', description: '定位与业务价值', inProductLine: '所属产品线', supportsCapability: '提供的能力', usesTechnology: '采用技术' }),
  ProductVersion: profile('产品版本', [section('version', '版本信息', ['versionOf', 'nameZh', 'versionLabel', 'description']), section('delivery', '版本安排', ['ownedBy', 'plannedStart', 'plannedEnd', 'usesModule'])], { ...ownerLabels, nameZh: '版本名称', versionOf: '所属产品', versionLabel: '版本号', description: '本版范围与目标', plannedEnd: '计划发布日期', usesModule: '包含模块' }),
  Task: profile('任务', [section('task', '任务内容', ['nameZh', 'description', 'taskInProject']), section('assignment', '分派与计划', ['targetsSkill', 'ownedBy', 'priorityRank', 'plannedStart', 'plannedEnd', 'effortValue', 'effortUnit']), section('trace', '协作与追溯', ['addressesRequirement', 'targetsVersion', 'parentTask', 'dependsOn'])], { ...ownerLabels, nameZh: '任务标题', description: '工作内容与交付要求', taskInProject: '所属项目', targetsSkill: '所需技能', ownedBy: '执行人', effortValue: '预计投入', effortUnit: '投入单位', addressesRequirement: '关联需求', targetsVersion: '目标版本', parentTask: '上级任务', dependsOn: '前置工作' }, { help: { effortValue: '填写投入数值时同时填写单位，例如 person-hour 表示人时。' } }),
  WorkLog: profile('日报', [section('work', '工作与日期', ['nameZh', 'workAssignee', 'workFor', 'reportedDate']), section('progress', '进展与工时', ['description', 'effortValue', 'effortUnit'])], { nameZh: '日报标题', workAssignee: '填报人员', workFor: '关联任务或工作', reportedDate: '工作日期', description: '完成内容、问题与下一步', effortValue: '实际投入', effortUnit: '工时单位' }, { defaults: { effortUnit: 'person-hour' }, description: '记录当天完成的工作及实际投入，提交后由负责人核对。', help: { effortValue: '填写实际人时，同一人员同一天累计不能超过24小时。' } }),
  WorkAllocation: profile('工作安排', [section('assignment', '人员与工作', ['nameZh', 'workAssignee', 'workFor']), section('period', '安排期间与投入', ['effectiveFrom', 'effectiveTo', 'effortValue', 'effortUnit', 'description'])], { nameZh: '安排名称', workAssignee: '安排人员', workFor: '安排到工作', effectiveFrom: '开始日期', effectiveTo: '结束边界日期', effortValue: '计划人时', effortUnit: '投入单位', description: '安排说明' }, { defaults: { effortUnit: 'person-hour' }, help: { effectiveTo: '结束日期为不包含当日的边界，例如安排至周五，填写周六日期。' } }),
  Employment: profile('任职记录', [
    section('assignment', '人员与岗位', ['nameZh', 'assignmentAgent', 'employmentUnit', 'holdsPosition']),
    section('period', '有效期与依据', ['effectiveFrom', 'effectiveTo', 'supportedBy', 'description']),
  ], { assignmentAgent: '任职人员', employmentUnit: '任职组织', holdsPosition: '担任岗位',
    effectiveFrom: '生效日期', effectiveTo: '结束边界日期', supportedBy: '任职依据' }),
  AttendanceSummary: profile('出勤汇总', [
    section('scope', '出勤对象与统计期间', ['nameZh', 'aboutEntity', 'inPeriod', 'effectiveFrom', 'effectiveTo']),
    section('hours', '工时与复核依据', ['recordBasis', 'effortValue', 'effortUnit', 'isComplete', 'supportedBy', 'ownedBy', 'description']),
  ], { ...ownerLabels, aboutEntity: '出勤对象', inPeriod: '统计期间', effectiveFrom: '统计开始日期', effectiveTo: '统计结束边界',
    recordBasis: '工时口径', effortValue: '出勤工时', effortUnit: '工时单位', isComplete: '期间数据完整', supportedBy: '待复核依据' },
  { defaults: { effortUnit: 'person-hour' }, help: {
    recordBasis: '按原始凭证区分应出勤工时、实到工时或请假工时。',
    effectiveTo: '结束边界不含当天。统计到周日时，填写次周一。',
    effortUnit: '应出勤工时以人时填写。',
  } }),
  TestPlan: profile('测试计划', [section('scope', '验证范围', ['nameZh', 'targetsVersion', 'planRequirement', 'testScope']), section('execution', '用例与环境', ['planCase', 'plannedEnvironment', 'ownedBy']), section('criteria', '开始和完成条件', ['entryCriteria', 'exitCriteria', 'plannedStart', 'plannedEnd'])], { ...ownerLabels, nameZh: '计划名称', targetsVersion: '被测产品版本', planRequirement: '验证需求修订', testScope: '测试范围', planCase: '纳入用例', plannedEnvironment: '允许的测试环境', entryCriteria: '开始测试条件', exitCriteria: '测试完成条件' }),
  TestCase: profile('测试用例', [section('case', '用例内容', ['nameZh', 'testCaseKey', 'versionLabel', 'description']), section('coverage', '覆盖与责任', ['coversRequirement', 'tracesRequirement', 'ownedBy'])], { ...ownerLabels, nameZh: '用例名称', testCaseKey: '用例编号', versionLabel: '用例版本', description: '操作步骤与预期结果', coversRequirement: '覆盖需求修订', tracesRequirement: '关联业务需求' }),
  TestExecution: profile('测试执行', [section('execution', '执行范围', ['nameZh', 'executionPlan', 'executesCase', 'targetsVersion', 'testedIn']), section('progress', '执行信息', ['ownedBy', 'actualStart', 'actualEnd', 'description'])], { ...ownerLabels, nameZh: '执行名称', executionPlan: '依据测试计划', executesCase: '执行用例', targetsVersion: '被测版本', testedIn: '实际测试环境', description: '执行说明' }, { description: '登记测试结果时，请到对应测试用例选择“登记测试执行”。' }),
  Person: profile('人员', [section('person', '人员信息', ['nameZh', 'businessCode', 'belongsToOrg', 'ownedBy', 'contactReference']), section('background', '补充信息', ['educationText', 'description'])], { ...ownerLabels, nameZh: '姓名', businessCode: '人员编号', contactReference: '联系方式', educationText: '教育背景', description: '职责与专长' }),
  Risk: profile('风险', [section('risk', '风险内容', ['nameZh', 'description', 'affects']), section('assessment', '评估与跟进', ['likelihood', 'impactScore', 'ownedBy', 'plannedEnd', 'trackingInterval'])], { ...ownerLabels, nameZh: '风险标题', description: '风险原因与可能影响', affects: '受影响工作', likelihood: '发生概率', impactScore: '影响评分', plannedEnd: '应对期限', trackingInterval: '跟踪间隔' }, { help: { likelihood: '填写0至1之间的概率，例如0.3表示30%。', trackingInterval: '填写数字和周期单位，例如 7天、2周或 1个月。' } }),
  Issue: profile('问题', [section('issue', '问题信息', ['nameZh', 'description', 'affects']), section('resolution', '整改安排', ['ownedBy', 'priorityRank', 'resolvedBy', 'plannedEnd'])], { ...ownerLabels, nameZh: '问题标题', description: '现象与待解决事项', affects: '受影响对象', resolvedBy: '整改任务', plannedEnd: '处理期限' }),
  ChangeRequest: profile('变更申请', [section('change', '变更内容', ['nameZh', 'description', 'affects']), section('review', '评估与办理', ['ownedBy', 'reportedDate', 'supportedBy'])], { ...ownerLabels, nameZh: '变更标题', description: '变更原因与申请内容', affects: '影响范围', supportedBy: '变更依据' }, { description: '需求正式变更请从需求中的“申请需求变更”发起，系统会同时建立候选修订和关联范围。' }),
  EntityReference: profile('外部标识映射', [section('identity', '来源身份', ['nameZh', 'sourceNamespace', 'sourceKey', 'mapsToEntity', 'mappingStatus']), section('basis', '来源与依据', ['description', 'ownedBy', 'supportedBy'])], { ...ownerLabels, sourceNamespace: '来源命名空间', sourceKey: '外部编号', mapsToEntity: '映射对象', mappingStatus: '映射状态', supportedBy: '关联依据' }, { defaults: { mappingStatus: 'Proposed' } }),
  Baseline: profile('配置基线', [section('baseline', '基线信息', ['nameZh', 'versionLabel', 'baselineFor', 'ownedBy']), section('scope', '纳入范围', ['baselineContains', 'description'])], { ...ownerLabels, nameZh: '基线名称', versionLabel: '基线版本', baselineFor: '所属项目或版本', baselineContains: '冻结范围', description: '范围与确认说明' }),
  ApplicationCase: profile('成果申报', [section('application', '申报事项', ['nameZh', 'applicationSubject', 'applicationKind', 'procedureKind']), section('authority', '受理与范围', ['applicationOffice', 'jurisdiction', 'applicationProject', 'governedBy']), section('handling', '办理安排', ['ownedBy', 'internalDueOn', 'description'])], { ...ownerLabels, nameZh: '申报名称', applicationSubject: '申报成果或计划', applicationKind: '申报类别', procedureKind: '办理程序', applicationOffice: '受理机构', jurisdiction: '适用地区或法域', applicationProject: '关联项目', governedBy: '适用申报要求', internalDueOn: '内部办理期限' }),
  Document: profile('文档', [section('document', '文档信息', ['nameZh', 'description', 'ownedBy']), section('relation', '关联工作', ['aboutEntity', 'belongsToOrg'])], { ...ownerLabels, nameZh: '文档名称', description: '文档用途与范围', aboutEntity: '关联业务对象' }),
  DocumentVersion: profile('文档版本', [section('version', '版本信息', ['documentVersionOf', 'nameZh', 'versionLabel', 'description']), section('content', '内容与关联', ['fileLocation', 'aboutEntity', 'ownedBy'])], { ...ownerLabels, nameZh: '版本名称', documentVersionOf: '所属文档', versionLabel: '版本号', fileLocation: '文件位置或引用', aboutEntity: '关联业务对象', description: '版本内容与变更说明' }),
  ResourceAllocation: profile('资源预约', [section('resource', '资源与使用方', ['nameZh', 'allocatedResource', 'allocatedTo']), section('reservation', '预约期间与数量', ['effectiveFrom', 'effectiveTo', 'quantity', 'unitCode', 'description'])], { nameZh: '预约名称', allocatedResource: '预约资源', allocatedTo: '使用人员或工作', effectiveFrom: '开始日期', effectiveTo: '结束边界日期', quantity: '申请数量', unitCode: '数量单位', description: '用途说明' }),
  ProcurementOrder: profile('采购订单', [section('order', '采购信息', ['nameZh', 'suppliedBy', 'description']), section('handling', '责任与期间', ['ownedBy', 'effectiveFrom', 'effectiveTo'])], { ...ownerLabels, nameZh: '订单名称', suppliedBy: '供应商', description: '采购用途与要求', effectiveFrom: '订单生效日期', effectiveTo: '订单截止边界' }, { description: '保存订单后新增采购明细，分别填写采购项、数量、单位和金额。' }),
  Opportunity: profile('商机', [section('opportunity', '商机信息', ['nameZh', 'hasCustomer', 'description']), section('tracking', '跟进安排', ['ownedBy', 'reportedDate', 'plannedEnd']), section('sources', '需求与方案', ['convertedToRequirement', 'aboutEntity', 'supportedBy'])], { ...ownerLabels, nameZh: '商机名称', hasCustomer: '客户', description: '客户问题与合作机会', reportedDate: '登记日期', plannedEnd: '预计推进日期', convertedToRequirement: '客户需求', aboutEntity: '关联项目与报价标的', supportedBy: '方案与业务资料' }),
  Contract: profile('合同', [section('contract', '合同信息', ['nameZh', 'businessCode', 'hasParty', 'hasCustomer']), section('scope', '责任与范围', ['ownedBy', 'description', 'supportedBy'])], { ...ownerLabels, nameZh: '合同名称', businessCode: '合同编号', hasParty: '合同当事方', hasCustomer: '服务客户', description: '合同范围与约定', supportedBy: '签约或合同依据' }),
  Budget: profile('预算', moneySections, { ...ownerLabels, nameZh: '预算名称', amountFor: '预算归属', amount: '预算金额', currency: '币种', amountKind: '预算类别', inPeriod: '预算期间', taxBasis: '税口径', accountingBasis: '核算口径', supportedBy: '预算依据' }, { defaults: { currency: 'CNY', amountKind: '研发预算' } }),
  CostRecord: profile('成本记录', moneySections, { ...ownerLabels, nameZh: '成本事项', amountFor: '成本归属', amount: '实际成本金额', currency: '币种', amountKind: '成本类别', inPeriod: '发生期间', taxBasis: '税口径', accountingBasis: '核算口径', supportedBy: '费用依据' }, { defaults: { currency: 'CNY' } }),
  FinancialRecord: profile('金额记录', moneySections, { ...ownerLabels, nameZh: '金额事项', amountFor: '金额归属', amount: '金额', currency: '币种', amountKind: '金额类别', inPeriod: '核算期间', supportedBy: '凭证依据' }, { defaults: { currency: 'CNY' } }),
  MetricDefinition: profile('指标', [section('metric', '指标定义', ['nameZh', 'versionLabel', 'formulaText', 'populationDefinition']), section('ownership', '责任与说明', ['ownedBy', 'description'])], { ...ownerLabels, nameZh: '指标名称', versionLabel: '口径版本', formulaText: '计算公式与说明', populationDefinition: '统计范围与分母口径' }),
};

const additionalProfiles = [
  ['OrganizationalUnit', '部门', ['orgUnitOf', 'locatedAt', 'businessCode'], { orgUnitOf: '上级组织', locatedAt: '办公地点', businessCode: '部门编号' }],
  ['RoleAssignment', '角色任命', ['assignmentAgent', 'assignmentRole', 'assignmentScope', 'effectiveFrom', 'effectiveTo', 'supportedBy'], { assignmentAgent: '任命人员或主体', assignmentRole: '担任角色', assignmentScope: '任命范围', supportedBy: '任命依据' }],
  ['CapabilityAssessment', '能力评价', ['assessesAgent', 'assessesCapability', 'assessedBy', 'resultCode', 'effectiveFrom', 'effectiveTo', 'supportedBy'], { assessesAgent: '被评价人员', assessesCapability: '评价能力或资质', assessedBy: '评价人', resultCode: '评价结论', supportedBy: '评价依据' }],
  ['LeaveRequest', '请假申请', ['effectiveFrom', 'effectiveTo', 'supportedBy'], { effectiveFrom: '请假开始日期', effectiveTo: '返岗日期', supportedBy: '相关材料' }],
  ['Feedback', '客户反馈', ['requestedBy', 'feedbackAbout', 'reportedDate', 'convertedToRequirement'], { requestedBy: '反馈人或客户', feedbackAbout: '反馈涉及产品或项目', reportedDate: '反馈日期', convertedToRequirement: '转入需求' }],
  ['ProductPlan', '产品规划', ['plansFor', 'versionLabel', 'plannedStart', 'plannedEnd', 'contributesTo'], { plansFor: '规划产品或能力', versionLabel: '规划版本', contributesTo: '支持业务目标' }],
  ['Module', '产品模块', ['versionLabel', 'usesTechnology', 'supportsCapability'], { usesTechnology: '采用技术', supportsCapability: '模块提供能力', versionLabel: '模块版本标识' }],
  ['BOM', '物料清单', ['bomForVersion', 'versionLabel', 'plannedStart', 'plannedEnd'], { bomForVersion: '适用产品版本', versionLabel: '清单版本' }],
  ['VersionUsageRecord', '版本使用记录', ['usedVersion', 'usageFor', 'usageEnvironment', 'effectiveFrom', 'effectiveTo'], { usedVersion: '实际使用版本', usageFor: '使用工作或交付批次', usageEnvironment: '使用环境' }],
  ['ProductLine', '产品线', ['businessCode', 'versionLabel', 'belongsToOrg'], { businessCode: '产品线编号', belongsToOrg: '负责部门' }],
  ['Milestone', '里程碑', ['milestoneOf', 'plannedEnd', 'acceptanceCriteria'], { milestoneOf: '所属项目或版本', plannedEnd: '目标达成日期', acceptanceCriteria: '达成条件' }],
  ['Deliverable', '交付成果', ['deliverableOf', 'plannedEnd', 'acceptanceCriteria', 'hasArtifact', 'quantity', 'unitCode'], { deliverableOf: '所属项目或合同义务', acceptanceCriteria: '验收条件', hasArtifact: '交付材料', quantity: '交付数量', unitCode: '计量单位' }],
  ['Inspection', '质量巡检', ['inspectionOf', 'participatedBy', 'plannedStart', 'plannedEnd'], { inspectionOf: '巡检对象', participatedBy: '巡检参与人' }],
  ['Review', '业务评审', ['reviews', 'participatedBy', 'plannedStart', 'plannedEnd'], { reviews: '评审对象', participatedBy: '评审参与人' }],
  ['Release', '发布安排', ['targetsVersion', 'plannedStart', 'plannedEnd'], { targetsVersion: '发布产品版本', plannedStart: '计划发布开始', plannedEnd: '计划发布完成' }],
  ['Meeting', '会议', ['participatedBy', 'plannedStart', 'plannedEnd', 'aboutEntity'], { participatedBy: '参会人员', plannedStart: '会议日期', aboutEntity: '讨论业务对象' }],
  ['ProcessDefinition', '流程定义', ['versionLabel', 'governedBy', 'aboutEntity'], { versionLabel: '流程版本', governedBy: '执行依据', aboutEntity: '适用业务' }],
  ['Equipment', '设备', ['businessCode', 'serialNumber', 'modelText', 'locatedAt', 'purchaseDate'], { businessCode: '设备编号', serialNumber: '设备序列号', modelText: '规格型号', locatedAt: '设备位置', purchaseDate: '购置日期' }],
  ['MaterialSpec', '物料', ['businessCode', 'modelText', 'suppliedBy', 'versionLabel'], { businessCode: '物料编码', modelText: '规格型号', suppliedBy: '供应商', versionLabel: '规格版本' }],
  ['Dataset', '数据集', ['fileLocation', 'licensedBy', 'supportsCapability'], { fileLocation: '数据位置', licensedBy: '使用授权', supportsCapability: '支持的研发能力' }],
  ['AssetRecord', '资产登记', ['assetRepresents', 'businessCode', 'purchaseDate', 'quantity', 'unitCode', 'depreciationYears'], { assetRepresents: '登记资源', businessCode: '资产编号', quantity: '资产数量', unitCode: '计量单位', depreciationYears: '折旧年限' }],
  ['KnowledgeItem', '知识条目', ['questionText', 'answerText', 'aboutEntity', 'fileLocation'], { questionText: '适用问题', answerText: '解决方法', aboutEntity: '适用业务对象', fileLocation: '相关资料位置' }],
  ['PatentRecord', '专利事项', ['patentType', 'protects', 'jurisdiction', 'reportedDate'], { patentType: '专利类别', protects: '保护成果', jurisdiction: '申请法域', reportedDate: '登记日期' }],
  ['FilingSubmission', '材料提交', ['submissionFor', 'submittedMaterial', 'submissionChannel', 'receiptNumber', 'submittedAt'], { submissionFor: '所属申报', submittedMaterial: '提交文档版本', submissionChannel: '提交渠道', receiptNumber: '接收凭据编号', submittedAt: '提交时间' }],
  ['CertificateRecord', '证书', ['certificateNumber', 'certificateFor', 'certificateHolder', 'certificateIssuer', 'certificateScope', 'issuedOn', 'validThrough'], { certificateNumber: '证书编号', certificateFor: '认定对象', certificateHolder: '证书持有人', certificateIssuer: '发证机构', certificateScope: '认定范围', issuedOn: '签发日期', validThrough: '有效截止日期（含当日）' }],
  ['LicenseAgreement', '使用许可', ['hasParty', 'aboutEntity', 'supportedBy'], { hasParty: '许可双方', aboutEntity: '许可对象与范围', supportedBy: '许可文本或依据' }],
  ['Quote', '报价方案', ['hasCustomer', 'forOpportunity', 'effectiveFrom', 'effectiveTo'], { hasCustomer: '报价客户', forOpportunity: '关联商机', effectiveFrom: '报价生效日期', effectiveTo: '报价失效边界' }],
  ['ExternalWorkOrder', '客户工单', ['externalTicketCode', 'hasCustomer', 'ticketProject', 'ticketTask', 'plannedEnd'], { externalTicketCode: '客户工单号', hasCustomer: '客户', ticketProject: '承接项目', ticketTask: '内部处理任务', plannedEnd: '处理期限' }],
  ['CustomerInteraction', '客户沟通', ['hasCustomer', 'forOpportunity', 'participatedBy', 'reportedDate', 'executionMode'], { hasCustomer: '沟通客户', forOpportunity: '关联商机', participatedBy: '参与人员', reportedDate: '沟通日期', executionMode: '沟通方式' }],
  ['FundingProgram', '资金与荣誉计划', ['programBatch', 'programIssuer', 'programDeadline'], { programBatch: '计划批次', programIssuer: '发布机构', programDeadline: '申报截止日期' }],
  ['CostAllocation', '成本分摊', ['allocatedFromCost', 'amountFor', 'allocationRatio', 'amount', 'currency', 'amountKind', 'inPeriod'], { allocatedFromCost: '来源成本', amountFor: '分摊到项目或工作', allocationRatio: '分摊比例', amount: '分摊金额', currency: '币种', amountKind: '分摊类别', inPeriod: '核算期间' }],
  ['ValueCalculation', '价值测算', ['calculationFor', 'calculationRule', 'calculationInput', 'baselinePrice', 'actualPrice', 'currency', 'scopeKey', 'inputBindings', 'calculationStatus', 'inPeriod'], { calculationFor: '测算对象', calculationRule: '测算规则', calculationInput: '输入依据', baselinePrice: '基准价格', actualPrice: '实际价格', scopeKey: '可比范围标识', inputBindings: '变量与来源字段', calculationStatus: '测算准备情况', inPeriod: '计入期间' }],
  ['PriceRecord', '价格与费率', ['priceFor', 'priceSupplier', 'unitPrice', 'unitCode', 'currency', 'taxBasis', 'scopeKey', 'effectiveFrom', 'effectiveTo'], { priceFor: '计价对象', priceSupplier: '报价方', unitPrice: '单位价格', unitCode: '计价单位', currency: '币种', taxBasis: '税口径', scopeKey: '适用范围标识' }],
  ['Objective', '目标', ['plannedStart', 'plannedEnd', 'aboutEntity'], { plannedStart: '目标周期开始', plannedEnd: '目标周期结束', aboutEntity: '关联业务范围' }],
  ['KeyResult', '关键结果', ['keyResultOf', 'metricDefinition', 'targetValue', 'weight', 'plannedEnd'], { keyResultOf: '所属目标', metricDefinition: '衡量指标', targetValue: '目标值', weight: '权重', plannedEnd: '达成期限' }],
  ['MetricObservation', '指标观测', ['metricDefinition', 'observes', 'numericValue', 'textValue', 'unitCode', 'inPeriod', 'recordedAt'], { metricDefinition: '观测指标', observes: '统计对象', numericValue: '数值结果', textValue: '非数值结果', unitCode: '结果单位', inPeriod: '统计期间', recordedAt: '观测时间' }],
  ['EvaluationRule', '判定规则', ['versionLabel', 'formulaText', 'aboutEntity'], { versionLabel: '规则版本', formulaText: '判定公式与条件', aboutEntity: '适用业务范围' }],
  ['DataSource', '数据来源', ['sourceNamespace', 'versionLabel'], { sourceNamespace: '来源命名空间', versionLabel: '来源规则版本' }],
  ['AccessGrant', '授权依据', ['assignmentAgent', 'assignmentScope', 'policyOfGrant', 'effectiveFrom', 'effectiveTo', 'supportedBy'], { assignmentAgent: '被授权人', assignmentScope: '授权业务范围', policyOfGrant: '依据权限策略', supportedBy: '授权文件或依据' }],
  ['ActionDefinition', '办理动作定义', ['versionLabel', 'aboutEntity', 'governedBy'], { versionLabel: '动作版本', aboutEntity: '适用对象', governedBy: '办理规则' }],
  ['StateRecord', '状态记录', ['stateOf', 'stateValue', 'stateDimension', 'effectiveFrom', 'recordedAt'], { stateOf: '状态所属对象', stateValue: '状态值', stateDimension: '状态维度', effectiveFrom: '生效日期', recordedAt: '登记时间' }],
  ['ControlledConcept', '分类条目', ['businessCode', 'versionLabel', 'classifiedAs'], { businessCode: '分类编码', versionLabel: '词表版本', classifiedAs: '所属分类' }],
];
for (const [type, label, fields, labels] of additionalProfiles) formProfiles[type] = profile(label, [section('business', `${label}信息`, ['nameZh', ...fields]), section('responsibility', '责任与说明', ['ownedBy', 'description'])], { ...ownerLabels, nameZh: `${label}名称`, ...labels });

for (const type of ['MarketRequirement', 'CustomerRequirement', 'TechnicalRequirement']) formProfiles[type] = { ...formProfiles.Requirement, label: { MarketRequirement: '市场需求', CustomerRequirement: '客户需求', TechnicalRequirement: '技术需求' }[type] };
formProfiles.POCProject = { ...formProfiles.Project, label: '概念验证项目' };
formProfiles.Platform = { ...formProfiles.Product, label: '技术平台' };
formProfiles.Defect = { ...formProfiles.Issue, label: '缺陷', fields: [...formProfiles.Issue.fields, 'severityCode', 'blocks'], sections: [...formProfiles.Issue.sections, section('severity', '缺陷等级与阻断', ['severityCode', 'blocks'])], labels: { ...formProfiles.Issue.labels, nameZh: '缺陷标题', severityCode: '严重程度', blocks: '阻断的版本或工作' } };
formProfiles.DeploymentActivity = { ...formProfiles.Task, label: '部署任务', fields: [...formProfiles.Task.fields, 'deploysVersion', 'deploysTo'], sections: [...formProfiles.Task.sections, section('deployment', '部署范围', ['deploysVersion', 'deploysTo'])], labels: { ...formProfiles.Task.labels, deploysVersion: '部署版本', deploysTo: '目标环境' } };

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
