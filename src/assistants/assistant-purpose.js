import { assistantWorkspaces } from '../management/management.js';

export const assistantPurposes = {
  workbench: '查自己的待办和提醒，也可以聊手头的工作、起草日报或找到办理入口。',
  wence: '沿研发中心的业务关系查人力、经营和交付，核对依据并比较决策方案。',
  'workbench.task': '结合这项任务的技能要求、人员安排和请假情况，讨论谁有时间承接。',
  'workbench.own': '对照本人的任务安排和已填日报，核对本周投入及漏报事项。',
  'workbench.resource': '询问这项资源在指定时段的占用、校准情况和可预约时间。',
  analysis: '把客户原话和附件整理成需求范围、验收条件和待确认的问题。',
  'analysis.resume': '回到这项需求的原对话，结合已有资料继续补充或调整分析。',
  'analysis.learn': '从需求对话和原始资料中提炼可复用的知识和办理方法。',
  'analysis.learn.revise': '按你的意见调整指定的知识段落或办理步骤，并与原稿核对。',
  'feedback-analysis': '带上反馈原话和附件分析新需求，也可以关联已有需求。',
  'feedback.transfer': '把选中反馈的原话和附件带入新的需求分析对话。',
  'requirement.draft': '将客户诉求和验收条件整理成需求草稿，供你核对后保存。',
  'requirement.impact': '从需求或修订查到相关的项目、任务和测试记录。',
  'requirement.change-impact': '比较变更前后的需求，找出受影响的任务、用例和交付事项。',
  'project-planning': '根据已确认的需求和交期拟订任务、里程碑及完成标准。',
  'project-planning.view': '根据已确认的需求生成计划建议，可追问任务顺序、工时和交付依据。',
  'project-planning.goal': '按项目目标和交期拆解任务，结合已有安排核对依赖。',
  'project.tasks': '把要做的工作编排成项目任务草稿，核对后批量建任务。',
  'project.execution': '结合任务进度、日报和里程碑核对风险，拟订跟进措施。',
  'project-weekly-review': '按本周任务、工时和风险整理项目周报，并可回查依据。',
  'weekly.revise': '根据补充的进展或意见调整本周周报，供你与原稿对照。',
  'product-version-planning': '将需求与已有产品能力对照，拟订本版范围和验收条件。',
  'version.scope.view': '查看已拟订的版本范围、能力差异和各项依据。',
  'version.check': '核对版本基线、测试结果、缺陷和审批，找出发布前还缺什么。',
  'test.design': '依据已批准修订的验收条件拟订用例，可补写边界场景或调整预期。',
  'inspection.rectify': '根据巡检发现拟订整改要求和复验步骤，可补充现场情况。',
  'inspection.history': '查看这次巡检的整改建议、复验要求和已安排的任务。',
  'delivery.check': '对照交付批次、合同义务和签收凭据，核对验收缺项。',
  'work-report': '将本人当天的实际工作整理成日报条目，逐条核对任务和工时。',
  'work-report.log': '打开这条日报对应的日期，核对当天已填工作并补充遗漏事项。',
  'work-report.organize': '把填写的工作原文整理为日报条目，供你核对工作归属和工时。',
  'work-report.transfer': '把这段工作原文带入所选日期的日报草稿，保留已有填报条目。',
  'daily.compose': '将这项任务的进展、阻塞和实际工时整理成日报草稿。',
  'daily.history': '回看这项任务以前的日报整理对话和保存结果。',
  'department-weekly-review': '按人员核对本周计划投入、已填工时和仍缺日报的工作安排。',
  'staffing-match': '按任务要求、计划人时和人员可用时间比较候选人。',
  'resource-scheduling': '对照现有预约和校准情况，核对设备在指定时段能否使用。',
  'procurement.prepare': '对照采购需求、现有库存和询价依据准备申请明细。',
  'procurement.inquire': '询问本项采购的库存和报价，回查数量、单价和价格有效期。',
  'application.prepare': '按本次申报要求核对已交材料、回执和待补事项。',
  'application.note': '根据本案材料拟订办理说明，也可以只修改指定的一段。',
  'application.progress': '询问本次申报的进度、期限与待补材料，并回查相应依据。',
  'application.deadlines': '按提交、受理和补正进度，核对申报期限和下一项跟进工作。',
  'knowledge.search': '在可查看的知识和附件中查找答案，可打开引用的原文。',
  'quote.prepare': '根据商机、产品、数量和价格依据拟订报价草稿。',
  'quote.adjust': '打开这份报价草稿，核对明细、有效期和报价说明。',
  'quote.note': '根据本单的报价明细拟订说明，也可以按意见调整已有说明。',
  'contract.quote-diff': '逐项比较合同与报价的数量、价格、服务期限及约定。',
  'cost.check': '核对项目投入与预算的依据，找出成本记录中的差异和缺项。',
  'cost.period': '按项目、期间和币种核对已确认成本，查看预算差额的来源。',
  'value.measure': '根据价格差或工效变化测算研发价值，并核对所用数据和依据。',
  'value.measure.view': '查看已确认的研发价值测算结果、所用数值及归因依据。',
  'value.inquire': '询问当前测算采用的数值、口径、算式和依据。',
  'indicator-inquiry': '按统计对象和期间查询指标实际值、目标及其原始记录。',
  'ops.brief': '结合当月指标、目标和项目情况整理经营简报，可追问变化原因。',
  'governance.review': '核对术语或字段映射的差异，查看受影响的记录和原始字段。',
  'governance.inquire': '追问这条治理发现的原因、涉及字段和出处。',
  'governance.import': '核对所选导入行的原字段、映射目标和可能的冲突。',
  'governance.note': '根据原字段和拟修改内容起草核对说明，也可以按意见局部修改。',
};

const routePurposes = new Map([
  ...assistantWorkspaces.map(entry => [entry.path.replace(/\/$/u, ''), entry.capability]),
  ['workbench/task', 'workbench.task'], ['workbench/resource', 'workbench.resource'], ['work-report/log', 'work-report.log'],
  ['procurement-preparation', 'procurement.prepare'], ['application-preparation', 'application.prepare'],
  ['quote-preparation', 'quote.prepare'], ['quote-preparation/quote', 'quote.adjust'],
  ['governance-review', 'governance.review'], ['value-measurement', 'value.measure'],
]);

export function assistantPurposeProps(key) {
  if (typeof key !== 'string') return {};
  const [page, part] = key.split('?')[0].split('/');
  const purpose = Object.hasOwn(assistantPurposes, key) ? key
    : routePurposes.get(page + '/' + part) || routePurposes.get(page) || page;
  return Object.hasOwn(assistantPurposes, purpose)
    ? { 'data-assistant-purpose': purpose, 'aria-describedby': 'assistant-purpose-' + purpose } : {};
}
