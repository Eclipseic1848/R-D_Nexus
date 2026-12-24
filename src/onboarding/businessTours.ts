import { assistantPurposes } from '../assistants/assistant-purpose.js';
import type { TourContext, TourStep } from './types.ts';

const step = (target: string, title: string, body: string): TourStep => ({ target, title, body });

const listTopics: Record<string, string> = {
  D01: '先找到人员或组织，再核对所属部门和工作安排。',
  D02: '从客户反馈和需求开始，沿修订、变更追到最新要求。',
  D03: '从产品找到具体版本，再核对模块、配置基线或版本使用情况。',
  D04: '从项目找到任务、里程碑和交付记录，按负责人跟进进度。',
  D05: '从计划和提测找到用例与执行记录，核对结果后再查看评审或发布。',
  D06: '从资源、预约或订单找到对应记录，核对占用时段或采购明细。',
  D07: '在对应分类查文档、申报和审查材料，先核对版本或办理期限。',
  D08: '按商机、报价、合同或工单找记录，核对关联客户和负责人。',
  D09: '先分清预算、实际成本或分摊，再按项目、期间和币种核对数字。',
  D10: '从目标找到关键结果、指标定义与观测，核对统计对象和期间。',
  D11: '按来源、授权、业务动作或状态找记录，沿引用回查原始依据。',
  work: '按日期查日报；要核对某项工作的安排，可切换到对应分类。',
};

const purposeText = (key: string) => Object.hasOwn(assistantPurposes, key)
  ? assistantPurposes[key as keyof typeof assistantPurposes] : undefined;

const exportList = step('[data-tour="list-export"]', '导出筛选结果', '点「导出」下载 CSV，包含当前分类下符合筛选条件、你有权查看的全部记录。');

const sidebarSteps = [
  step('[data-tour="sidebar-shortcuts"]', '进入日常工作', '我的工作台、我的待办和工作填报固定在顶部。电脑上点主导航顶部的按钮可以收起或展开导航，指向图标可查看名称。'),
  step('[data-tour="sidebar-delivery"]', '按业务分组找功能', '点分组名称展开或收起菜单。需求、项目和测试都在「研发交付」里；打开业务页面后，所在分组会自动展开。'),
  step('[data-tour="sidebar-account"]', '打开我的账户', '点底部的账户入口，查看我的记忆、修改密码或退出登录。'),
  step('.mobile-menu', '从导航进入业务', '点这里打开菜单。顶部可直接进入工作台、待办和工作填报；点分组名称查找业务，底部账户里可以查看我的记忆或修改密码。'),
];

function listSteps(domain: string, context: TourContext, scope?: ParentNode): TourStep[] {
  const create = '.management-buttons .create-menu > button[data-create-type]';
  const buttons = scope?.querySelectorAll<HTMLButtonElement>('.management-buttons button[data-assistant-purpose]') ?? [];
  // 工具栏已经按岗位、当前分类和业务数据筛选过可用的助手。
  const actions = Array.from(buttons).flatMap(button => {
    const key = button.dataset.assistantPurpose || '';
    const body = purposeText(key);
    const label = button.textContent?.trim();
    return body && label ? [step('.management-buttons [data-assistant-purpose="' + key + '"]', label, body)] : [];
  });
  return [
    step('.management-tabs [aria-selected="true"]', context.title, listTopics[domain]),
    ...(context.pageKey === 'D02/requirements' ? sidebarSteps : []),
    step('.management-filters .search-input', '先找到要办的记录', '输入名称或编号查找。需要缩小范围时，再用筛选条件选择负责人。'),
    step(create, scope?.querySelector(create)?.textContent?.trim() || '新建业务记录', '从这里开始填写。保存后，可以打开记录继续补充资料。'),
    ...actions,
    exportList,
    step('.management-table .object-name', '打开一条记录', '点名称查看详情，核对这条记录的业务信息和关联对象。'),
    step('.record-assistant-actions', '针对这条记录办理', '这些入口会带上本行记录。先看清对象，再选择要做的事。'),
  ];
}

const selectedDetailTab = '.detail-tabs [aria-selected="true"]';
const panel = '.detail-tabs ~ [role="tabpanel"]:not([hidden])';
const detailSteps: Record<string, TourStep[]> = {
  '业务信息': [
    step('.bd-overview .bd-section-heading h2', '先看这条记录', '这里汇总了这项业务的主要信息。带链接的字段可以打开原记录。'),
    step('.heading-actions .detail-agent-button', '请助手处理这条记录', '用上方的业务入口开始，助手会带入当前记录。'),
    step('.bd-actions .bd-action-button:not(:disabled)', '继续办理', '先核对记录和事项说明，确认要执行这个动作后再点按钮。'),
    step('.bd-overview [aria-label="编辑当前业务信息"]', '修改业务信息', '点这里打开编辑表单，核对后保存。'),
  ],
  '关系追溯': [step('.relation-center', '从当前记录追溯', '中心是正在看的记录，周围的对象与它直接相关。'), step('.relation-node', '打开相关业务', '按箭头和关系名称找到要查的对象，再点它查看详情。'), step(panel + ' .panel-title button', '继续查多层关联', '查看三层以内的关联路径和距离。')],
  '统计分析': [step(selectedDetailTab, '核对这条记录的统计', '结合当前记录的关联对象阅读统计结果。'), step(panel + ' .content-panel button', '回查办理历史', '有数值需要解释时，回到历史记录看办理过程。')],
  '全部字段': [step(selectedDetailTab, '查看完整档案', '这里按字段列出当前档案的详细信息。'), step('.property-grid > div', '按字段核对', '字段名下方是该记录的值，星号标出必填字段。')],
  '关联对象': [step(selectedDetailTab, '查看直接关联', '按两端对象和中间的关系，核对这条记录连接了哪些业务。'), step('.relationship-list button', '打开关联对象', '点对象名称打开它的详情，可以再继续向下追溯。')],
  '证据附件': [step(selectedDetailTab, '查找这条记录的证据', '这里集中显示文件和相关依据。'), step('.file-list a[download]', '核对原件', '先核对文件名与上传时间，再下载原件。'), step(panel + ' .panel-title button', '补充证据', '选择当前记录的原始材料，上传成功后会出现在文件列表。')],
  '历史记录': [step(selectedDetailTab, '回查办理经过', '在这里核对谁于何时做了什么，查看办理结果。'), step('.audit-list > div', '阅读一条办理记录', '对照动作、经办人、记录时间和结果核查原委。')],
  '办理操作': [step(selectedDetailTab, '看当前能办的事项', '这里按当前记录的状态列出办理事项和所需条件。'), step('.operation-grid button:not(:disabled)', '开始办理', '先读事项说明。无需补充材料的动作，点击后会直接办理。'), step('.archive-area button', '归档记录', '归档后，常用列表默认收起这条记录；需要查阅时，勾选“包含已归档”。')],
};

const dialog = 'dialog.dialog[open] ';
function modalSteps({ modalKind, actionLabel }: TourContext): TourStep[] {
  switch (modalKind) {
    case 'edit': return [
      step(dialog + 'fieldset.business-form-section legend', '填写业务信息', '从第一组字段开始，带星号的内容需要填写。'),
      step(dialog + '.relation-picker-search', '查找关联对象', '输入对象名称或编号，再勾选本次需要关联的记录。'),
      step(dialog + '.show-fields', '补充高级字段', '需要登记更多信息时，展开查看其余字段。'),
      step(dialog + '.form-footer button[type="submit"]', '核对并保存', '保存前再看一遍必填项和关联对象；取消可返回原页面。'),
    ];
    case 'action': return [
      step(dialog + 'form :is(.field, [data-submit-action])', actionLabel || '办理业务', '核对这次办理的要求，按字段说明补充意见、关联记录或材料。'),
      step(dialog + '[data-submit-action]', '确认提交', '核对本次办理内容，再提交。'),
    ];
    case 'impact': return [
      step(dialog + '.form-intro', '查看关联范围', '从当前对象出发，查看三层以内可以追溯到的业务记录。'),
      step(dialog + '.table-wrap th', '按路径核对', '关系路径说明对象之间如何连接，距离表示中间经过几层。'),
    ];
    case 'archive':
    case 'delete':
    case 'restore': {
      const label = { archive: '归档', delete: '删除', restore: '恢复' }[modalKind];
      const result = { archive: '归档后，可用列表中的“包含已归档”查阅。', delete: '确认后，这条记录会移入回收站。', restore: '确认后，这条记录会回到原业务列表。' }[modalKind];
      return [step(dialog + '.dialog-content > p', '核对要' + label + '的记录', '先核对名称和编号，再决定是否继续。'), step(dialog + '.form-footer button:last-child', '确认' + label, result)];
    }
    default: return [];
  }
}

const pageSteps: Record<string, TourStep[]> = {
  annual: [
    step('.annual-nav', '切换年度业务', '在任务安排、工作日报和业务档案中查阅年度记录，在岗位流程中按当前职责办理。'),
    step('.annual-filters', '查找事项', '按名称查找，点开事项即可核对详情和办理记录。'),
  ],
  'feedback-analysis': [
    step('[data-tour-ready="feedback"] fieldset legend', '选择客户反馈', '可合并多条相关反馈。先核对原话和涉及对象，再勾选本次分析的记录。'),
    step('[data-tour-ready="feedback"] select', '决定需求归属', '选已有需求即可关联；要分析新的需求，保留“从反馈分析新需求”。'),
    step('[data-tour-ready="feedback"] .primary', '带入下一步', '核对选中的反馈后，按按钮显示的动作继续。'),
  ],
  'project-planning': [
    step('.pplan-source h2, .pplan-source-title', '核对计划依据', '先看需求或项目目标、交期和原始资料。'),
    step('.pplan-prompt textarea', '说清任务和交付安排', '写下你想了解的问题，也可以追问某项任务的顺序、预计工时或交付依据。'),
    step('.pplan-draft h2', '核对任务和里程碑', '逐项核对计划建议中的交期与完成标准。有引用时，展开查看原文。'),
    step('[data-tour="project-plan-add-task"]', '调整计划草稿', '可补充任务，也可展开已有任务调整负责人、交期与前置任务。'),
    step('[data-tour="project-plan-confirm"]:enabled', '确认并保存项目计划', '确认后，任务和里程碑将写入承接项目。可以从保存结果打开记录。'),
  ],
  'product-version-planning': [
    step('.pplan-source-title', '核对本次规划的需求', '先读已确认需求和验收条件，再查看对应的产品版本。'),
    step('[aria-label="选择产品版本"] select', '选择产品和版本', '选产品后核对要规划的版本，确保能力对照范围一致。'),
    step('.pplan-prompt textarea', '核对能力差异', '说明准备纳入本版的需求，也可以要求调整某项能力的范围。'),
    step('.pplan [aria-label="已保存的版本范围规划"] h2, .pplan [aria-label="核对版本范围"] h2', '查看版本范围', '逐项核对本版安排、验收条件及引用的依据。'),
  ],
  'project-weekly-review': [
    step('[data-tour-ready="project-week"] input[type="date"]', '先选工作周', '选择要汇报的一周，核对项目在这段时间内的实际进展。'),
    step('[data-tour-ready="project-week"] section summary', '回查本周依据', '展开一条事实，可打开对应任务、里程碑或问题记录。'),
    step('[data-tour-ready="project-week"] form textarea', '整理并核对周报', '根据本周事实整理正文，核对或修改后再保存项目周报。'),
  ],
  'department-weekly-review': [
    step('[data-tour-ready="department-week"] .form-grid', '选工作周和组织', '选要核对的一周和自己管理的组织。'),
    step('.weekly-intake-table thead, .weekly-intake-people h3', '核对每人的计划与日报', '对照计划投入和已填工时，留意跨周安排及待核对事项。'),
    step('[data-tour-ready="department-week"] details summary', '回查工作安排', '展开个人明细，核对对应的工作安排或日报。'),
  ],
  'staffing-match': [
    step('.staffing-match [aria-label="任务与计划"] h2, .sm-receipt h2', '核对人员安排', '从任务和计划投入开始，对照人员的可用时间。'),
    step('.staffing-match [data-assistant-purpose="staffing-match"]', '比较候选人', '填写任务条件后运行匹配，检查候选人的能力和已有安排。'),
    step('.sm-confirm', '确认工作安排', '选定人选后，再核对安排意见并确认。'),
  ],
  'resource-scheduling': [
    step('.resource-scheduling [aria-label="预约安排"] h2, .rs-receipt h2', '先核对要预约的资源', '明确使用人员或工作、需要的数量及使用时段。'),
    step('.rs-fields', '填写时段和数量', '核对开始与结束日期、申请数量、单位和容量。'),
    step('[data-assistant-purpose="resource-scheduling"][type="submit"]', '查询可用时段', '运行核对，查看占用情况。核对结果允许预约时，再填写确认意见。'),
  ],
  'procurement-preparation': [
    step('.pp-fields legend, .procurement-preparation .panel h2', '准备采购申请', '先说明采购用途和项目，再填写本次明细。'),
    step('.pp-line legend', '核对采购标的', '逐项填数量、单位及预算单价，选择标的后可查看库存和询价依据。'),
    step('.pp-actions button[type="submit"]', '保存采购申请', '核对明细、预计小计和采用的询价，再保存。'),
  ],
  'application-preparation': [
    step('.application-preparation [aria-label="申报事项"] h2', '核对本次申报', '先看事项、办理进展和期限，再与申报要求逐项对照。'),
    step('.application-preparation [aria-label="申报要求与材料"] h2', '核对材料', '逐项查看要求、提交的材料及需要补齐的依据。'),
    step('.application-preparation [aria-label="审查与补正"] h2', '跟进补正', '核对主办方的意见和答复期限。'),
    step('.application-preparation [aria-label="申报待办"] h2', '登记下一步', '把仍需办理的事项和意见整理好，核对后保存。'),
  ],
  'quote-preparation': [
    step('[data-tour-ready="quote"] h1', '准备这份报价', '先核对对应商机，再按本次产品、数量和服务范围编制报价。'),
    step('.qp-opportunity select', '关联商机', '选择本次跟进的商机，核对客户和已有依据。'),
    step('.qp-line legend', '逐项核对金额', '每条明细分别核对数量、单价、币种和税口径。'),
    step('.qp-actions button[type="submit"]', '保存报价草稿', '核对有效期、说明及各项合计后保存，随后可回报价详情办理。'),
  ],
  'value-measurement': [
    step('.value-measurement [aria-label="测算依据"] h2', '先核对研发价值的依据', '确认本次核算的对象、计入期间及支撑资料。'),
    step('.value-measurement [aria-label="已保存测算"] h2', '查看已保存的结果', '打开测算明细，核对取值、公式和原始记录。'),
    step('.value-measurement [aria-label="复算研发价值"] h2', '复算本次价值', '核对测算参数后先看预览，再决定是否保存。'),
    step('.value-measurement [aria-label="研发价值确认"] form', '核对归因后确认', '核对使用记录和归因依据，再办理价值确认。'),
  ],
  'indicator-inquiry': [
    step('[data-tour-ready="indicator"] h1', '按业务口径问数', '先确定要比较的指标、对象和时间范围。'),
    step('.iq-filters', '选择统计范围', '选择指标、统计对象和期间，避免拿不同口径的数据直接比较。'),
    step('#indicator-question', '从差异继续追问', '例如“本期实际值与目标相差多少？”可以接着问原因，并打开回答出处核对。'),
  ],
  'governance-review': [
    step('.governance-review [aria-label="核对发现"] h2', '核对原始字段', '先看本条发现涉及的术语、来源字段或映射，再点击关联记录核对。'),
    step('.governance-review #governance-question', '向治理助手提问', '可以问“哪些字段有冲突”，再追问会影响哪条业务记录，并打开回答里的依据。'),
    step('.governance-review [aria-label="影响范围"] h2', '确认影响范围', '查看受影响的对象与页面，核对修改会涉及哪些业务。'),
    step('.governance-review [aria-label="治理核对结论"] textarea', '填写拟修改内容', '说明打算如何调整，并起草本次核对说明。'),
    step('.governance-review [aria-label="治理核对结论"] button[type="submit"]', '保存核对结果', '确认说明与当前字段一致，再保存本次结论。'),
  ],
  recycle: [
    step('.management-panel[data-module="recycle"] .management-toolbar h2', '查看已删除记录', '这里按记录列出删除时间，可以按名称或编号查找。'),
    step('.management-filters .search-input', '查找原记录', '输入名称或编号，核对负责人和删除时间。'),
    exportList,
    step('.management-panel[data-module="recycle"] .row-operations button', '恢复记录', '先核对选中的名称，确认后它会回到原业务列表。'),
  ],
};

export function businessTourSteps(context: TourContext, scope?: ParentNode): TourStep[] {
  if (context.modalKind) return modalSteps(context);
  const [domain] = context.route.split('/');
  if (Object.hasOwn(listTopics, domain)) return listSteps(domain, context, scope);
  if (domain === 'record') return context.recordType ? detailSteps[context.tab || '业务信息'] ?? [] : [];
  if (domain !== 'assistant') return Object.hasOwn(pageSteps, domain) ? pageSteps[domain] : [];
  const purpose = context.capability && purposeText(context.capability);
  return [
    step('[data-tour-ready="assistant"] :is(.aw-modebar b, .aw-composer-heading button, .aw-field > span, .aw-message-input label, .aw-composer-footer, .aw-history-heading > span)', context.title, purpose || '选择这次要核对的业务事项，对照当前记录查看办理依据。'),
    step('.aw-context-card, .aw-settings select', '核对本次范围', '先看业务对象和范围，核对记录名称后再开始。'),
    step('.aw-message-input textarea', '输入问题或调整要求', '写明要核对的事项。收到答复后，可以结合上文继续追问。'),
    step('.aw-composer .aw-send', '开始本次办理', '按下按钮生成本轮结果。收到答复后先核对引用的记录或草稿。'),
    step('.aw-history-heading', '找回这次对话', '选择历史对话的标题回看回复。点「收起」腾出办理空间，点「展开」找回列表。'),
  ];
}
