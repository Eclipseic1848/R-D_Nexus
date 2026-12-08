import { validCalendarDate } from '../../shared/time/time.mjs';

// 处理记录只采用业务动作的固定名称；用户原话、查询参数和查询结果留在原有业务范围内。
const toolActions = {
  read_my_inbox: '查看你的待办事项和截止时间',
  read_my_work_report: '查看你当天的日报和已填工时',
  read_person_week: '核对当周的工作安排、请假和日报',
  read_staffing_match: '比对任务要求、人员能力和同期排期',
  read_center_staffing: '核对人员的应出勤时间、已有排期和请假',
  read_center_finance: '按期间核对收入、成本和预算',
  read_individual_compensation: '核对指定人员的薪酬记录',
  read_resource_schedule: '查看资源的可用时段和已有预约',
  read_equipment_window: '查看设备预约、容量和校准情况',
  read_customer_evidence: '比对客户反馈、合同和相关需求',
  find_center_records: '在你的职责范围内查找相关业务记录',
  read_center_record: '查看业务详情和上下游记录',
  search_business_records: '查找和问题相关的业务记录',
  read_business_record: '查看业务详情和相关记录',
  search_center_knowledge: '查找适用的已发布知识和原文',
  search_knowledge: '在知识记录和附件中查找原文',
  read_knowledge_source: '打开知识原文，核对引用段落',
  read_application_followup: '核对申报进度、办理回执和待答复事项',
  read_test_request_progress: '核对提测材料和用例执行结果',
  read_managed_project_cost: '按项目核对已确认成本和预算',
  read_business_check: '查看本次业务核对的明细和依据',
  read_review_record: '查看本次核对所引用的业务记录',
  read_indicator_period: '查看所选期间的指标、目标和统计口径',
  read_indicator_source: '回查指标计算使用的原始记录',
  find_indicator_periods: '查找可用的统计期间',
  read_project_progress: '核对项目任务、阻塞事项和里程碑',
  read_requirement_sources: '查看需求原话、材料和出处',
  read_requirement_source: '查看编排计划所用的需求依据',
  read_project_source: '查看编排计划所用的项目资料',
  read_version_evidence: '查看对照版本的资料和测试依据',
  read_learning_source: '回查已确认需求中的原话和材料段落',
  read_project_weekly_facts: '查找本周项目进展及对应记录',
  find_business_entry: '查找这项业务的办理入口',
  load_skill: '查看已发布的办理方法',
};

export function toolProgress(name, args) {
  if (name === 'read_center_staffing' && args?.personId) return '正在核对这位同事的排期和关联项目';
  return Object.hasOwn(toolActions, name) ? '正在' + toolActions[name] : '正在查询相关业务资料';
}

const modelActions = {
  wence: '梳理要核对的业务问题',
  workbench: '梳理问题和可办理的事项',
  'workbench-memory-intent': '区分这次的要求和今后要沿用的做法',
  'workbench-document-layout': '按你的写作要求安排标题和栏目',
  'workbench-compose': '根据你的材料起草文稿',
  'knowledge-search': '梳理要查找的知识和资料',
  'requirement-analysis': '按需求原话梳理目标和验收条件',
  'analysis-learning': '从已确认的需求中整理知识和办理方法',
  'analysis-learning-review': '结合需求原文调整知识草稿',
  'project-planning': '整理计划任务和里程碑',
  'product-version-planning': '梳理版本范围和待办事项',
  'project-execution': '分析项目进展和阻塞原因',
  'requirement-change-impact': '比对需求修订，梳理变更影响',
  'requirement-change-impact-review': '结合核对结果处理你对变更影响的补充',
  'test-design': '根据验收条件拟订测试用例',
  'test-design-review': '结合你的意见和验收条件复核测试用例',
  'test-design-coverage': '逐项检查用例是否覆盖验收条件',
  'inspection-rectification': '根据巡检发现拟订整改与复验事项',
  'inspection-rectify-review': '结合巡检依据复核整改和复验事项',
  'daily-worklog': '根据填报的事实整理日报正文',
  'employee-work-report': '从你的工作描述中整理填报条目',
  'project-weekly-review': '根据本周项目记录整理周报',
  'indicator-inquiry': '梳理指标和需要核对的统计期间',
  'application-follow-up': '根据申报记录整理后续办理事项',
  'governance-review': '根据核对结果起草治理说明',
  'quote-preparation': '根据报价资料整理报价说明',
  'business-discussion': '根据本次业务核对结果梳理答复',
};

export function modelProgress(assistantId) {
  return Object.hasOwn(modelActions, assistantId) ? '正在' + modelActions[assistantId] : '正在梳理你的问题';
}

const checkedActions = {
  'requirement.draft': '已把需求描述和验收条件整理成草稿',
  'project.tasks': '已把填写的任务整理成项目任务草稿',
  'daily.compose': '已把工作进展和工时整理成日报草稿',
  'version.check': '已核对关联需求、测试结果和发布条件',
  'requirement.impact': '已查找需求和修订的上下游记录',
  'ops.brief': '已汇总本月指标和项目概况',
  'application.deadlines': '已核对在办申报和办理期限',
  'cost.period': '已按所选期间核对预算和已确认成本',
  'contract.quote-diff': '已查找可用于比对的合同和报价',
  'delivery.check': '已核对交付批次、合同义务和签收依据',
  'cost.check': '已核对投入成本和计算依据',
};

export function checkedProgress(capability) {
  return Object.hasOwn(checkedActions, capability) ? checkedActions[capability] : undefined;
}

const completedSteps = new Map([
  ['核对角色与业务范围', '已核对你的岗位和办理范围'],
  ['读取当前业务记录', '已查看本次办理使用的业务记录'],
  ['按填写内容整理业务草稿', '已按填写的内容整理草稿'],
  ['汇总记录与引用出处', '已汇总业务记录和出处'],
  ['已整理日报正文', '已整理日报正文'],
]);

// 在来源可见性检查之后调用。旧数据没有逐步时间，只呈现原回复留下的业务回执。
export function withRecordedProgress(message, kind) {
  if (message.role !== 'assistant') return message;
  const recorded = message.replyMeta?.trace || message.trace || [];
  const trace = [...recorded];
  if (!trace.length) {
    for (const step of message.steps || []) {
      const text = step?.status === 'completed' && completedSteps.get(step.label);
      if (text) trace.push({ message: text });
    }
    if (kind === 'wence') {
      const period = message.staffingPeriod;
      const periodReceipt = validCalendarDate(period?.from) && validCalendarDate(period.through) && period.from <= period.through
        ? `已核对 ${period.from} 至 ${period.through} 的人员排期` : '';
      const receipt = [periodReceipt, message.compensation === true && '已查询指定人员的薪酬记录'].filter(Boolean).join('，');
      if (receipt) trace.push({ message: receipt });
    }
    if (kind === 'knowledge.search' && message.knowledgeCitations?.some(source => source?.recordId && source.location && source.excerpt))
      trace.push({ message: '已核对答复引用的知识原文' });
  }
  const proposal = message.proposal;
  let outcome;
  if (proposal?.status === 'applied' && proposal.recordIds?.length) {
    outcome = '经办人随后确认并保存了办理结果';
  } else if (proposal?.status === 'cancelled' && proposal.replacement?.proposalId) {
    outcome = '这份草稿随后被新草稿替换';
  } else if (proposal?.status === 'cancelled' && message.steps?.some(step => step?.status === 'cancelled' && step.label === '已取消本次保存')) {
    outcome = '经办人随后取消了本次保存';
  }
  if (outcome && trace.at(-1)?.message !== outcome) trace.push({ message: outcome });
  if (trace.length === recorded.length) return message;
  return message.replyMeta ? { ...message, replyMeta: { ...message.replyMeta, trace } } : { ...message, trace };
}
