import { readFileSync } from 'node:fs';
import { catalog } from '../ontology/catalog.mjs';

const structure = JSON.parse(readFileSync(new URL('../data/full-type-seed.json', import.meta.url), 'utf8'));
const timestamp = '2026-11-11T08:30:00.000Z';
const names = {
  Entity: '研发中心管理对象', Agent: '研发管理委员会', Resource: '研发公共资源池', PhysicalResource: '研发实验室公共设施',
  DigitalResource: '研发数字资产库', InformationObject: '研发管理信息集', Specification: '研发治理规范', Record: '十一月研发运行登记',
  Activity: '研发协同建设', Place: '南京研发中心', TimePeriod: '2026年11月', ControlledConcept: '研发业务分类',
  Person: '陈昱', Organization: '华苏科技', OrganizationalUnit: '研发中心', Team: '平台产品研发组', Position: '高级研发工程师',
  RoleDefinition: '项目经理', RoleAssignment: '林悦担任协同平台项目经理', WorkAllocation: '陈昱·需求追溯能力研发安排',
  WorkLog: '陈昱·11月10日研发日报', Employment: '陈昱·研发中心任职', Skill: '领域建模与需求分析', Qualification: '项目管理专业资质',
  CapabilityAssessment: '陈昱·领域建模能力评价', TrainingActivity: '需求评审与变更管理培训', PerformanceAssessment: '平台组十一月绩效评价',
  CompensationRecord: '平台组技术攻关专项奖励', LeaveRequest: '周宁·11月13日调休申请', AttendanceSummary: '研发中心十一月出勤汇总',
  CareerLevel: '高级工程师', CareerEvent: '陈昱晋升高级工程师', CultureAssessment: '平台组跨团队协作评价',
  ProductLine: '智能研发产品线', Product: '研发协同管理平台', Platform: 'Mangrove智能体平台', ProductVersion: '研发协同平台 V1.2',
  Module: '需求全周期管理模块', ModuleVersion: '需求管理模块 V1.2', Technology: '本体驱动的业务对象建模', Capability: '跨流程证据追溯',
  Standard: '研发需求管理规范 V2.0', BOM: '边缘计算终端物料清单 V1.0', BOMLine: '边缘计算终端主控板', Baseline: 'V1.2需求与配置基线',
  Requirement: '统一需求入口与全链路追溯', RequirementRevision: '统一需求入口与全链路追溯·修订2',
  MarketRequirement: '面向研发团队的轻量化需求协同', CustomerRequirement: '客户验收证据可追溯', TechnicalRequirement: '关联查询响应时间低于2秒',
  Feedback: '客户对验收材料检索效率的反馈', ProductPlan: '研发协同平台2026年度规划', TechnologyRoadmap: '本体与智能体技术路线图',
  RoadmapItem: 'Q4需求追溯能力上线', BusinessGoal: '缩短研发需求交付周期', Project: '研发协同平台升级项目', POCProject: '本体规则引擎可行性验证',
  Task: '实现需求与测试证据关联', Sprint: 'V1.2第三次迭代', Milestone: 'V1.2版本验收评审', Deliverable: 'V1.2交付安装包与验收材料',
  Risk: '跨团队验收证据提交延期风险', Issue: '客户验收口径尚未统一', Defect: '跨版本筛选遗漏历史验收证据', ChangeRequest: '增加验收证据版本筛选',
  Decision: '需求修订2评审通过', ProcessDefinition: '研发需求到发布流程', ProcessStep: '需求评审', ProcessExecution: 'V1.2需求到发布流程执行',
  StageDefinition: '版本验证阶段', StageExecution: 'V1.2版本验证', Review: 'V1.2需求基线评审', Approval: '需求修订2批准',
  TestCase: '需求关联证据查询与定位', TestExecution: 'V1.2追溯能力集成验证', TestResult: '证据查询与定位验证通过',
  Inspection: '研发交付材料完整性巡检', InspectionFinding: '部署回执缺少客户签收时间', Release: '研发协同平台V1.2发布安排',
  Retrospective: 'V1.1交付复盘', Meeting: '十一月产品与项目联席会', NotificationRecord: 'V1.2验收材料待办通知',
  Equipment: '实验室数字示波器', ComputeNode: '研发GPU计算节点01', VirtualResource: '平台集成环境虚拟机', NetworkResource: '研发验证专网',
  Cluster: '研发容器集群', SoftwareTool: '代码质量检查工具', Dataset: '需求追溯基准数据集', MaterialSpec: '边缘终端主控板规格',
  MaterialLot: '十一月主控板到货批次', InventoryRecord: '主控板南京仓库存', ResourceAllocation: 'V1.2验证环境资源分配', AssetRecord: '研发GPU节点资产登记',
  CredentialReference: '集成环境部署凭据引用', ProcurementOrder: '研发计算资源扩容采购', ProcurementLine: '边缘终端主控板采购明细',
  Laboratory: '研发集成验证实验室', Seat: '研发中心A区08号工位', CalibrationRecord: '数字示波器年度校准',
  Document: 'V1.2需求追溯验证说明', DocumentVersion: 'V1.2需求追溯验证说明·第2版', KnowledgeItem: '本体关系建模规范',
  LessonLearned: '验收标准前置确认实践', IPRecord: '研发协同平台知识产权事项', PatentRecord: '一种研发证据关联方法',
  SoftwareCopyright: '研发协同管理软件V1.2著作权', LicenseAgreement: '研发工具年度使用许可', ContentItem: '本体驱动研发管理实践文章',
  EngagementRecord: '产品交流会技术内容反馈', SourceCodeArtifact: '需求追溯服务源代码包 V1.2', Opportunity: '企业研发协同管理升级商机',
  Quote: '研发协同管理平台建设报价', QuoteLine: '需求追溯模块建设报价项', Contract: '研发协同平台建设合同',
  ContractObligation: '交付需求追溯模块及培训', CustomerInteraction: '客户需求与验收口径访谈', SupportActivity: '客户验收材料核对支持',
  PromotionActivity: '研发协同平台行业客户交流', FinancialRecord: '十一月研发费用确认', Budget: '协同平台升级项目预算',
  CostRecord: '需求追溯能力研发人工成本', CostAllocation: '共享平台研发成本分摊', ValueClaim: '需求评审效率改善价值确认',
  MetricDefinition: '需求平均交付周期', MetricObservation: '十一月需求交付周期观测', Objective: '提升需求交付质量与效率', KeyResult: '需求交付周期缩短20%',
  EvaluationRule: '需求验收证据完整性判定', DataSource: '研发管理台账', SourceRecord: '研发管理台账十一月登记', EntityReference: '协同平台项目外部编号映射',
  StateRecord: 'V1.2进入版本验证阶段', PermissionPolicy: '研发业务角色访问策略', AccessGrant: '陈昱研发项目协作授权',
  ActionDefinition: '提交需求评审', ActionExecution: '需求修订2提交评审记录', AuditRecord: '需求修订2审批审计记录',
  TestPlan: 'V1.2需求追溯验证计划', TestRequest: 'V1.2需求追溯功能提测', Report: 'V1.2质量验证报告',
  DeliveryBatch: 'V1.2首批功能交付', AcceptanceRecord: 'V1.2首批功能验收', VersionUsageRecord: 'V1.2在客户试用环境使用登记',
  PriceRecord: '研发工程师标准工时费率', ValueCalculation: '需求评审流程提效测算', Environment: 'V1.2用户验收环境',
  DeploymentActivity: 'V1.2用户验收环境部署', ExternalWorkOrder: '客户验收材料查询支持工单', DatasetVersion: '需求追溯基准集2026.11版',
  ArtworkCopyright: '研发协同平台界面视觉著作权', TrademarkRecord: '智研协同商标登记', ResearchPaper: '面向研发管理的本体建模方法研究',
  ApplicationCase: '研发协同管理软件V1.2著作权登记', FilingSubmission: '软件著作权首轮申请材料', ExaminationRound: '软件著作权形式审查补正',
  CertificateRecord: '研发中心能力认定证书', PublicationRecord: '研发需求管理规范V2.0正式发布',
  FundingProgram: '2026年度企业技术创新专项', FeeObligation: '软件著作权登记服务费',
};

const fixedIds = {
  Requirement: 'REQ-017', RequirementRevision: 'REV-017-2', Project: 'PRJ-A', Product: 'PRODUCT-RD', ProductVersion: 'VER-012',
  Person: 'PERSON-CHEN', Task: 'TASK-031', WorkLog: 'LOG-CHEN-1110', Organization: 'ORG-HUASU', OrganizationalUnit: 'ORG-RD',
  TestCase: 'CASE-017-1', TestPlan: 'PLAN-017', TestRequest: 'REQUEST-017', TestExecution: 'EXEC-017', TestResult: 'RESULT-017-1',
  Defect: 'DEFECT-017', Environment: 'ENV-UAT', DataSource: 'SOURCE-RD', SourceRecord: 'SRC-RD-001',
  ApplicationCase: 'APP-SW-012', DocumentVersion: 'DOC-012-2', Baseline: 'BASELINE-012',
};
const statuses = {
  DRAFT: '草稿', REVIEW: '待评审', APPROVED: '已批准', ACTIVE: '进行中', DONE: '已完成', REJECTED: '已驳回',
  BLOCKED: '受阻', PASS: '通过', FAIL: '未通过', RELEASED: '已发布', 'IN-VERSION': '已纳入版本', VERIFYING: '验证中',
  EXECUTING: '执行中', CONFIRMED: '已确认', SUBMITTED: '已提交', EFFECTIVE: '已生效', PAYABLE: '待缴费',
};

export function seedRecords() {
  const ids = Object.fromEntries(Object.keys(catalog.classes).map((type) => [type, fixedIds[type] || `REC-${type.replace(/([a-z])([A-Z])/g, '$1-$2').toUpperCase()}-001`]));
  const records = [];
  const byType = new Map();
  const reference = (value) => typeof value === 'string' && value.startsWith('TYPE-') ? ids[value.slice(5)] : value;
  const defaults = {
    amountKind: '研发费用', testCaseKey: 'TC-017-01', sourceNamespace: 'huasu.rnd', idempotencyKey: 'REQ-017-review-r2',
    testScope: '需求建立、版本归属、证据检索与变更追溯', entryCriteria: '需求修订已批准，验证环境可用，测试用例完成评审。',
    exitCriteria: '计划用例全部通过，阻断缺陷关闭，验收结论可追溯。', reportKind: '质量验证报告',
    scopeKey: 'PRJ-A/2026-11', acceptanceScopeKey: 'PRJ-A/V1.2/首批功能', inputBindings: '{"hoursSaved":80,"hourlyRate":150}',
    calculationStatus: '待复核', environmentKind: '用户验收环境', networkZone: '研发验证隔离区', externalTicketCode: 'WO-2026-083',
    applicationKind: '软件著作权登记', procedureKind: '登记', noticeKind: '形式审查补正通知', certificateNumber: '研认字2026-028',
    publicationReference: 'HS-RD-2026-004', publicationChannel: '企业技术规范库', feeKind: '登记服务费', programBatch: '2026年度第二批',
  };
  const create = (type, id, data) => ({ id, type, data: { ...data, entityId: id }, version: 1, archived: false, frozen: false, createdAt: timestamp, updatedAt: timestamp });
  for (const [type, collection] of Object.entries(catalog.collections)) {
    const original = structure[collection][0];
    const data = Object.fromEntries(Object.entries(original).map(([key, value]) => [key,
      Array.isArray(value) ? value.map(reference) : typeof value === 'string' && value.includes('示例') ? defaults[key] : reference(value)]));
    Object.assign(data, { entityId: ids[type], nameZh: names[type], description: `${names[type]}的业务档案。`, isSynthetic: true });
    const record = create(type, ids[type], data);
    records.push(record);
    byType.set(type, record);
  }
  const patch = (type, fields) => {
    const record = byType.get(type);
    for (const [key, value] of Object.entries(fields)) {
      const rule = catalog.schema.$defs[type].properties[key];
      if (!rule) throw new Error(`${type}未定义字段${key}`);
      const types = Array.isArray(rule.type) ? rule.type : [rule.type];
      record.data[key] = types.includes('array') && !Array.isArray(value) ? [value] : value;
    }
    return record;
  };
  const add = (type, id, data) => {
    const record = create(type, id, { ...structuredClone(byType.get(type).data), ...data, isSynthetic: true });
    records.push(record);
    return record;
  };
  for (const [code, nameZh] of Object.entries(statuses)) add('ControlledConcept', `STATUS-${code}`, { nameZh, description: `业务流程状态：${nameZh}` });
  for (const [id, nameZh, description] of [
    ['PERSON-MANAGER', '林悦', '项目经理，负责研发计划、评审与验收。'], ['PERSON-ADMIN', '周启', '研发平台管理员，负责对象模型与系统配置。'],
    ['PERSON-VIEWER', '许岚', '研发中心负责人，关注需求价值与交付情况。'], ['PERSON-LI', '李晨', '质量工程师，负责测试执行与证据核对。'],
    ['PERSON-ZHOU', '周宁', '产品经理，负责客户需求与产品规划。'],
  ]) add('Person', id, { nameZh, description, belongsToOrg: ['ORG-RD'] });

  patch('Person', { belongsToOrg: 'ORG-RD', description: '后端研发工程师，负责需求与测试证据关联能力。' });
  patch('OrganizationalUnit', { orgUnitOf: 'ORG-HUASU' });
  patch('Team', { orgUnitOf: 'ORG-RD' });
  patch('RoleAssignment', { assignmentAgent: 'PERSON-MANAGER', assignmentScope: 'PRJ-A' });
  patch('Employment', { assignmentAgent: 'PERSON-CHEN', employmentUnit: 'ORG-RD' });
  patch('Project', { ownedBy: 'PERSON-MANAGER', currentStatus: 'STATUS-EXECUTING', addressesRequirement: 'REQ-017', supportsProduct: 'PRODUCT-RD',
    plannedStart: '2026-10-12', plannedEnd: '2026-11-25', participatedBy: ['PERSON-CHEN', 'PERSON-LI', 'PERSON-ZHOU'],
    description: '统一研发需求入口，打通项目、版本、任务、测试与验收证据，形成可追溯的交付闭环。' });
  patch('Product', { ownedBy: 'PERSON-ZHOU', inProductLine: ids.ProductLine, hasVersion: 'VER-012', currentStatus: 'STATUS-ACTIVE' });
  patch('ProductVersion', { versionOf: 'PRODUCT-RD', versionLabel: 'V1.2', currentStatus: 'STATUS-VERIFYING', ownedBy: 'PERSON-ZHOU', plannedEnd: '2026-11-25' });
  patch('Requirement', { ownedBy: 'PERSON-ZHOU', requestedBy: 'PERSON-VIEWER', targetsVersion: 'VER-012', priorityRank: 1,
    currentStatus: 'STATUS-IN-VERSION', acceptanceCriteria: '可从任一需求定位对应版本、交付任务、验证结果与验收决策；所有关联保留修订依据。',
    description: '将分散在表格、会议纪要和日报中的需求统一登记，评审后纳入产品版本，并能够一键查看完成依据。', reportedDate: '2026-11-02' });
  patch('RequirementRevision', { revisionOfRequirement: 'REQ-017', targetsVersion: 'VER-012', versionLabel: 'r2', revisionId: '2',
    currentStatus: 'STATUS-APPROVED', ownedBy: 'PERSON-ZHOU', acceptanceCriteria: byType.get('Requirement').data.acceptanceCriteria,
    description: '评审明确跨版本查询、证据定位和历史修订保留三项验收条件。' });
  byType.get('RequirementRevision').frozen = true;
  patch('Baseline', { baselineFor: ['PRJ-A', 'VER-012'], baselineContains: ['REV-017-2', 'DOC-012-2'], currentStatus: 'STATUS-APPROVED', versionLabel: 'BL-1.2' });
  patch('Task', { taskInProject: 'PRJ-A', ownedBy: 'PERSON-CHEN', addressesRequirement: 'REQ-017', targetsVersion: 'VER-012',
    currentStatus: 'STATUS-DONE', plannedStart: '2026-11-03', plannedEnd: '2026-11-10', actualStart: '2026-11-03', actualEnd: '2026-11-10',
    effortValue: 32, effortUnit: 'hour', produces: ids.SourceCodeArtifact, description: '完成需求修订、测试执行和验收证据关联接口，并提交集成验证。' });
  patch('POCProject', { ownedBy: 'PERSON-MANAGER', currentStatus: 'STATUS-DRAFT' });
  patch('WorkAllocation', { workAssignee: 'PERSON-CHEN', workFor: 'TASK-031', effortValue: 32, effortUnit: 'person-hour', effectiveFrom: '2026-11-12', effectiveTo: '2026-11-19', currentStatus: 'STATUS-DRAFT' });
  patch('WorkLog', { workAssignee: 'PERSON-CHEN', workFor: 'TASK-031', ownedBy: 'PERSON-CHEN', reportedDate: '2026-11-10',
    effortValue: 6.5, effortUnit: 'person-hour', currentStatus: 'STATUS-REVIEW',
    description: '完成证据查询接口联调与异常处理；协助质量工程师定位跨版本筛选问题；下一步补充历史修订回归验证。' });
  patch('TestCase', { coversRequirement: 'REV-017-2', tracesRequirement: 'REQ-017', testCaseKey: 'TC-017-01', ownedBy: 'PERSON-LI' });
  add('TestCase', 'CASE-017-2', { nameZh: '历史修订与跨版本证据筛选', testCaseKey: 'TC-017-02', description: '切换产品版本和需求修订后，查询结果应与所选版本一致，并保留历史证据。' });
  patch('TestPlan', { targetsVersion: 'VER-012', planRequirement: 'REV-017-2', planCase: ['CASE-017-1', 'CASE-017-2'], plannedEnvironment: 'ENV-UAT', ownedBy: 'PERSON-LI' });
  patch('TestRequest', { targetsVersion: 'VER-012', requestPlan: 'PLAN-017', plannedEnvironment: 'ENV-UAT', currentStatus: 'STATUS-ACTIVE' });
  patch('TestExecution', { targetsVersion: 'VER-012', executesCase: ['CASE-017-1', 'CASE-017-2'], executionPlan: 'PLAN-017',
    executionRequest: 'REQUEST-017', testedIn: 'ENV-UAT', ownedBy: 'PERSON-LI', currentStatus: 'STATUS-DONE', actualStart: '2026-11-10', actualEnd: '2026-11-10', produces: 'RESULT-017-1' });
  patch('TestResult', { resultOfExecution: 'EXEC-017', resultForCase: 'CASE-017-1', resultCode: 'PASS', currentStatus: 'STATUS-PASS',
    recordedAt: '2026-11-10T07:30:00.000Z', ownedBy: 'PERSON-LI', supportedBy: 'DOC-012-2', description: '需求关联查询与证据定位验证通过，历史版本筛选仍需补充验证。' });
  patch('Defect', { affects: ['VER-012', 'CASE-017-2'], blocks: 'VER-012', severityCode: 'S2', currentStatus: 'STATUS-ACTIVE', ownedBy: 'PERSON-CHEN',
    description: '切换历史版本时，部分验收材料未纳入查询结果，需要修复后重新执行TC-017-02。' });
  patch('Risk', { affects: 'PRJ-A', likelihood: 0.4, impactScore: 3, ownedBy: 'PERSON-MANAGER', currentStatus: 'STATUS-ACTIVE' });
  patch('Decision', { decisionAbout: 'REV-017-2', resultCode: 'APPROVED', decisionReason: '需求价值、范围及验收标准明确，批准纳入V1.2。', ownedBy: 'PERSON-MANAGER' });
  patch('Review', { reviews: 'REV-017-2', hasDecision: ids.Decision, participatedBy: ['PERSON-MANAGER', 'PERSON-ZHOU', 'PERSON-LI'], currentStatus: 'STATUS-DONE' });
  patch('Approval', { reviews: 'REV-017-2', hasDecision: ids.Decision, ownedBy: 'PERSON-MANAGER', currentStatus: 'STATUS-APPROVED' });
  patch('Release', { targetsVersion: 'VER-012', currentStatus: 'STATUS-DRAFT', plannedStart: '2026-11-25', ownedBy: 'PERSON-MANAGER' });
  patch('DocumentVersion', { versionLabel: '2.0', reportPlan: 'PLAN-017', reportEvidence: 'RESULT-017-1', description: '记录当前已完成用例、执行环境与验证证据，历史修订筛选尚待补充。' });
  for (const type of ['TestExecution', 'TestResult', 'DocumentVersion']) byType.get(type).frozen = true;
  patch('Report', { aboutEntity: ['VER-012', 'EXEC-017'], supportedBy: 'DOC-012-2', currentStatus: 'STATUS-DRAFT' });
  patch('Environment', { environmentResource: ids.VirtualResource, description: '用于V1.2集成与用户验收验证，和正式运行环境隔离。' });
  patch('NetworkResource', { cidr: '10.26.12.0/24' });
  patch('CredentialReference', { secretRef: 'vault://rnd/uat/deploy' });
  patch('SourceRecord', { sourceOfRecord: 'SOURCE-RD', sourceFile: '研发管理台账.xlsx', sourceSheet: '需求登记', sourceKey: 'REQ-017' });
  patch('StateRecord', { stateOf: 'VER-012', stateValue: 'STATUS-VERIFYING', recordedAt: timestamp });
  patch('AccessGrant', { assignmentAgent: 'PERSON-CHEN', assignmentScope: 'PRJ-A', effectiveFrom: '2026-11-01', effectiveTo: '2027-01-01', currentStatus: 'STATUS-DRAFT' });
  patch('ActionExecution', { aboutEntity: 'REV-017-2', executionResult: '已提交并通过需求评审', participatedBy: 'PERSON-ZHOU' });
  patch('AuditRecord', { auditFor: 'REV-017-2', executionResult: '已批准需求修订2', recordedAt: timestamp, ownedBy: 'PERSON-MANAGER' });
  patch('DeliveryBatch', { quantity: 8, unitCode: '项', scopeKey: 'PRJ-A/V1.2/首批功能', hasArtifact: 'DOC-012-2', currentStatus: 'STATUS-DRAFT' });
  patch('AcceptanceRecord', { acceptedQuantity: 6, unitCode: '项', description: '首批8项功能已核对6项，其余2项待补充证据。' });
  patch('VersionUsageRecord', { usedVersion: 'VER-012', usageFor: ids.DeliveryBatch });
  patch('DeploymentActivity', { taskInProject: 'PRJ-A', deploysVersion: 'VER-012', deploysTo: 'ENV-UAT', ownedBy: 'PERSON-CHEN' });
  patch('Budget', { amountFor: 'PRJ-A', amount: 480000, amountKind: '研发预算', currency: 'CNY', inPeriod: ids.TimePeriod, taxBasis: '不含税', accountingBasis: '管理核算', supportedBy: 'DOC-012-2', currentStatus: 'STATUS-DRAFT' });
  patch('CostRecord', { amountFor: 'PRJ-A', amount: 126000, amountKind: '已发生人工成本', currency: 'CNY', inPeriod: ids.TimePeriod, taxBasis: '不含税', accountingBasis: '权责', supportedBy: 'DOC-012-2', currentStatus: 'STATUS-DRAFT' });
  patch('FinancialRecord', { amountFor: 'PRJ-A', amount: 156000, amountKind: '已确认研发费用' });
  patch('CostAllocation', { amountFor: 'PRJ-A', amount: 42000, amountKind: '平台共享成本分摊', allocationRatio: 0.35 });
  patch('MetricObservation', { observes: 'PRJ-A', numericValue: 12, unitCode: 'day' });
  patch('MetricDefinition', { nameZh: '项目任务完成率', formulaText: '已验收完成任务数 / 项目任务总数', populationDefinition: '选定项目内、实际完成或计划完成日期在选定期间的任务，按稳定任务ID去重；零分母为待补数据。', versionLabel: '1.0' });
  patch('ApplicationCase', { applicationSubject: ids.SoftwareCopyright, applicationProject: 'PRJ-A', applicationKind: '软件著作权登记',
    procedureKind: '登记', applicationOffice: 'ORG-HUASU', currentStatus: 'STATUS-DRAFT', internalDueOn: '2026-11-20', ownedBy: 'PERSON-ZHOU' });
  add('RoleAssignment', 'ROLE-SW-APPLICANT', { nameZh: '软件登记申请主体确认', assignmentAgent: 'ORG-HUASU', assignmentScope: 'APP-SW-012', supportedBy: ['DOC-012-2'] });
  patch('FeeObligation', { feeCase: 'APP-SW-012', amountFor: 'APP-SW-012', amount: 800, amountKind: '应缴服务费', feeKind: '软件著作权登记服务费' });
  patch('ExaminationRound', { examinationCase: 'APP-SW-012', replySubmission: ids.FilingSubmission, noticeReceivedOn: '2026-11-04' });
  patch('CertificateRecord', { certificateFor: 'ORG-RD', certificateHolder: 'ORG-HUASU', certificateIssuer: 'ORG-HUASU', issuedOn: '2026-01-01', validThrough: '2026-12-31', effectiveTo: '2027-01-01' });
  patch('ResourceAllocation', { allocatedResource: ids.ComputeNode, allocatedTo: 'TASK-031', quantity: 1, unitCode: 'each', effectiveFrom: '2026-11-12', effectiveTo: '2026-11-14', currentStatus: 'STATUS-DRAFT' });
  patch('CalibrationRecord', { effectiveFrom: '2026-01-01', effectiveTo: '2027-01-01', supportedBy: 'DOC-012-2', currentStatus: 'STATUS-CONFIRMED' });
  patch('ProcurementOrder', { currentStatus: 'STATUS-DRAFT' });
  patch('ProcurementLine', { procurementLineOf: ids.ProcurementOrder, purchasesItem: ids.MaterialSpec, amountFor: ids.ProcurementOrder, quantity: 8, unitCode: 'each', currency: 'CNY', unitPrice: 100, amount: 800, currentStatus: 'STATUS-DRAFT' });
  patch('QuoteLine', { quoteLineOf: ids.Quote, quantity: 1, unitCode: '项', currency: 'CNY' });
  patch('ContractObligation', { obligationOf: ids.Contract, quantity: 8, unitCode: '项', acceptanceCriteria: '交付8项约定功能及对应验证材料。' });
  patch('Deliverable', { deliverableOf: 'PRJ-A', aboutEntity: ids.ContractObligation, quantity: 8, unitCode: '项' });

  const demands = [
    ['REQ-018', '评审结论与变更影响分析', 'STATUS-REVIEW', 1, '将评审意见沉淀为决策记录，需求变更时自动定位受影响的任务、版本与用例。'],
    ['REQ-019', '项目里程碑偏差预警', 'STATUS-DRAFT', 2, '结合任务进度和验收状态识别里程碑延期风险。'],
    ['REQ-020', '员工日报自动关联工作对象', 'STATUS-APPROVED', 2, '日报直接关联已分配任务，减少重复填写并汇总项目投入。'],
    ['REQ-021', '产品版本发布证据清单', 'STATUS-REVIEW', 1, '按需求基线核对测试、缺陷和审批证据，为版本发布提供依据。'],
    ['REQ-022', '知识产权办理期限提醒', 'STATUS-DRAFT', 3, '关联申请事项、材料版本、审查通知与费用，跟踪办理期限。'],
  ];
  for (const [id, nameZh, currentStatus, priorityRank, description] of demands) add('Requirement', id, { nameZh, currentStatus, priorityRank, description, acceptanceCriteria: description, targetsVersion: [] });
  add('Project', 'PRJ-B', { nameZh: '智能知识服务平台建设', ownedBy: 'PERSON-MANAGER', addressesRequirement: ['REQ-022'], description: '建设研发知识与知识产权管理能力。', plannedEnd: '2026-12-15' });
  add('Project', 'PRJ-C', { nameZh: '研发质量管理提升', ownedBy: 'PERSON-LI', addressesRequirement: ['REQ-021'], description: '完善验证证据、缺陷闭环和交付质量管理。', plannedEnd: '2026-12-05' });
  const tasks = [
    ['TASK-032', '修复跨版本证据筛选', 'PERSON-CHEN', 'STATUS-ACTIVE', 'REQ-017'],
    ['TASK-033', '完成历史修订回归验证', 'PERSON-LI', 'STATUS-BLOCKED', 'REQ-017'],
    ['TASK-034', '完善需求评审流程', 'PERSON-ZHOU', 'STATUS-ACTIVE', 'REQ-018'],
    ['TASK-035', '梳理日报关联字段', 'PERSON-ZHOU', 'STATUS-DRAFT', 'REQ-020'],
    ['TASK-036', '核对发布证据清单', 'PERSON-LI', 'STATUS-ACTIVE', 'REQ-021'],
  ];
  for (const [id, nameZh, ownedBy, currentStatus, requirement] of tasks) {
    const task = add('Task', id, { nameZh, ownedBy, currentStatus, addressesRequirement: [requirement], plannedStart: '2026-11-11', plannedEnd: '2026-11-18', description: `围绕“${nameZh}”完成实施与核对，并保留工作依据。` });
    delete task.data.actualEnd;
    delete task.data.actualStart;
    delete task.data.produces;
  }
  for (const [id, nameZh, person, task, hours, description] of [
    ['LOG-LI-1110', '李晨·11月10日研发日报', 'PERSON-LI', 'TASK-033', 7, '完成需求证据定位验证；发现跨版本筛选缺陷，已关联研发任务跟进。'],
    ['LOG-ZHOU-1110', '周宁·11月10日研发日报', 'PERSON-ZHOU', 'TASK-034', 6, '完成需求评审字段梳理，组织版本范围确认；待项目经理审核评审流程。'],
    ['LOG-CHEN-1109', '陈昱·11月9日研发日报', 'PERSON-CHEN', 'TASK-031', 7.5, '完成关联查询与权限过滤实现，准备集成环境验证。'],
  ]) add('WorkLog', id, { nameZh, workAssignee: person, ownedBy: person, workFor: task, effortValue: hours, description, reportedDate: id.endsWith('1109') ? '2026-11-09' : '2026-11-10' });
  return records;
}
