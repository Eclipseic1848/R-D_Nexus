import type { TourContext, TourStep } from './types.ts';

function step(target: string, title: string, body: string): TourStep {
  return { target, title, body };
}

const conversationHistory = step('.conversation-history summary', '接着上次聊', '点标题继续追问，点右侧垃圾桶删除对话。点「收起」隐藏列表，点「展开」再次查看。');
const knowledgeText = step('.knowledge-detail .panel-title', '核对来源和版本', '这里显示资料名称、状态和版本。引用结论前，先核对适用范围，再向下看原文。');
const knowledgeAsk = step('.knowledge-detail [data-assistant-purpose="knowledge.search"]', '围绕这份资料提问', '点「查这份资料」，可以请助手寻找原文并标出出处。');
const accountScope = step('#account-management-org', '指定管理范围', '选择这个账户负责的组织，下面会显示管理范围。');
const accountRole = step('#account-role', '核对账户角色', '按岗位选择角色，角色决定这个账户可以办理哪些事项。');

export function platformTourSteps({ pageKey, role }: TourContext): TourStep[] {
  switch (pageKey) {
    case 'workbench':
    case 'workbench/own':
    case 'workbench/resource':
    case 'workbench/staffing': {
      const intro = {
        workbench: '可以问“我今天先办什么”，也可以点待办事项直接办理。',
        'workbench/own': '围绕当前任务核对计划、实际投入和待填日报。',
        'workbench/resource': '查看这台设备的预约、校准和可用时段。',
        'workbench/staffing': '查看这项任务适合安排给谁，再追问排期和已有占用。',
      }[pageKey];
      return [
        step('#workbench-assistant-heading', '从手头工作开始', intro),
        step('.workbench-composer textarea', '告诉工作助手你想办什么', '输入问题后按 Enter 发送，Shift + Enter 换行。回答里的业务链接可以打开原记录。'),
        step('.workbench-inbox-link', '查看全部待办', '这里可以看到完整清单，打开一项即可核对期限和下一步。'),
        conversationHistory,
      ];
    }
    case 'inbox':
      return [
        step('.list-panel .list-tabs', '找到轮到你办理的事项', '选择一种业务类型，集中处理同类待办。'),
        step('.list-panel .filterbar', '缩小待办范围', '输入名称或编号，也可以按状态和负责人筛选。'),
        step('.inbox-table tbody .text-button', '打开下一步', '行末按钮会带你到这条记录对应的办理位置。'),
      ];
    case 'search':
      return [
        step('.list-panel .search-input', '搜索业务对象', '输入记录名称、编号或业务描述中的关键词。'),
        step('.list-panel .archive-filter', '查历史档案', '查找已经归档的记录时，勾选「包含已归档」，再用对象类型或负责人收窄结果。'),
        step('.search-table .object-name', '回到原记录', '点结果中的名称，可以核对详情、关联对象和办理记录。'),
      ];
    case 'home':
      return [
        step('.home-metrics', '查看业务数量', '点待办、需求、项目或产品版本的数字，进入对应清单。'),
        step('.journey-strip', '按业务阶段查看进展', '依次核对需求确认、实施任务、验证验收和版本发布。'),
        step('.heading-actions [data-assistant-purpose="indicator-inquiry"]', '向经营问数提问', '按项目或统计期间提问，再从回答查看指标依据。'),
      ];
    case 'wence':
      return [
        step('.wence-examples', '从你的岗位问题开始', '点一个与你职责有关的示例，问题会放进输入框。可以改好再发送。'),
        step('#wence-question', '带着业务范围追问', '写明要看的业务和时间，再问原因、影响或下一步。'),
        step('.wence-turn [aria-label="业务依据"]', '打开回答的依据', '点一条业务依据，核对原来的记录和材料。'),
        conversationHistory,
      ];
    case 'wence/evidence':
      return [
        step('.wence-evidence h2', '核对这条业务依据', '确认记录名称，再对照原字段和问策引用的内容。'),
        step('.wence-evidence .bd-fields', '查看业务字段', '这里列出原记录中可核对的内容。'),
        step('.wence-evidence .back-link', '带着依据继续问', '点「返回对话」回到原会话，接着问这条依据对结论有什么影响。'),
      ];
    case 'skill-center':
      return [
        step('[data-tour="skill-center-views"]', '打开你的收藏和办理记录', '在技能广场查找方法，点「我的技能」查看收藏和近期使用，回到对应的对话。'),
        step('[data-tour="skill-center-search"]', '查找办理方法', '按名称或适用场景搜索已发布的方法。'),
        step('[data-tour="skill-center-assistant"]', '筛选适用助手', '选择当前负责办理的助手，再查看对应方法。'),
        step('[data-tour="skill-center-star"]', '管理常用方法', '点「收藏并启用」可让适用助手选用。可以从「我的技能」取消。'),
        step('[data-tour="skill-center-use"]', '选用已收藏的方法', '从卡片打开助手时，这项方法会用于你发送的这一轮。'),
        step('[data-tour="skill-center-maintenance"]', '办理方法维护', '从维护管理查看当前岗位可办理的技能事项。'),
      ];
    case 'skill-center/mine':
      return [
        step('[data-tour="skill-center-search"]', '查找已收藏的方法', '按名称或适用场景查找自己收藏的方法。'),
        step('[data-tour="skill-center-recent"]', '回到实际使用的回复', '点一条使用记录，核对当时采用的版本。'),
      ];
    case 'skill-center/manage':
      return [
        step('[data-tour="skill-center-drafts"]', '处理退回草稿', '先看退回原因，修改原稿并重新送审。'),
        step('[data-tour="skill-center-import"]', '导入办理方法', '核对文件内容、来源和版本后保存草稿。'),
        step('[data-tour="skill-review-views"]', '找到待审核稿件', '打开待审稿，核对本次修订和有权查看的来源需求，再决定发布或退回。'),
        step('[data-tour="skill-manage-release"]', '核对已发布的版本', '从这里查运行状态，确认新版本是否已经可用。'),
      ];
    case 'knowledge-library':
      return [
        step('[aria-label="筛选版本"]', '先选资料范围', '平时查当前生效知识；要找业务参考资料或旧版说明，可以在这里切换。'),
        step('[aria-label="搜索知识"]', '按原文找资料', '输入标题或正文关键词，点匹配的条目查看原文。'),
        step('.knowledge-library .heading-actions [data-assistant-purpose="knowledge.search"]', '直接问知识助手', '用业务问题搜索本人可见的资料，再点出处核对。'),
        step('.knowledge-library .heading-actions .primary', '起草一份知识', '写下团队要复用的做法，并选择适用范围。'),
      ];
    case 'knowledge-library/editor':
      return [
        step('.knowledge-editor input', '给资料命名', '标题写清适用事项，便于同事按业务名称搜索。'),
        step('.knowledge-editor textarea', '写下可复用的原文', '交代适用条件、操作步骤和该核对的材料。'),
        step('[data-tour="knowledge-scope"]', '选择适用范围', '核对这份资料由哪个部门或中心使用。'),
        step('.knowledge-editor [type="submit"]', '保存草稿', '保存后可以继续修改，准备好时再提交发布确认。'),
      ];
    case 'knowledge-library/detail':
      return [
        knowledgeText,
        step('.knowledge-detail .knowledge-passage', '核对资料原文', '从引用片段回查上下文，确认这段内容适合当前业务。'),
        knowledgeAsk,
        step('[data-tour="knowledge-feedback"]', '反馈条款', '发现条款有遗漏时，可说明原文位置和建议，由知识负责人复审。'),
        step('[data-tour="knowledge-revise"]', '起草修订', '现行知识需要调整时，从此版本开始修订。'),
      ];
    case 'knowledge-library/draft':
      return [
        knowledgeText,
        step('[data-tour="knowledge-upload"]', '上传知识原件', '上传 PDF 或 Word，核对解析结果后再提交。'),
        step('.knowledge-detail .knowledge-passage', '复核草稿正文', '逐段核对操作步骤、适用范围和引用的材料。'),
        step('[data-tour="knowledge-submit"]', '提交发布确认', '核实正文和附件后，交给有发布权限的负责人确认。'),
      ];
    case 'knowledge-library/review':
      return [
        knowledgeText,
        step('.knowledge-detail .knowledge-passage', '审阅待发布资料', '对照适用范围检查正文和附件，确认同事能够据此办理。'),
        step('[data-tour="knowledge-publish"]', '确认这个版本生效', '确认发布后，新版本会在选定范围内生效。需要调整时可退回草稿。'),
      ];
    case 'personal-memory':
      return [
        step('#personal-memory-heading', '查看助手记住的个人偏好', '这里列出以后对话会沿用的偏好，例如汇报顺序或常用表达。'),
        step('.memory-settings > .button-row button', '告诉助手你的偏好', '去工作台说出希望以后沿用的做法。'),
        step('.memory-entry-row .inline-links', '更新一条偏好', '用「更正」调整内容，或用「忘掉」移除这条记忆。'),
      ];
    case 'personal-memory/edit':
      return [
        step('.memory-entry textarea', '更正偏好内容', '把这条记忆改成以后希望助手遵循的具体要求。'),
        step('.memory-entry [type="submit"]', '保存这条更正', '保存后，后续对话会采用新内容。'),
      ];
    case 'model-settings':
      return [
        step('.model-current', '查看当前模型', '所有助手共用此处的默认模型。切换后，正在生成的答复会继续完成。'),
        step('.model-options', '设置模型服务', '填写或更换 API Key 后，选择型号并测试连接。留空会保留已配置的密钥。'),
        step('.model-actions', '保存配置', '选中默认服务后保存。测试连接只验证所选服务，不会切换当前模型。'),
      ];
    case 'feedback-admin':
      return [
        step('.feedback-filters label:first-child', '筛选回复评价', '先选点赞或点踩，查看对应的助手回复反馈。'),
        step('.feedback-filters label:nth-child(2)', '只看待处理反馈', '按处理状态筛选，优先复核还没有处理的反馈。'),
        step('.feedback-entry', '查看一条反馈', '查看这次提问、原回复和用户留下的原因。'),
      ];
    case 'feedback-admin/detail':
      return [
        step('.feedback-context dl', '对照原问和原答', '结合用户提问、助手回复和评价原因核对问题。'),
        step('.feedback-context button', '标为已处理', '完成处理后点此更新状态。'),
      ];
    case 'accounts':
      return [
        step('.account-permissions summary', '了解角色与授权范围', '展开对照各角色能办理的事务和可见范围。'),
        step('.account-search', '按人查账户', '输入姓名、账号或角色，找到要查看的账户。'),
        step('[data-tour="account-edit"]', '核对已有账户', '找到对应人员后，点这一行的「编辑」查看姓名、角色和授权期限。'),
        step('.account-form input[autocomplete="username"]', '填写新账号和姓名', '按姓名拼音填写登录名，再填写员工姓名。账号支持字母、数字、点、横线和下划线。'),
        accountRole,
        step('#account-person', '关联人员档案', '选中与账号对应的员工。还没有档案时，可以在下方新建人员。'),
        accountScope,
        step('.account-form input[autocomplete="new-password"]', '设置初始密码', '填写至少 10 个字符的初始密码。限期授权时再填写截止时间。'),
        step('.account-form [type="submit"]', '创建账户', '核对人员、岗位授权和有效期，再创建账户。'),
      ];
    case 'accounts/edit':
      return [
        step('.account-form h3', '核对正在修改的账户', '先确认正在编辑的账号和人员档案。'),
        step('#account-name', '核对账户显示姓名', '这里的姓名会显示在工作区。需要更正时，填写正确姓名。'),
        accountRole,
        accountScope,
        step('.account-form input[type="datetime-local"]', '设置授权截止时间', '需要限期授权时，选择日期和时间。'),
        step('.account-form [type="submit"]', '保存账户修改', '核对后点「保存授权」。点「取消编辑」可放弃本次修改。'),
      ];
    case 'accounts/disable':
      return [
        step('#disable-account-title', '核对停用对象', '先确认姓名和账号，停用后这个账号会退出系统。'),
        step('.dialog .danger-button', '决定是否停用', '确认需要停用时再点此按钮。点「取消」返回账户列表。'),
      ];
    case 'data':
      return [
        ...(role === 'admin' ? [
          step('[data-tour="roster-preview"]', '核对人员名册', '打开「预览人员名册」，按工号比对 Excel 里的人员和平台档案。'),
          step('.platform-data-layout input[accept=".xlsx"]', '选择要导入的业务文件', '选择业务对象类型和 Excel 文件，或在下方载入 JSON。'),
          step('.button-row:has(> [data-tour="check-import"])', '先检查导入文件', '查看重复、变更和校验问题，再决定哪些记录可以入库。'),
        ] : []),
        step('.data-sidebar [data-assistant-purpose="governance.review"]', '核对治理影响', '查看术语或字段映射有哪些差异，再沿关联记录核对原始字段。'),
        step('[data-tour="export"]', '导出可见业务档案', '下载当前账号有权查看的 JSON 档案。'),
        step('[data-tour="template"]', '获取业务模板', '选择对象类型，再下载相应格式的模板查看字段要求。'),
      ];
    case 'data/preview':
      return [
        step('.import-result .model-summary', '看本次预检结果', '分别核对候选新增、重复记录和校验问题。'),
        step('.import-result select', '核对具体一行', '选择待核对记录，再打开治理影响查看该行依据。'),
        step('.import-result input[aria-label="选择全部候选记录"]', '挑选要导入的记录', '只勾选核对过的候选项，核准数量后再执行导入。'),
      ];
    case 'data/row-review':
      return [
        step('.governance-import-review [aria-label="核对发现"] .panel-title', '核对所选行的差异', '检查字段和关联记录，确认差异来自当前文件的这一行。'),
        step('.governance-import-review #governance-question', '追问治理影响', '可以问哪些业务受到影响，或追问一条差异的来源。'),
        step('.governance-import-review .back-link', '回到导入预检', '回到本次文件，继续检查其他行和候选记录。'),
      ];
    case 'data/roster':
      return [
        step('input[type="file"][accept=".xlsx"]', '选择人员名册', '使用含工号、姓名、部门和现职的 Excel，系统按工号比对。'),
        step('form .button-row', '预览名册差异', '点击后查看每行和平台档案的差异。'),
      ];
    case 'data/roster/results':
      return [
        step('[aria-label="名册核对结果"]', '按差异类型筛选', '点「有变化」或「有歧义」，先看需要核查的人员。'),
        step('[aria-label="人员名册差异"] thead', '对照原工作表', '按工作表行和工号核对姓名、部门、现职。点已匹配的姓名可回查人员档案。'),
      ];
    case 'audit':
      return [
        step('input[aria-label="搜索审计记录"]', '查一次办理操作', '输入操作人、业务对象或办理说明中的关键词。'),
        step('select[aria-label="筛选操作结果"]', '定位要核对的结果', '结合操作类型和结果筛选，随后核对记录里的时间和说明。'),
        step('.table-wrap tbody .text-button', '打开关联档案', '有可查的业务对象时，点名称回到对应的记录。'),
      ];
    case 'analysis':
      return [
        step('[data-tour="analysis-skill"]', '选择本轮的办理方法', '默认由助手从你的收藏中自动选用。也可手动指定一项，或选「本轮不用技能」。'),
        step('[data-tour="analysis-skill-find"]', '找这位助手适用的技能', '打开广场查找和收藏，返回后继续编辑原来的文字和附件。'),
        step('.rna-composer textarea', '从客户原话开始', '贴入原始需求；已有需求文档时，可在下方上传再一起发送。'),
        step('.rna-assessment h2', '核对当前评估', '这里随对话更新需求范围、投入和验收条件，遇到疑点可以继续追问。'),
        step('.rna-requirement-heading button', '修改并确认需求', '先核对原文和估算依据，确认后才保存到需求池。'),
        step('.aln-open', '提炼可复用的做法', '从已确认的需求和客户原文生成知识草稿，再核对适用范围。'),
        step('.rna-history summary', '继续以前的分析', '选择历史对话，接着补充材料或追问。收起列表可以给对话腾出空间。'),
      ];
    case 'analysis/learning/start':
      return [
        step('.aln-choose select', '选择要提炼的来源需求', '选择本次对话已经确认的需求，助手会结合客户原话和上传资料整理草稿。'),
        step('.aln-choose [data-assistant-purpose="analysis.learn"]', '提炼知识和办理方法', '点「生成草稿」后，分别核对可复用的知识和具体办理步骤。'),
        step('.aln-published [data-assistant-purpose="analysis.learn.revise"]', '基于已发布版本修订', '需要更新已发布的做法时，从目标版本开始修改。'),
      ];
    case 'analysis/learning/draft':
      return [
        step('.aln-review section[aria-label="知识"] h3', '检查知识草稿', '核对可复用内容和适用范围，也可以直接改写。'),
        step('.aln-review .aln-evidence blockquote button', '对照引用原文', '点来源名称可读原文，核对这条做法是否有依据。'),
        step('#learning-instruction', '提出修改意见', '写明哪一条要改、哪些内容要保留，再点「发送意见」。'),
        step('.aln-footer [type="submit"]', '确认发布的内容', '核对知识、办理步骤和关键词后再发布。有权查看来源需求的同事可以使用。'),
      ];
    case 'analysis/learning/revision':
      return [
        step('.aln-review [role="status"] .assistant-reply-body', '核对这次修改', '根据助手的说明，对照修改后的知识和办理步骤。'),
        step('.aln-review [role="status"] button', '撤销本次修改', '如果改动偏离了原意，可以撤销本轮修改。'),
        step('#learning-instruction', '继续调整草稿', '写下下一条意见，或展开下面的修改记录回查。'),
      ];
    case 'analysis/learning/source':
      return [
        step('.aln-evidence[aria-label="依据原文"] h3', '核对出处和位置', '先看来源名称和原文位置，再对照草稿里的引用。'),
        step('.aln-evidence[aria-label="依据原文"] p', '阅读原文', '这里保留对话或附件中的原文，可以核对引用是否完整。'),
        step('.aln-evidence[aria-label="依据原文"] a', '打开附件原件', '需要检查原文件时，点这里下载对应材料。'),
      ];
    case 'analysis/confirm':
      return [
        step('.rna-review-fields input', '核对需求名称', '逐项修订客户的需求和验收条件。'),
        step('.rna-review-fields textarea', '确认结论与依据', '修改投入估算时，一并填写计算方式或材料出处。'),
        step('.rna-review-footer button[type="submit"]', '确认保存', '核对无误后保存到需求池；仍需讨论时返回评估。'),
      ];
    case 'work-report':
      return [
        step('#work-report-date', '选择实际工作日期', '先核对填报日期，再整理当天的工作。'),
        step('#work-report-original', '写下今天做了什么', '用自己的话记录工作，点「整理工作原文」可生成候选条目。'),
        step('.work-report-list-heading', '核对填报条目', '补上关联工作和实际人时，必要时手动添加一项。'),
        step('.work-report-actions', '保存或提交', '资料未齐先留草稿；核对完毕后，提交齐备条目。'),
      ];
    case 'work-report/conflict':
      return [
        step('#work-report-conflict', '核对草稿的两次更新', '对照最新保存的草稿和本页的修改，先检查是否有重复条目。'),
        step('[aria-labelledby="work-report-conflict"] .button-row', '选择如何保留修改', '选择采用最新草稿，或合并并保留自己的修改。'),
      ];
  }
  if (pageKey === 'ontology/graph') return [
    step('[aria-label="模型图视图"]', '选择查看范围', '从全部类型开始，也可以切换到领域总览或业务场景。'),
    step('[aria-label="搜索模型图"]', '查找对象或关系', '输入“测试用例”或“覆盖需求修订”，从结果定位到图中。'),
    step('.ontology-graph-figure', '沿关系查看定义', '移到对象上查看直接关联，点开对象查看定义。关闭详情后，可以从原位置继续浏览。'),
  ];
  if (!pageKey.startsWith('ontology/')) return [];
  const sections: Record<string, TourStep> = {
    classes: step('.class-list', '从业务对象开始', '选择对象类型，查看字段、关系与约束；向下可查看本类型的业务记录。'),
    relations: step('.table-wrap thead', '核对对象关系', '从适用对象、关联目标和数量约束了解两种记录怎么关联。'),
    attributes: step('.table-wrap thead', '核对数据属性', '查看属性的数据类型、数量约束和适用对象。'),
    rules: step('.rule-catalog article details', '核对相关办理动作', '展开规则关联的动作，查看适用状态和需要填写的材料。'),
    applications: step('.operation-grid article details', '追溯应用关系', '展开业务场景，查看应用涉及的对象与关系路径。'),
  };
  const area = sections[pageKey.slice('ontology/'.length)];
  return area ? [
    step('[aria-label="本体内容"]', '选择本体内容', '可以查阅对象、关系、属性、规则和应用，也可以打开模型图看各对象怎样关联。'),
    step('[aria-label="搜索本体模型"]', '检索名称或定义', '输入业务名称、标识或关键词，在当前类别中查找。'),
    area,
  ] : [];
}
