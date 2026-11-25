import { isManagementRole } from '../shared/account-roles.mjs';
import { randomUUID } from 'node:crypto';
import { catalog, isA } from './catalog.mjs';
import { projectExecutionCapability } from './project-execution.mjs';
import { changeImpactCapability } from './requirement-change-impact.mjs';
import { testDesignCapability } from './test-design.mjs';
import { versionReleaseCheck } from './workflows.mjs';
import { inspectionRectificationCapability } from './inspection-rectification.mjs';
import { deliveryCheckCapability } from './delivery-check.ts';
import { costCheckCapability } from './cost-check.ts';
import { completedApplicationStatuses } from './application-preparation.ts';
import { shanghaiDate, validCalendarDate } from './time.mjs';

const definitions = [
  { id: 'requirement.draft', label: '整理需求草稿', description: '整理客户需求与验收条件。', contextTypes: ['Project'], optionalContext: true, fields: [{ key: 'nameZh', label: '需求名称（留空使用描述首行）', type: 'text', required: false }, { key: 'acceptanceCriteria', label: '验收条件', type: 'textarea', required: true }] },
  { id: 'project.tasks', label: '编排项目任务', description: '为项目批量建立任务草稿。', contextTypes: ['Project'], fields: [{ key: 'taskTitles', label: '任务名称，每行一项', type: 'textarea', required: true }] },
  { id: 'daily.compose', label: '日报与工时助手', description: '记录任务进展、阻塞和实际工时，整理成日报。', contextTypes: ['Task'], fields: [{ key: 'effortValue', label: '实际投入工时', type: 'number', required: true }, { key: 'reportedDate', label: '工作日期', type: 'date', required: true }] },
  { id: 'version.check', label: '版本发布检查助手', description: '核对基线、测试证据、缺陷及发布审批。', contextTypes: ['ProductVersion'], fields: [], readOnly: true },
  { id: 'requirement.impact', label: '查看需求关联', description: '查看需求及修订的两层关联。', contextTypes: ['Requirement', 'RequirementRevision'], fields: [], readOnly: true },
  { id: 'ops.brief', label: '经营简报助手', description: '汇总本月指标观测、目标和项目概况。', contextTypes: [], optionalContext: true, fields: [], readOnly: true },
  { id: 'application.deadlines', label: '申报期限助手', description: '汇总临近和逾期未完成的成果申报。', contextTypes: ['ApplicationCase'], optionalContext: true, fields: [], readOnly: true },
  { id: 'cost.period', label: '期间成本助手', description: '按期间汇总项目已确认成本并与预算比对。', contextTypes: ['Project', 'POCProject'],
    fields: [{ key: 'periodStart', label: '期间开始', type: 'date', required: true }, { key: 'periodEnd', label: '期间结束', type: 'date', required: true }], readOnly: true },
  { id: 'contract.quote-diff', label: '合同与报价差异助手', description: '比对同一客户的报价行与合同义务。', contextTypes: ['Quote', 'Contract'], fields: [], readOnly: true },
  { id: 'knowledge.search', label: '知识检索助手', description: '在本人可访问的知识条目中检索并列出依据。', contextTypes: [], optionalContext: true, fields: [], readOnly: true },
];
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const name = item => item?.data.nameZh || item?.id;
const error = (status, message) => { const value = new Error(message); value.status = status; throw value; };
const text = (value, label, required = true, maximum = 6000) => {
  if ((value === undefined || value === null || value === '') && !required) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) error(400, `${label}须为1至${maximum}个字符`);
  return value.trim();
};
const reference = record => ({ id: record.id, name: name(record), type: record.type });
export function assistantCapabilities(user) {
  if (user.role === 'viewer') return [...definitions.filter(item => item.readOnly), deliveryCheckCapability];
  return [...definitions, testDesignCapability, deliveryCheckCapability,
    ...(isManagementRole(user.role) ? [projectExecutionCapability, changeImpactCapability, inspectionRectificationCapability, costCheckCapability] : [])];
}

const dailyTaskStatuses = new Set(['待处理', '已安排', '进行中', '待返工', '已阻塞', '受阻', '待验收', '已完成']);
export function dailyTaskIds(user, records, canWrite) {
  const statusIds = new Set(records.filter(record => record.type === 'ControlledConcept' && dailyTaskStatuses.has(record.data.nameZh)).map(record => record.id));
  return records.filter(record => !record.archived && !record.deleted && !record.frozen && isA(record.type, 'Task')
    && record.data.ownedBy === user.personId && statusIds.has(record.data.currentStatus) && canWrite(user, record, records))
    .map(record => record.id);
}

const dailyContent = ({ progress, blockers }) => [progress && `工作进展\n${progress}`, blockers && `遇到的阻塞\n${blockers}`].filter(Boolean).join('\n\n');

export async function composeDailyReply(args, { run } = {}) {
  const { records, user, contextId, message, fields, canWrite } = args;
  if (!dailyTaskIds(user, records, canWrite).includes(contextId)) error(403, '请从本人负责的任务中选择填报对象');
  const original = { progress: text(message, '工作进展', false), blockers: text(fields?.blockers, '遇到的阻塞', false) };
  if (!original.progress && !original.blockers) error(400, '请填写工作进展或遇到的阻塞');
  if (!validCalendarDate(fields?.reportedDate)) error(400, '请填写有效的工作日期');
  const reply = assistantReply({ ...args, message: original.progress || original.blockers });
  const execute = run ?? (await import('./coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'daily-worklog', sessionId: reply.id,
    systemPrompt: '根据员工原始填报整理可直接使用的中文工作日报。只输出带 progress 和 blockers 字段的 JSON 对象，两个字段均为不含标题的正文字符串。保留任务实际完成情况、待办与阻塞细节，日期、工时和其他业务事实按原文表述。原文未填写的字段返回空字符串，正文总长度不超过 5800 字。',
    input: original,
  });
  const progress = original.progress && (typeof value?.progress === 'string' ? value.progress.trim() : '');
  const blockers = original.blockers && (typeof value?.blockers === 'string' ? value.blockers.trim() : '');
  const description = dailyContent({ progress, blockers });
  if ((original.progress && !progress) || (original.blockers && !blockers) || description.length > 6000) error(502, '日报正文未整理完成，请重新整理');
  reply.proposal.operations[0].data.description = description;
  reply.proposal.original = original;
  reply.runtime = runtime;
  reply.steps = [{ label: '已整理日报正文', status: 'completed' }, { label: '待核对日报内容', status: 'pending' }];
  return { reply, originalContent: dailyContent(original) };
}

export function assistantReply({ records, user, capabilityId, contextId, message, fields = {}, canRead, canWrite }) {
  const capability = definitions.find(item => item.id === capabilityId);
  if (!capability || (!capability.readOnly && user.role === 'viewer')) error(403, '请选择当前账号可以办理的事项');
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) error(400, '办理字段格式无效');
  const messageText = text(message, '消息');
  const visible = records.filter(item => !item.deleted && !item.archived && canRead(user, item, records));
  const context = contextId && visible.find(item => item.id === contextId);
  if (contextId && (!context || !capability.contextTypes.some(type => isA(context.type, type)))) error(404, '请从列表重新选择适用的业务对象');
  if (!context && !capability.optionalContext) error(400, '请选择业务对象');
  if (!capability.readOnly && context && !canWrite(user, context, records)) error(403, '当前对象为只读，请选择可编辑的对象');
  const references = context ? [reference(context)] : [];
  const steps = [{ label: '核对角色与业务范围', status: 'completed' }, { label: '读取当前业务记录', status: 'completed' }];
  let content, summary, versionRelease, operations = [];
  const draft = (type, data) => ({ kind: 'create', type, data: { entityId: `${type}-${randomUUID()}`, ownedBy: user.personId, ...data } });
  if (capabilityId === 'requirement.draft') {
    const title = text(fields.nameZh, '需求名称', false, 120) || messageText.split(/\r?\n/)[0].slice(0, 120);
    const acceptanceCriteria = text(fields.acceptanceCriteria, '验收条件');
    operations = [draft('Requirement', { nameZh: title, description: messageText, acceptanceCriteria, ...(context ? { aboutEntity: [context.id] } : {}) })];
    summary = '需求草稿';
    content = `已整理「${title}」的需求内容和验收条件。`;
  } else if (capabilityId === 'project.tasks') {
    const lines = text(fields.taskTitles || messageText, '任务名称').split(/\r?\n/).map(line => line.trim().replace(/^(?:[-*•]\s+|\d+[.)、]\s*)/, '')).filter(Boolean);
    if (!lines.length || lines.length > 20 || lines.some(line => line.length > 120)) error(400, '一次可编排1至20项任务，每个名称不超过120个字符');
    if (new Set(lines).size !== lines.length) error(400, '任务名称有重复，请先核对逐行任务清单');
    operations = lines.map(title => draft('Task', { nameZh: title, taskInProject: context.id, description: `项目任务：${title}` }));
    summary = `${lines.length} 项任务草稿`;
    content = `已为「${name(context)}」整理 ${lines.length} 项任务草稿。`;
  } else if (capabilityId === 'daily.compose') {
    const inputEffort = fields.effortValue;
    const effort = typeof inputEffort === 'number' || typeof inputEffort === 'string' ? Number(inputEffort) : NaN;
    if (!Number.isFinite(effort) || effort <= 0 || effort > 24) error(400, '实际投入须为大于0且不超过24的小时数');
    const reportedDate = fields.reportedDate || shanghaiDate();
    if (typeof reportedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(reportedDate) || !Number.isFinite(Date.parse(`${reportedDate}T00:00:00Z`)) || new Date(`${reportedDate}T00:00:00Z`).toISOString().slice(0, 10) !== reportedDate) error(400, '工作日期无效');
    operations = [draft('WorkLog', { nameZh: `${reportedDate} · ${name(context)}`, description: messageText, workAssignee: user.personId, workFor: context.id, effortValue: effort, effortUnit: 'person-hour', reportedDate })];
    summary = '日报草稿';
    content = `已整理「${name(context)}」${reportedDate} 的工作日报，实际投入 ${effort} 小时。`;
  } else if (capabilityId === 'version.check') {
    const has = (record, field, value) => list(record.data[field]).includes(value);
    const revisions = visible.filter(item => item.type === 'RequirementRevision' && has(item, 'targetsVersion', context.id));
    const requirements = visible.filter(item => isA(item.type, 'Requirement') && (has(item, 'targetsVersion', context.id) || revisions.some(revision => revision.data.revisionOfRequirement === item.id)));
    const plans = visible.filter(item => item.type === 'TestPlan' && has(item, 'targetsVersion', context.id));
    const executions = visible.filter(item => item.type === 'TestExecution' && has(item, 'targetsVersion', context.id));
    const results = visible.filter(item => item.type === 'TestResult' && executions.some(execution => execution.id === item.data.resultOfExecution));
    const status = item => name(visible.find(candidate => candidate.id === item.data.currentStatus)) || '未记录';
    const blockers = visible.filter(item => item.type === 'Defect' && (has(item, 'blocks', context.id) || has(item, 'affects', context.id)) && !['已关闭', '已完成'].includes(status(item)));
    const tasks = visible.filter(item => isA(item.type, 'Task') && (has(item, 'targetsVersion', context.id) || has(item, 'deploysVersion', context.id) || requirements.some(requirement => has(item, 'addressesRequirement', requirement.id))));
    const rows = [...requirements, ...revisions, ...plans, ...executions, ...results, ...blockers, ...tasks];
    references.push(...rows.slice(0, 40).map(reference));
    const release = versionReleaseCheck(context, records, user, canRead, canWrite);
    versionRelease = release.versionRelease;
    references.push(...release.references);
    content = `「${name(context)}」当前状态：${status(context)}。\n关联需求 ${requirements.length} 项、测试计划 ${plans.length} 项、测试执行 ${executions.length} 次、历次测试结果 ${results.length} 条、未关闭的相关缺陷 ${blockers.length} 项、实施任务 ${tasks.length} 项。${rows.length > 40 ? '\n下方列出前 40 条关联记录。' : ''}`;
  } else if (capabilityId === 'ops.brief') {
    const today = shanghaiDate();
    const month = today.slice(0, 7);
    const monthStart = month + '-01';
    const nextMonth = new Date(monthStart);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const monthEnd = nextMonth.toISOString().slice(0, 10);
    const periods = new Map(visible.filter(item => item.type === 'TimePeriod').map(item => [item.id, item.data]));
    const observations = visible.filter(item => {
      if (item.type !== 'MetricObservation') return false;
      const periodId = list(item.data.inPeriod)[0];
      if (periodId) {
        const { periodStart = '', periodEnd = '' } = periods.get(periodId) || {};
        return validCalendarDate(periodStart) && validCalendarDate(periodEnd)
          && periodStart >= monthStart && periodStart < periodEnd && periodEnd <= monthEnd;
      }
      const recorded = item.data.recordedAt || item.data.effectiveFrom;
      return typeof recorded === 'string' && Number.isFinite(Date.parse(recorded)) && shanghaiDate(recorded).startsWith(month);
    });
    const objectives = visible.filter(item => item.type === 'Objective');
    const projects = visible.filter(item => isA(item.type, 'Project'));
    const statusOf = item => name(visible.find(candidate => candidate.id === item.data.currentStatus)) || '';
    const activeProjects = projects.filter(item => !['已结项', '已关闭', '已归档'].includes(statusOf(item)));
    references.push(...[...observations, ...objectives, ...activeProjects].slice(0, 30).map(reference));
    const metric = item => {
      const definition = visible.find(candidate => candidate.id === list(item.data.metricDefinition)[0]);
      return name(definition || item);
    };
    content = `截至 ${today} 的经营概况：本月指标观测 ${observations.length} 条，目标 ${objectives.length} 项，在管项目 ${activeProjects.length} 项。\n`
      + (observations.length
        ? observations.slice(0, 10).map(item => `• ${metric(item)}：${item.data.numericValue ?? item.data.textValue ?? '未填写'}${item.data.unitCode ? ` ${item.data.unitCode}` : ''}`).join('\n')
        : '本月暂无指标观测。')
      + (objectives.length ? `\n目标：${objectives.slice(0, 10).map(name).join('、')}` : '');
  } else if (capabilityId === 'application.deadlines') {
    const today = shanghaiDate();
    const day = date => {
      const value = typeof date === 'string' ? date.slice(0, 10) : '';
      return validCalendarDate(value) ? Math.round((Date.parse(value + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000) : null;
    };
    const statusOf = item => name(visible.find(candidate => candidate.id === item.data.currentStatus)) || '';
    const finished = new Set([...completedApplicationStatuses, '已办结']);
    const openCases = new Map(visible.filter(item => item.type === 'ApplicationCase' && (!context || item.id === context.id)
      && !finished.has(statusOf(item))).map(item => [item.id, item]));
    const cases = [...openCases.values()].filter(item => day(item.data.internalDueOn) !== null && day(item.data.internalDueOn) <= 30);
    const overdue = cases.filter(item => day(item.data.internalDueOn) < 0);
    const upcoming = cases.filter(item => day(item.data.internalDueOn) >= 0)
      .sort((left, right) => day(left.data.internalDueOn) - day(right.data.internalDueOn));
    const remainingText = remaining => remaining < 0 ? `逾期 ${-remaining} 天` : remaining === 0 ? '今天到期' : `剩余 ${remaining} 天`;
    references.push(...[...overdue, ...upcoming].slice(0, 30).map(reference));
    content = cases.length
      ? `截至 ${today}，逾期 ${overdue.length} 项、30 天内到期 ${upcoming.length} 项。\n`
        + [...overdue, ...upcoming].slice(0, 20).map(item =>
          `• ${name(item)}（${item.id}）：内部截止 ${item.data.internalDueOn}，${remainingText(day(item.data.internalDueOn))}`).join('\n')
      : '当前没有内部期限在 30 天内到期或逾期的未完成成果申报。';
    const replies = visible.filter(item => item.type === 'ExaminationRound'
      && openCases.has(item.data.examinationCase) && statusOf(item) === '待答复')
      .map(round => ({ round, remaining: day(round.data.replyDueOn) }))
      .filter(({ remaining }) => remaining !== null && remaining <= 30)
      .sort((left, right) => left.remaining - right.remaining);
    if (replies.length) {
      const late = replies.filter(({ remaining }) => remaining < 0).length;
      references.push(...replies.flatMap(({ round }) => [reference(openCases.get(round.data.examinationCase)), reference(round)]));
      content += `\n\n正式答复截止日：逾期 ${late} 轮、30 天内到期 ${replies.length - late} 轮。\n`
        + replies.map(({ round, remaining }) => {
          const application = openCases.get(round.data.examinationCase);
          const label = round.data.roundNumber ? `第 ${round.data.roundNumber} 轮` : name(round);
          return `• ${name(application)} · ${label}：${round.data.replyDueOn}，${remainingText(remaining)}`;
        }).join('\n');
    }
  } else if (capabilityId === 'cost.period') {
    const start = fields.periodStart, end = fields.periodEnd;
    if (!validCalendarDate(start) || !validCalendarDate(end) || start > end) error(400, '请选择有效的期间开始和结束日期');
    const status = item => name(visible.find(candidate => candidate.id === item.data.currentStatus)) || '';
    const inRange = item => {
      // 公共成本分摊建档即确认，未另填确认日期时按登记时间归期。
      const date = item.data.confirmedDate || item.data.recordedAt || item.data.effectiveFrom
        || (item.type === 'CostAllocation' ? item.createdAt : undefined);
      if (typeof date !== 'string' || !Number.isFinite(Date.parse(date))) return false;
      const day = validCalendarDate(date) ? date : shanghaiDate(date);
      return day >= start && day <= end;
    };
    const belongs = item => list(item.data.amountFor).includes(context.id);
    const costs = visible.filter(item => item.type === 'CostRecord' && item.frozen && status(item) === '已确认' && belongs(item) && inRange(item));
    const countedCosts = new Set(costs.map(item => item.id));
    const allocations = visible.filter(item => item.type === 'CostAllocation' && item.frozen && status(item) === '已确认' && belongs(item) && inRange(item)
      && !list(item.data.allocatedFromCost).some(id => countedCosts.has(id)));
    const budgetPeriod = item => {
      const period = visible.find(candidate => candidate.id === list(item.data.inPeriod)[0]);
      const from = period?.data.periodStart, to = period?.data.periodEnd;
      return !from || !to ? true : from <= end && to >= start;
    };
    const budgets = visible.filter(item => item.type === 'Budget' && item.frozen && status(item) === '已确认' && belongs(item) && budgetPeriod(item));
    const currencyOf = item => item.data.currency || '未标币种';
    const sum = items => items.reduce((result, item) => {
      const currency = currencyOf(item);
      result.set(currency, (result.get(currency) || 0) + (Number.isFinite(item.data.amount) ? item.data.amount : 0));
      return result;
    }, new Map());
    const actual = sum([...costs, ...allocations]);
    const planned = sum(budgets);
    const currencies = new Set([...actual.keys(), ...planned.keys()]);
    const lines = [...currencies].map(currency => {
      const spent = actual.get(currency) || 0, budget = planned.get(currency) || 0;
      return `${currency}：已确认成本 ${spent.toFixed(2)}，预算 ${budget.toFixed(2)}，差额 ${(spent - budget).toFixed(2)}`;
    });
    references.push(...[...budgets, ...costs, ...allocations].slice(0, 40).map(reference));
    content = costs.length || allocations.length || budgets.length
      ? `「${name(context)}」${start} 至 ${end} 的期间成本：\n${lines.join('\n')}\n成本记录 ${costs.length} 条、分摊 ${allocations.length} 条、已确认预算 ${budgets.length} 条。`
      : `「${name(context)}」在 ${start} 至 ${end} 没有已确认的成本或预算记录。`;
  } else if (capabilityId === 'contract.quote-diff') {
    const customerIds = list(context.data.hasCustomer);
    const quotes = context.type === 'Quote' ? [context] : visible.filter(item => item.type === 'Quote'
      && list(item.data.hasCustomer).some(id => customerIds.includes(id)));
    const contracts = context.type === 'Contract' ? [context] : visible.filter(item => item.type === 'Contract'
      && list(item.data.hasCustomer).some(id => customerIds.includes(id)));
    const lines = visible.filter(item => item.type === 'QuoteLine' && quotes.some(quote => list(item.data.quoteLineOf).includes(quote.id)));
    const obligations = visible.filter(item => item.type === 'ContractObligation' && contracts.some(contract => list(item.data.obligationOf).includes(contract.id)));
    const key = item => String(item.data.nameZh || item.id).normalize('NFKC').trim().toLowerCase();
    const field = (item, name) => item.data[name] == null ? '' : String(item.data[name]).trim();
    const differences = [];
    for (const line of lines) {
      const obligation = obligations.find(item => key(item) === key(line));
      if (!obligation) { differences.push({ label: '合同未列', line }); continue; }
      for (const [name, title] of [['quantity', '数量'], ['unitCode', '单位'], ['serviceTerm', '服务期限']]) {
        if (field(line, name) && field(obligation, name) && field(line, name) !== field(obligation, name)) {
          differences.push({ label: `${title}不一致`, line, obligation, detail: `报价 ${field(line, name)}，合同 ${field(obligation, name)}` });
        }
      }
      if (field(line, 'clauseText') && field(obligation, 'clauseText') && field(line, 'clauseText') !== field(obligation, 'clauseText')) {
        differences.push({ label: '条款不一致', line, obligation, detail: '报价条款与合同条款文字不同，请核对原件' });
      }
    }
    for (const obligation of obligations) if (!lines.some(item => key(item) === key(obligation))) differences.push({ label: '报价未列', obligation });
    references.push(...[...quotes, ...contracts, ...lines, ...obligations].slice(0, 40).map(reference));
    content = quotes.length && contracts.length
      ? `「${name(context)}」关联 ${quotes.length} 份报价、${contracts.length} 份合同，报价行 ${lines.length} 条、合同义务 ${obligations.length} 条，发现 ${differences.length} 项差异。\n`
        + (differences.length
          ? differences.slice(0, 20).map((item, index) => `${index + 1}. ${item.label}：${name(item.line || item.obligation)}${item.detail ? `（${item.detail}）` : ''}`).join('\n')
          : '数量、单位、服务期限和同一条款未发现文字差异。')
      : '未找到与当前对象同一客户的报价和合同，无法比对。';
  } else if (capabilityId === 'knowledge.search') {
    const normalized = value => String(value || '').normalize('NFKC').toLowerCase();
    const termsOf = value => {
      const source = normalized(value);
      const latin = source.match(/[a-z0-9_]{2,}/g) || [];
      const cjk = source.match(/[\u4e00-\u9fff]+/g) || [];
      const grams = cjk.flatMap(sequence => sequence.length <= 2 ? [sequence]
        : Array.from({ length: sequence.length - 1 }, (_, index) => sequence.slice(index, index + 2)));
      const stop = new Set(['怎么', '如何', '什么', '为何', '哪里', '是否', '可以', '需要', '应该', '请问', '问题',
        '处理', '一下', '这个', '那个', '我们', '以及', '或者', '还是']);
      return [...new Set([...latin, ...grams])].filter(term => !stop.has(term));
    };
    const knowledgeTypes = new Set(['KnowledgeItem', 'LessonLearned', 'ResearchPaper']);
    const searchable = item => [item.data.nameZh, item.data.questionText, item.data.answerText, item.data.description,
      item.data.fileLocation, item.data.symptom, item.data.resolution].filter(value => typeof value === 'string').join('\n');
    const question = normalized(messageText).replace(/\s+/g, '');
    const terms = termsOf(messageText);
    const hits = visible.filter(item => knowledgeTypes.has(item.type))
      .map(item => {
        const body = normalized(searchable(item)).replace(/\s+/g, '');
        const matched = terms.filter(term => body.includes(term));
        const exact = question.length >= 4 && body.includes(question);
        return { item, score: matched.length + (exact ? 5 : 0) };
      })
      .filter(hit => hit.score > 0)
      .sort((left, right) => right.score - left.score
        || String(right.item.updatedAt || '').localeCompare(String(left.item.updatedAt || ''))
        || String(left.item.id).localeCompare(String(right.item.id)))
      .slice(0, 5);
    if (!terms.length || !hits.length) {
      content = '现有知识资料无法回答这个问题。可以补充知识条目或上传资料后重新检索。';
    } else {
      references.push(...hits.map(hit => reference(hit.item)));
      const snippet = item => (item.data.answerText || item.data.resolution || item.data.description || item.data.questionText || '').toString().trim().slice(0, 240);
      content = `在本人可访问的知识中找到 ${hits.length} 条相关资料：\n`
        + hits.map((hit, index) => `${index + 1}. ${name(hit.item)}（${hit.item.id}）\n${snippet(hit.item) || '资料内容需打开记录查看'}`).join('\n\n');
    }
  } else {
    const byId = new Map(visible.map(item => [item.id, item]));
    const edges = visible.flatMap(item => Object.entries(item.data).flatMap(([key, value]) => catalog.relations[key] ? list(value).filter(id => byId.has(id)).map(id => ({ from: item.id, to: id, label: catalog.relations[key].name })) : []));
    const seen = new Set([context.id]), paths = [], queue = [{ id: context.id, depth: 0, path: [] }];
    while (queue.length && paths.length < 30) {
      const current = queue.shift(); if (current.depth >= 2) continue;
      for (const edge of edges.filter(item => item.from === current.id || item.to === current.id)) {
        const id = edge.from === current.id ? edge.to : edge.from;
        if (seen.has(id) || paths.length >= 30) continue;
        seen.add(id); const path = [...current.path, `${edge.from === current.id ? '正向' : '反向'}·${edge.label}`];
        paths.push({ id, path }); queue.push({ id, path, depth: current.depth + 1 });
      }
    }
    references.push(...paths.map(item => reference(byId.get(item.id))));
    content = paths.length
      ? `「${name(context)}」两层内的关联记录如下，下方提供 ${paths.length} 条记录的入口。\n${paths.slice(0, 12).map(item => `• ${name(byId.get(item.id))}：${item.path.join(' → ')}`).join('\n')}`
      : `「${name(context)}」暂无关联记录。`;
  }
  const result = { id: randomUUID(), role: 'assistant', content, steps, references: [...new Map(references.map(item => [item.id, item])).values()] };
  if (versionRelease) result.versionRelease = versionRelease;
  if (operations.length) {
    const targetIds = new Set(context ? [context.id] : []);
    for (const operation of operations) for (const [field, value] of Object.entries(operation.data)) if (catalog.relations[field]) list(value).forEach(id => targetIds.add(id));
    result.proposal = { id: randomUUID(), status: 'pending', summary, operations, catalogVersion: catalog.version, preconditions: [...targetIds].map(id => { const item = visible.find(record => record.id === id); if (!item) error(403, '草稿引用的对象不可访问'); return { id, version: item.version }; }), contextId: context?.id || null, recordIds: [] };
    steps.push({ label: '按填写内容整理业务草稿', status: 'completed' }, { label: '等待你确认保存', status: 'pending' });
  } else steps.push({ label: '汇总记录与引用出处', status: 'completed' });
  return result;
}

export function visibleThread(thread, records, user, canRead) {
  const byId = new Map(records.map(record => [record.id, record]));
  const readableOwner = owner => {
    const person = byId.get(owner.id);
    return person && !person.deleted && !person.archived && canRead(user, person, records);
  };
  let restricted = false;
  const messages = thread.messages.map(message => {
    const references = [...(message.references || []), ...(message.proposal?.preconditions || [])];
    if (references.some(ref => {
      const record = byId.get(ref.id);
      return !record || !canRead(user, record, records);
    })) {
      restricted = true;
      return { id: message.id, role: message.role, content: '相关对象的访问权限已变更，请选择当前有权限的对象重新查询。', references: [], steps: [] };
    }
    if (message.execution) {
      const owners = message.execution.owners.filter(readableOwner);
      const allowedIds = new Set(owners.map(owner => owner.id));
      const risks = message.execution.risks.map(risk => allowedIds.has(risk.ownerId) ? risk : { ...risk, ownerId: '' });
      return { ...message, execution: { ...message.execution, owners, risks } };
    }
    if (message.changeImpact) {
      const impact = message.changeImpact;
      const statusId = byId.get(impact.change.id)?.data.currentStatus;
      const status = byId.get(statusId)?.data.nameZh || impact.change.status;
      const projects = impact.projects.map(project => ({ ...project, owners: project.owners.filter(readableOwner) }));
      return { ...message, changeImpact: { ...impact, change: { ...impact.change, status }, projects } };
    }
    if (message.inspectionRectification) {
      const rectification = message.inspectionRectification;
      const statusId = byId.get(rectification.finding.id)?.data.currentStatus;
      const status = byId.get(statusId)?.data.nameZh || rectification.finding.status;
      const projects = rectification.projects.map(project => ({ ...project, owners: project.owners.filter(readableOwner) }));
      return { ...message, inspectionRectification: { ...rectification, finding: { ...rectification.finding, status }, projects } };
    }
    return message;
  });
  const context = byId.get(thread.contextId);
  return { ...thread, title: restricted ? '访问范围已变更的对话' : thread.title, contextId: context && canRead(user, context, records) ? context.id : null, messages };
}
