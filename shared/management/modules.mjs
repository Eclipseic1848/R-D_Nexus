const tab = (id, label, types, createType, columns = ['nameZh', 'ownedBy', 'currentStatus', 'plannedEnd']) => ({ id, label, types, createType, columns });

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

export const workModule = { label: '工作填报', tabs: [{ id: 'logs', label: '工作日报', types: ['WorkLog'], createType: 'WorkLog', columns: ['workFor', 'reportedDate', 'effortValue', 'effortUnit'] }, { id: 'allocations', label: '工作安排', types: ['WorkAllocation'], createType: 'WorkAllocation', columns: ['workAssignee', 'workFor', 'effortValue', 'effortUnit', 'effectiveFrom', 'effectiveTo'] }] };
