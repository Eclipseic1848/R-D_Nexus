import { visibleTitle, visibleTurns } from '../conversations/conversation-page.mjs';
import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { formatIndicatorValue } from '../../shared/operations/indicator-format.mjs';
import { knowledgeSourceTypes } from '../../shared/knowledge/knowledge-passages.mjs';
import { assistantDraftForms } from '../../shared/assistants/draft-forms.mjs';
import { projectTaskTitles } from '../../shared/projects/project-task-titles.mjs';
import { randomUUID } from 'node:crypto';
import { catalog, isA } from '../ontology/catalog.mjs';
import { archivedForBusiness } from '../knowledge/knowledge-access.ts';
import { projectExecutionCapability, reviewProjectExecution } from '../projects/project-execution.mjs';
import { changeImpactCapability, reviewRequirementChange } from '../requirements/requirement-change-impact.mjs';
import { testDesignCapability, generateTestDesign } from '../quality/test-design.mjs';
import { versionReleaseCheck } from '../workflows/workflows.mjs';
import { inspectionRectificationCapability, reviewInspectionRectification } from '../quality/inspection-rectification.mjs';
import { deliveryCheckCapability, reviewDelivery } from '../quality/delivery-check.ts';
import { costCheckCapability, reviewCost } from '../finance/cost-check.ts';
import { applicationReminders } from '../applications/application-reminders.ts';
import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';
import { compareContractQuote } from '../sales/contract-quote-diff.ts';
import { monthlyIndicatorObservations } from '../operations/indicator-inquiry.ts';
import { currentAssistantStream } from './assistant-stream.mjs';
import { withRecordedProgress } from './processing-progress.mjs';

const registrations = [
  { id: 'requirement.draft', label: '整理需求草稿', description: '整理客户需求与验收条件。', contextTypes: ['Project'], optionalContext: true, fields: [{ key: 'nameZh', label: '需求名称（留空使用描述首行）', type: 'text', required: false }, { key: 'acceptanceCriteria', label: '验收条件', type: 'textarea', required: true }], draftType: assistantDraftForms['requirement.draft'].type, execute: draftRequirement },
  { id: 'project.tasks', defaultedFields: ['taskTitles'], label: '编排项目任务', description: '为项目批量建立任务草稿。', contextTypes: ['Project'], fields: [{ key: 'taskTitles', label: '任务名称，每行一项', type: 'textarea', required: true }], draftType: assistantDraftForms['project.tasks'].type, execute: draftProjectTasks },
  { id: 'daily.compose', defaultedFields: ['reportedDate'], label: '日报与工时助手', description: '记录任务进展、阻塞和实际工时，整理成日报。', contextTypes: ['Task'], fields: [{ key: 'effortValue', label: '实际投入工时', type: 'number', required: true }, { key: 'reportedDate', label: '工作日期', type: 'date', required: true }], draftType: assistantDraftForms['daily.compose'].type, execute: draftDailyLog },
  { id: 'version.check', execute: checkVersion, checkContext: versionReleaseCheck, label: '版本发布检查助手', description: '核对基线、测试证据、缺陷及发布审批。', contextTypes: ['ProductVersion'], fields: [], readOnly: true },
  { id: 'requirement.impact', execute: traceImpact, label: '查看需求关联', description: '查看需求及修订的两层关联。', contextTypes: ['Requirement', 'RequirementRevision'], fields: [], readOnly: true },
  { id: 'ops.brief', execute: summarizeOperations, label: '经营简报助手', description: '汇总本月指标观测、目标和项目概况。', contextTypes: [], optionalContext: true, fields: [], readOnly: true },
  { id: 'application.deadlines', execute: checkDeadlines, label: '申报期限助手', description: '汇总临近和逾期未完成的成果申报。', contextTypes: ['ApplicationCase'], optionalContext: true, fields: [], readOnly: true },
  { id: 'cost.period', execute: comparePeriodCosts, label: '期间成本助手', description: '按期间汇总项目已确认成本并与预算比对。', contextTypes: ['Project', 'POCProject'],
    fields: [{ key: 'periodStart', label: '期间开始', type: 'date', required: true }, { key: 'periodEnd', label: '期间结束', type: 'date', required: true }], readOnly: true },
  { id: 'contract.quote-diff', execute: checkContractQuote, label: '合同与报价差异助手', description: '核对所选报价与合同的数量、单位、服务期限和条款。', contextTypes: ['Quote', 'Contract'], fields: [], readOnly: true },
  { id: 'knowledge.search', external: true, label: '知识检索助手', description: '检索可查看的知识记录和文字附件，并列出出处。', contextTypes: knowledgeSourceTypes, optionalContext: true, fields: [], readOnly: true },
];
const fieldTypes = new Map([
  ['text', value => typeof value === 'string'],
  ['textarea', value => typeof value === 'string'],
  ['date', validCalendarDate],
  ['number', value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))
    && Number.isFinite(Number(value))],
]);

// 表单中的必填项可由既有业务规则补入，例如任务名称取消息、日报日期取上海当天。
function fieldValidator({ id, fields, defaultedFields = [] }) {
  const keys = new Set();
  const rules = fields.map(({ key, type, required, label }) => {
    if (typeof key !== 'string' || !key.trim() || keys.has(key) || !fieldTypes.has(type))
      throw new Error('助手字段重复或定义无效 ' + id + '/' + key);
    keys.add(key);
    return { key, label: label || key, required: required && !defaultedFields.includes(key), valid: fieldTypes.get(type) };
  });
  if (defaultedFields.some(key => !keys.has(key))) throw new Error('助手默认字段未登记 ' + id);
  return values => {
    for (const { key, label, required, valid } of rules) {
      const value = values[key];
      if (value == null || value === '') {
        if (required) error(400, '请填写' + label);
      } else if (!valid(value) || (required && typeof value === 'string' && !value.trim())) {
        error(400, '请填写有效的' + label);
      }
    }
  };
}

// 注册时分开业务执行配置与工作区表单，目录只返回展示和选取所需的字段。
export function createAssistantRegistry(entries) {
  const byId = new Map();
  for (const item of entries) {
    const id = item?.id;
    if (typeof id !== 'string' || !id.trim() || id !== id.trim() || byId.has(id)) throw new Error('助手标识缺失或重复 ' + id);
    if (!Array.isArray(item.fields) || !Array.isArray(item.contextTypes)) throw new Error('助手缺少字段或对象定义 ' + id);
    if (item.external ? item.execute !== undefined : typeof item.execute !== 'function') throw new Error('助手执行方式无效 ' + id);
    const validate = fieldValidator({ ...item, fields: item.parameters ?? item.fields });
    byId.set(id, { ...item, validate, stats: { succeeded: 0, failed: 0, elapsedMs: 0 } });
  }
  const definitions = entries.map(({ id, label, description, contextTypes, fields, optionalContext, readOnly }) => ({
    id, label, description, contextTypes, fields, ...(optionalContext && { optionalContext }), ...(readOnly && { readOnly }),
  }));
  return { definitions, has: id => byId.has(id), draftType: id => byId.get(id)?.draftType,
    statistics: () => Object.fromEntries([...byId].map(([id, task]) => [id, { ...task.stats }])),
    reply: (args, runtime) => runRegistered(byId.get(args.capabilityId), args, runtime) };
}
// 同步查询保留原有返回方式。专用办理可异步执行，权限及领域校验仍由各自的执行器负责。
function runRegistered(task, args, runtime) {
  if (!task) error(403, '请选择当前账号可以办理的事项');
  const started = performance.now();
  function record(outcome) {
    task.stats[outcome]++;
    task.stats.elapsedMs += performance.now() - started;
  }
  function failed(cause) {
    record('failed');
    throw cause;
  }
  function checked(reply) {
    if (reply?.role !== 'assistant' || typeof reply.content !== 'string' || !reply.content.trim()
      || !Array.isArray(reply.steps) || !Array.isArray(reply.references) || reply.references.some(ref => !ref?.id)
      || (task.resultKey && (!reply[task.resultKey] || typeof reply[task.resultKey] !== 'object' || Array.isArray(reply[task.resultKey]))))
      error(502, '本次办理结果不完整，请重新办理');
    record('succeeded');
    return reply;
  }
  try {
    if (!task.resultKey) return checked(executeAssistant(task, args));
    const { fields = {} } = args;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) error(400, '办理字段格式无效');
    task.validate(fields);
    const result = task.execute(args, runtime);
    return result instanceof Promise ? result.then(checked).catch(failed) : checked(result);
  } catch (cause) { return failed(cause); }
}

const selection = (key, label) => ({ key, label, type: 'text' });
const specialists = [
  { ...testDesignCapability, resultKey: 'testDesign', execute: generateTestDesign },
  { ...deliveryCheckCapability, resultKey: 'deliveryCheck', execute: reviewDelivery,
    parameters: [selection('obligationId', '合同义务'), selection('receiptFileId', '签收原件')] },
  { ...projectExecutionCapability, resultKey: 'execution', execute: reviewProjectExecution,
    parameters: [selection('taskId', '项目任务')] },
  { ...changeImpactCapability, resultKey: 'changeImpact', execute: reviewRequirementChange },
  { ...inspectionRectificationCapability, resultKey: 'inspectionRectification', execute: reviewInspectionRectification },
  { ...costCheckCapability, resultKey: 'costCheck', execute: (args, checkAccess) => reviewCost(checkAccess(args)),
    parameters: [selection('budgetId', '人工预算')] },
];
export const specialistTasks = createAssistantRegistry(specialists);
const registry = createAssistantRegistry(registrations);
export const assistantExecutionStatistics = () => ({ ...registry.statistics(), ...specialistTasks.statistics() });
const { definitions } = registry;
export const assistantReply = registry.reply;
export const assistantDraftType = registry.draftType;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const name = item => item?.data.nameZh || item?.id;
const error = (status, message) => { const value = new Error(message); value.status = status; throw value; };
const text = (value, label, required = true, maximum = 6000) => {
  if ((value === undefined || value === null || value === '') && !required) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) error(400, `${label}须为1至${maximum}个字符`);
  return value.trim();
};
const reference = record => ({ id: record.id, name: name(record), type: record.type });

function draftRequirement({ fields, messageText, context, draft, progress }) {
  const title = text(fields.nameZh, '需求名称', false, 120) || messageText.split(/\r?\n/)[0].slice(0, 120);
  const acceptanceCriteria = text(fields.acceptanceCriteria, '验收条件');
  progress?.recordStep('已整理需求内容和验收条件', {
    source: '本次填写的需求描述、名称和验收条件',
    action: '校验验收条件，并确定草稿标题',
    result: fields.nameZh?.trim() ? '采用填写的名称，生成 1 份待确认的需求草稿' : '采用描述首行作为名称，生成 1 份待确认的需求草稿',
  });
  return {
    summary: '需求草稿', content: `已整理「${title}」的需求内容和验收条件。`,
    operations: [draft({ nameZh: title, description: messageText, acceptanceCriteria, ...(context ? { aboutEntity: [context.id] } : {}) })],
  };
}

function draftProjectTasks({ fields, messageText, context, draft, progress }) {
  const provided = fields[assistantDraftForms['project.tasks'].messageField];
  const titles = provided == null || provided === '' ? messageText : provided;
  const lines = projectTaskTitles(text(titles, '任务名称'));
  if (!lines.length || lines.length > 20 || lines.some(line => line.length > 120)) error(400, '一次可编排1至20项任务，每个名称不超过120个字符');
  if (new Set(lines).size !== lines.length) error(400, '任务名称有重复，请先核对逐行任务清单');
  progress?.recordStep('已按项目拆分任务草稿', {
    source: provided ? '任务名称栏和当前项目' : '本轮消息和当前项目',
    action: '逐行整理任务名称，检查数量、长度和重复项',
    result: `生成 ${lines.length} 项待确认任务，均归入当前项目`,
  });
  return {
    summary: `${lines.length} 项任务草稿`, content: `已为「${name(context)}」整理 ${lines.length} 项任务草稿。`,
    operations: lines.map(title => draft({ nameZh: title, taskInProject: context.id, description: `项目任务：${title}` })),
  };
}

function draftDailyLog({ fields, messageText, context, user, draft, progress, asOf }) {
  const effort = Number(fields.effortValue);
  if (effort <= 0 || effort > 24) error(400, '实际投入须为大于0且不超过24的小时数');
  const reportedDate = fields.reportedDate == null || fields.reportedDate === '' ? (asOf ?? shanghaiDate()) : fields.reportedDate;
  progress?.recordStep('已核对日报的任务、日期和工时', {
    source: '所选任务和本轮填报',
    action: '核对工作日期和工时范围，并把日报草稿关联到任务',
    result: '记录了 1 份待本人确认的日报草稿',
  });
  return {
    summary: '日报草稿', content: `已整理「${name(context)}」${reportedDate} 的工作日报，实际投入 ${effort} 小时。`,
    operations: [draft({ nameZh: `${reportedDate} · ${name(context)}`, description: messageText,
      workAssignee: user.personId, workFor: context.id, effortValue: effort, effortUnit: 'person-hour', reportedDate })],
  };
}

export const usesRecordHistory = id => ['knowledge.search', 'contract.quote-diff', 'application.deadlines', 'cost.period', 'ops.brief'].includes(id);
export function assistantCapabilities(user) {
  const tasks = specialistTasks.definitions.filter(item => item.readOnly
    || (item.id === testDesignCapability.id && user.role !== 'viewer') || isManagementRole(user.role));
  return [...definitions.filter(item => user.role !== 'viewer' || item.readOnly), ...tasks];
}

const dailyTaskStatuses = new Set(['待处理', '已安排', '进行中', '待返工', '已阻塞', '受阻', '待验收', '已完成']);
export function dailyTaskIds(user, records, canWrite) {
  const statusIds = new Set(records.filter(record => record.type === 'ControlledConcept' && dailyTaskStatuses.has(record.data.nameZh)).map(record => record.id));
  return records.filter(record => !record.archived && !record.deleted && !record.frozen && isA(record.type, 'Task')
    && record.data.ownedBy === user.personId && statusIds.has(record.data.currentStatus) && canWrite(user, record, records))
    .map(record => record.id);
}

const dailyContent = ({ progress, blockers }) => [progress && `工作进展\n${progress}`, blockers && `遇到的阻塞\n${blockers}`].filter(Boolean).join('\n\n');

export async function composeDailyReply(args, { run, currentArgs } = {}) {
  const { records, user, contextId, message, fields, canWrite } = args;
  if (!dailyTaskIds(user, records, canWrite).includes(contextId)) error(403, '请从本人负责的任务中选择填报对象');
  const original = { progress: text(message, '工作进展', false), blockers: text(fields?.blockers, '遇到的阻塞', false) };
  if (!original.progress && !original.blockers) error(400, '请填写工作进展或遇到的阻塞');
  if (!validCalendarDate(fields?.reportedDate)) error(400, '请填写有效的工作日期');
  const reply = assistantReply({ ...args, message: original.progress || original.blockers });
  const canReport = () => {
    const latest = currentArgs();
    return dailyTaskIds(latest.user, latest.records, latest.canWrite).includes(contextId);
  };
  if (currentArgs) currentAssistantStream()?.setPreviewCheck(canReport);
  const execute = run ?? (await import('./coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'daily-worklog', sessionId: reply.id,
    systemPrompt: '根据员工原始填报整理可直接使用的中文工作日报。只输出带 progress 和 blockers 字段的 JSON 对象，两个字段均为不含标题的正文字符串。保留任务实际完成情况、待办与阻塞细节，日期、工时和其他业务事实按原文表述。原文未填写的字段返回空字符串，正文总长度不超过 5800 字。',
    input: original,
  });
  const progress = original.progress && (typeof value?.progress === 'string' ? value.progress.trim() : '');
  if (currentArgs && !canReport()) error(409, '填报任务已有更新，请重新选择任务');
  const blockers = original.blockers && (typeof value?.blockers === 'string' ? value.blockers.trim() : '');
  const description = dailyContent({ progress, blockers });
  if ((original.progress && !progress) || (original.blockers && !blockers) || description.length > 6000) error(502, '日报正文未整理完成，请重新整理');
  reply.proposal.operations[0].data.description = description;
  reply.proposal.original = original;
  args.progress?.recordStep('已整理本轮日报正文', { source: '本人填写的进展和阻塞说明', action: '逐项保留已填写的内容，并核对整理后的正文',
    result: `已整理 ${[progress, blockers].filter(Boolean).length} 项填报内容，留待本人确认` });
  reply.runtime = runtime;
  reply.steps = [{ label: '已整理日报正文', status: 'completed' }, { label: '待核对日报内容', status: 'pending' }];
  return { reply, originalContent: dailyContent(original) };
}

function executeAssistant(capability, { records, user, contextId, message, fields = {}, canRead, canWrite, includeCostLedger = false, asOf, progress }) {
  if (!capability || (!capability.readOnly && user.role === 'viewer')) error(403, '请选择当前账号可以办理的事项');
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) error(400, '办理字段格式无效');
  const messageText = text(message, '消息');
  const visible = records.filter(item => !item.deleted && !archivedForBusiness(item) && canRead(user, item, records));
  const context = contextId && visible.find(item => item.id === contextId);
  if (contextId && (!context || !capability.contextTypes.some(type => isA(context.type, type)))) error(404, '请从列表重新选择适用的业务对象');
  if (!context && !capability.optionalContext) error(400, '请选择业务对象');
  if (!capability.readOnly && context && !canWrite(user, context, records)) error(403, '当前对象为只读，请选择可编辑的对象');
  const references = context ? [reference(context)] : [];
  const steps = [{ label: '核对角色与业务范围', status: 'completed' }, { label: '读取当前业务记录', status: 'completed' }];
  if (!capability.execute) error(400, '请选择对应的业务助手');
  capability.validate(fields);
  const type = capability.draftType;
  const draft = data => ({ kind: 'create', type, data: { entityId: type + '-' + randomUUID(), ownedBy: user.personId, ...data } });
  // 规则和草稿共用身份、业务范围和上下文校验，草稿再核对引用对象的版本。
  const { content, summary, operations = [], ...details } = capability.execute({
    fields, messageText, context, visible, references, user, progress, asOf, includeCostLedger,
    ...(type && { draft }),
    ...(capability.checkContext && { checked: capability.checkContext(context, records, user, canRead, canWrite) }),
  });
  const result = { id: randomUUID(), role: 'assistant', content, steps,
    references: [...new Map(references.map(item => [item.id, item])).values()], ...details };
  if (type && operations.length) {
    const targetIds = new Set(context ? [context.id] : []);
    for (const operation of operations) for (const [field, value] of Object.entries(operation.data)) if (catalog.relations[field]) list(value).forEach(id => targetIds.add(id));
    result.proposal = { id: randomUUID(), status: 'pending', summary, operations, catalogVersion: catalog.version, preconditions: [...targetIds].map(id => { const item = visible.find(record => record.id === id); if (!item) error(403, '草稿引用的对象不可访问'); return { id, version: item.version }; }), contextId: context?.id || null, recordIds: [] };
    steps.push({ label: '按填写内容整理业务草稿', status: 'completed' }, { label: '等待你确认保存', status: 'pending' });
  } else steps.push({ label: '汇总记录与引用出处', status: 'completed' });
  return result;
}

function checkVersion({ context, visible, references, progress, checked: release }) {
  const has = (record, field, value) => list(record.data[field]).includes(value);
  const revisions = visible.filter(item => item.type === 'RequirementRevision' && has(item, 'targetsVersion', context.id));
  const requirements = visible.filter(item => isA(item.type, 'Requirement') && (has(item, 'targetsVersion', context.id) || revisions.some(revision => revision.data.revisionOfRequirement === item.id)));
  const plans = visible.filter(item => item.type === 'TestPlan' && has(item, 'targetsVersion', context.id));
  const planIds = new Set(plans.map(plan => plan.id));
  const executions = visible.filter(item => item.type === 'TestExecution' && has(item, 'targetsVersion', context.id)
    && (!item.data.executionPlan || planIds.has(item.data.executionPlan)));
  const results = visible.filter(item => item.type === 'TestResult' && executions.some(execution => execution.id === item.data.resultOfExecution));
  const status = item => name(visible.find(candidate => candidate.id === item.data.currentStatus)) || '未记录';
  const blockers = visible.filter(item => item.type === 'Defect' && (has(item, 'blocks', context.id) || has(item, 'affects', context.id)) && !['已关闭', '已完成'].includes(status(item)));
  const tasks = visible.filter(item => isA(item.type, 'Task') && (has(item, 'targetsVersion', context.id) || has(item, 'deploysVersion', context.id) || requirements.some(requirement => has(item, 'addressesRequirement', requirement.id))));
  const rows = [...requirements, ...revisions, ...plans, ...executions, ...results, ...blockers, ...tasks];
  references.push(...rows.slice(0, 40).map(reference));
  const versionRelease = release.versionRelease;
  references.push(...release.references);
  progress?.recordStep('已核对版本关联和测试结果', {
    source: '可查看的需求修订、测试计划、执行记录和缺陷',
    action: '从目标版本找到测试执行，再按执行记录核对测试结果',
    ...(results.length && { path: '产品版本 → 针对该版本的测试执行 → 对应测试结果' }),
    result: `关联 ${requirements.length} 项需求、${plans.length} 份测试计划。${executions.length} 次执行产生 ${results.length} 条已登记结果，另有 ${blockers.length} 项相关缺陷尚未关闭`,
  });
  const content = `「${name(context)}」当前状态：${status(context)}。\n关联需求 ${requirements.length} 项、测试计划 ${plans.length} 项、测试执行 ${executions.length} 次、历次测试结果 ${results.length} 条、未关闭的相关缺陷 ${blockers.length} 项、实施任务 ${tasks.length} 项。${rows.length > 40 ? '\n下方列出前 40 条关联记录。' : ''}`;
  return { content, versionRelease };
}

function summarizeOperations({ visible, references, progress, asOf }) {
  const today = asOf ?? shanghaiDate();
  const byId = new Map(visible.map(item => [item.id, item]));
  const observations = monthlyIndicatorObservations(visible, today.slice(0, 7));
  const published = observations.filter(item => item.status === '已发布');
  const pending = observations.filter(item => item.status !== '已发布');
  const objectives = visible.filter(item => item.type === 'Objective');
  const projects = visible.filter(item => isA(item.type, 'Project'));
  const statusOf = item => name(byId.get(item.data.currentStatus)) || '';
  const activeProjects = projects.filter(item => !['已结项', '已关闭', '已归档'].includes(statusOf(item)));
  const pendingCount = pending.length ? `，另有 ${pending.length} 项无正式数值` : '';
  const overview = `截至 ${today} 的经营概况：本月已发布指标 ${published.length} 项${pendingCount}，目标 ${objectives.length} 项，在管项目 ${activeProjects.length} 项。`;
  const rows = [...published, ...pending].map(({ title, scope, period, status, value, unit, numerator, denominator, cutoff, inquiryObservationId }) => {
    const details = [scope, period, cutoff && `数据截至 ${cutoff}`,
      numerator !== null && denominator !== null && `${numerator}/${denominator}`].filter(Boolean);
    const line = `${title}：${value === null ? status : formatIndicatorValue(value, unit)}${details.length ? `（${details.join(' · ')}）` : ''}`;
    return { text: line, observationId: inquiryObservationId };
  });
  const goals = objectives.length ? `目标：${objectives.slice(0, 10).map(name).join('、')}` : '';
  const operationsBrief = { overview, rows, goals };
  const content = [overview, rows.length ? rows.map(row => `• ${row.text}`).join('\n') : '本月暂无指标观测。', goals].filter(Boolean).join('\n');
  for (const source of new Set([...observations.flatMap(item => item.references), ...objectives, ...activeProjects])) references.push(reference(source));
  progress?.recordStep('已汇总本月指标和项目概况', {
    source: '本月指标观测、目标和项目状态',
    action: '区分已发布和待核实的指标，并按状态统计在管项目',
    result: `已发布指标 ${published.length} 项，暂无正式值 ${pending.length} 项。目标 ${objectives.length} 项，在管项目 ${activeProjects.length} 项`,
  });
  return { content, operationsBrief };
}

function checkDeadlines({ context, visible, references, progress, asOf }) {
  const today = asOf ?? shanghaiDate();
  const day = date => {
    const value = typeof date === 'string' ? date.slice(0, 10) : '';
    return validCalendarDate(value) ? Math.round((Date.parse(value + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000) : null;
  };
  const statusOf = item => name(visible.find(candidate => candidate.id === item.data.currentStatus)) || '';
  const reminders = applicationReminders(visible).filter(({ application }) => !context || application.id === context.id);
  const openCases = new Map(reminders.map(({ application }) => [application.id, application]));
  const beforeSubmission = new Set(['草稿', '进行中', '待补材料', '已退回', '待审核', '待提交']);
  const followUps = reminders.filter(item => item.followUp);
  const filingDates = [];
  for (const { application, program, stage, followUp } of reminders) {
    if (!program || followUp || (application.data.currentStatus && !beforeSubmission.has(stage))) continue;
    const remaining = day(program.data.programDeadline);
    if (remaining !== null && (remaining <= 30 || context)) filingDates.push({ application, program, remaining });
  }
  const cases = reminders.filter(item => item.internalDue).map(item => item.application)
    .filter(item => day(item.data.internalDueOn) !== null && day(item.data.internalDueOn) <= 30);
  const overdue = cases.filter(item => day(item.data.internalDueOn) < 0);
  const upcoming = cases.filter(item => day(item.data.internalDueOn) >= 0)
    .sort((left, right) => day(left.data.internalDueOn) - day(right.data.internalDueOn));
  const remainingText = remaining => remaining < 0 ? `逾期 ${-remaining} 天` : remaining === 0 ? '今天到期' : `剩余 ${remaining} 天`;
  references.push(...[...overdue, ...upcoming].slice(0, 30).map(reference));
  let content = cases.length
    ? `截至 ${today}，逾期 ${overdue.length} 项、30 天内到期 ${upcoming.length} 项。\n`
      + [...overdue, ...upcoming].slice(0, 20).map(item =>
        `• ${name(item)}（${item.id}）：内部截止 ${item.data.internalDueOn}，${remainingText(day(item.data.internalDueOn))}`).join('\n')
    : '当前没有内部期限在 30 天内到期或逾期的未完成成果申报。';
  if (filingDates.length) {
    content += '\n\n申报批次：\n' + filingDates.sort((a, b) => a.remaining - b.remaining).map(({ application, program, remaining }) => {
      references.push(reference(application), reference(program));
      return `• ${name(application)} · ${name(program)}：批次申报截止 ${program.data.programDeadline}，${remainingText(remaining)}`;
    }).join('\n');
  }
  if (followUps.length) {
    content += '\n\n跟进主办方办理进度：\n' + followUps.map(({ application, program, receipt }) => {
      references.push(reference(application));
      if (program) references.push(reference(program));
      if (receipt) references.push(reference(receipt));
      return `• ${name(application)}${program ? ' · ' + name(program) : ''}${receipt ? ' · 回执编号 ' + receipt.data.receiptNumber : ''}`;
    }).join('\n');
  }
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
  progress?.recordStep('已核对申报期限与待答复事项', {
    source: '在办申报、关联批次、办理回执和审查轮次',
    action: '分别计算内部截止、批次截止和审查答复期限',
    ...(replies.length && { path: '申报案件 → 属于该案的审查轮次 → 答复截止日' }),
    result: `内部逾期 ${overdue.length} 案、30 天内到期 ${upcoming.length} 案。列出 ${filingDates.length} 个批次截止事项、${replies.length} 个待答复轮次`,
  });
  return { content };
}

function comparePeriodCosts({ context, visible, references, progress, fields, includeCostLedger }) {
  const start = fields.periodStart, end = fields.periodEnd;
  if (start > end) error(400, '请选择有效的期间开始和结束日期');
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
  const periods = new Map(visible.filter(item => item.type === 'TimePeriod').map(item => [item.id, item]));
  const budgets = [], pending = [];
  let partialBudgetPeriod = false;
  for (const budget of visible.filter(item => item.type === 'Budget' && item.frozen && status(item) === '已确认' && belongs(item))) {
    const linked = [...new Set(list(budget.data.inPeriod))];
    const period = linked.length === 1 ? periods.get(linked[0]) : null;
    const from = period?.data.periodStart, until = period?.data.periodEnd;
    if (!validCalendarDate(from) || !validCalendarDate(until) || from >= until) {
      pending.push(budget);
      references.push(reference(budget));
      for (const id of linked) if (periods.has(id)) references.push(reference(periods.get(id)));
    } else if (from <= end && until > start) {
      budgets.push(budget);
      references.push(reference(period));
      if (start > from || Date.parse(end) + 86_400_000 < Date.parse(until)) partialBudgetPeriod = true;
    }
  }
  const currencyOf = item => item.data.currency || '未标币种';
  const sum = items => items.reduce((result, item) => {
    const currency = currencyOf(item);
    result.set(currency, (result.get(currency) || 0) + (Number.isFinite(item.data.amount) ? item.data.amount : 0));
    return result;
  }, new Map());
  const actual = sum([...costs, ...allocations]);
  const planned = sum(budgets);
  const pendingCurrencies = new Set(pending.map(currencyOf));
  const currencies = new Set([...actual.keys(), ...planned.keys()]);
  const lines = [...currencies].map(currency => {
    const spent = actual.get(currency) || 0, budget = planned.get(currency) || 0;
    if (pendingCurrencies.has(currency)) return `${currency}：已确认成本 ${spent.toFixed(2)}，已归期预算 ${budget.toFixed(2)}，预算差额待核对`;
    if (!planned.has(currency)) return `${currency}：已确认成本 ${spent.toFixed(2)}，缺少本期同币种预算，无法计算差额`;
    const variance = (spent - budget).toFixed(2);
    return `${currency}：已确认成本 ${spent.toFixed(2)}，预算 ${budget.toFixed(2)}，差额 ${variance}（已确认成本减预算：${spent.toFixed(2)} − ${budget.toFixed(2)} = ${variance}）`;
  });
  references.push(...[...budgets, ...costs, ...allocations].map(reference));
  const costLedger = includeCostLedger && [...budgets, ...costs, ...allocations].map(item => {
    const { amount, currency, allocationRatio, confirmedDate, recordedAt, effectiveFrom, unitCode } = item.data;
    return { ...reference(item), amount, currency, allocationRatio, confirmedDate, recordedAt, effectiveFrom, unitCode };
  });
  let content = costs.length || allocations.length || budgets.length
    ? `「${name(context)}」${start} 至 ${end} 的期间成本：\n${lines.join('\n')}\n成本记录 ${costs.length} 条、分摊 ${allocations.length} 条、已确认预算 ${budgets.length} 条。`
    : `「${name(context)}」在 ${start} 至 ${end} ${pending.length ? '暂无可计入本期的成本和预算' : '没有已确认的成本或预算记录'}。`;
  progress?.recordStep('已按期间核算成本和预算', {
    source: '本项目的已确认成本、分摊、预算和统计期间',
    action: '按日期归期，排除成本已计入的重复分摊，再按币种比较预算',
    ...(budgets.length && { path: '项目 → 归属于项目的预算 → 预算关联的统计期间' }),
    result: `计入 ${costs.length} 条成本、${allocations.length} 条分摊和 ${budgets.length} 条预算。${pending.length} 条预算的归属期间待核对`,
  });
  if (partialBudgetPeriod) content += '\n预算按相交统计期间的全额列示。';
  if (pending.length) content += '\n预算归属期间待核对：' + pending.map(name).join('、') + '。请核对每项预算关联的统计期间及起止日期。';
  return { content, costPeriod: { periodStart: start, periodEnd: end }, ...(costLedger && { costLedger }) };
}

function checkContractQuote({ context, visible, references, progress, fields }) {
  const comparison = compareContractQuote(context, visible, fields.counterpartId);
  const content = comparison.content;
  references.push(...comparison.records.map(reference));
  progress?.recordStep('已查找同一客户的合同比对依据', {
    source: '所选单据和同一客户下可查看的报价、合同',
    action: '按客户关联查找对应单据，提取可用于比对的明细',
    result: comparison.summary,
  });
  return { content };
}

function traceImpact({ context, visible, references, progress }) {
  const byId = new Map(visible.map(item => [item.id, item]));
  const edges = visible.flatMap(item => Object.entries(item.data).flatMap(([key, value]) => catalog.relations[key] ? list(value).filter(id => byId.has(id)).map(id => ({ from: item.id, to: id, label: catalog.relations[key].name })) : []));
  const seen = new Set([context.id]), paths = [], queue = [{ id: context.id, depth: 0, path: [] }];
  while (queue.length && paths.length < 30) {
    const current = queue.shift(); if (current.depth >= 2) continue;
    for (const edge of edges.filter(item => item.from === current.id || item.to === current.id)) {
      const id = edge.from === current.id ? edge.to : edge.from;
      if (seen.has(id) || paths.length >= 30) continue;
      seen.add(id); const path = [...current.path, `${edge.from === current.id ? '正向' : '反向'}·${edge.label}`];
      paths.push({ id, path, via: current.id }); queue.push({ id, path, depth: current.depth + 1 });
    }
  }
  references.push(...paths.map(item => reference(byId.get(item.id))));
  const example = paths.find(item => item.path.length === 2) ?? paths[0];
  if (progress) {
    const kind = id => catalog.classes[byId.get(id).type]?.name || '业务记录';
    const relation = label => label.startsWith('反向·') ? '反查“' + label.slice(3) + '”' : '沿“' + label.slice(3) + '”';
    const route = example && [kind(context.id), relation(example.path[0]),
      ...(example.path.length === 2 ? [kind(example.via), relation(example.path[1])] : []), kind(example.id)];
    const direct = paths.filter(item => item.path.length === 1).length;
    progress.recordStep('已沿业务关联查找需求的影响范围', {
      source: '所选需求或修订，以及你可查看的业务记录', action: '先找直接关联，再查下一层。同一记录只计一次',
      ...(route && { path: route.join(' → ') }), result: `列出 ${direct} 条直接关联和 ${paths.length - direct} 条第二层关联`,
    });
  }
  const content = paths.length
    ? `「${name(context)}」两层内的关联记录如下，下方提供 ${paths.length} 条记录的入口。\n${paths.slice(0, 12).map(item => `• ${name(byId.get(item.id))}：${item.path.join(' → ')}`).join('\n')}`
    : `「${name(context)}」暂无关联记录。`;
  return { content };
}

export function visibleThread(thread, records, user, canRead, canReadSkillHistory = () => true,
  byId = new Map(records.map(record => [record.id, record]))) {
  const context = byId.get(thread.contextId);
  const scoped = usesRecordHistory(thread.capabilityId);
  const readableContext = context && !context.deleted && !archivedForBusiness(context) && canRead(user, context, records);
  const hiddenSource = (scoped || context) && thread.contextId && !readableContext;
  const readableOwner = owner => {
    const person = byId.get(owner.id);
    return person && !person.deleted && !person.archived && canRead(user, person, records);
  };
  const allowed = message => {
    const references = [...(message.references || []), ...(message.proposal?.preconditions || []),
      ...(message.knowledgeReadIds || []).map(id => ({ id })), ...(message.businessReadIds || []).map(id => ({ id }))];
    return !(hiddenSource || !canReadSkillHistory(user, { reuse: { skills: message.skillLoads } }, records) || references.some(ref => {
      const record = byId.get(ref.id);
      return !record || record.deleted || archivedForBusiness(record) || !canRead(user, record, records);
    }));
  };
  // 单条答复预览保留原有提示，历史会话只返回可见的完整问答。
  const turns = thread.id ? visibleTurns(thread.messages, allowed) : thread.messages;
  const messages = turns.map(({ replay: _replay, businessReplay: _businessReplay, ...message }) => {
    if (!thread.id && !allowed(message)) {
      return { id: message.id, role: message.role, content: '相关对象的访问权限已变更，请选择当前有权限的对象重新查询。', references: [], steps: [] };
    }
    message = withRecordedProgress(message, thread.capabilityId);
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
  return { ...thread, title: visibleTitle(thread, turns), contextId: readableContext ? context.id : null, messages };
}
