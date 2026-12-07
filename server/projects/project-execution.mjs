import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { defineTool } from 'coremind-ai';
import { randomUUID } from 'node:crypto';
import { catalog, isA } from '../ontology/catalog.mjs';
import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';
import { modelReplyExample } from '../assistants/coremind-runtime.mjs';
import { currentAssistantStream } from '../assistants/assistant-stream.mjs';

export const projectExecutionCapability = {
  id: 'project.execution', label: '项目执行与风险助手', description: '核对任务进展、交期和里程碑，安排风险跟进。', contextTypes: ['Project'], fields: [],
};

const active = record => record && !record.deleted && !record.archived;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const titleOf = record => record.data.nameZh || record.id;
const summaryOf = record => ({ id: record.id, title: titleOf(record) });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const finished = new Set(['已完成', '已验收', '已关闭', '已取消', '已终止', '已作废', '已结项']);
const blockedStates = new Set(['已阻塞', '受阻']);

export function projectOwners(project, readable) {
  const ownerIds = new Set([project.data.ownedBy, ...list(project.data.participatedBy)]);
  for (const record of readable) {
    if ((isA(record.type, 'Task') && record.data.taskInProject === project.id)
      || (record.type === 'Milestone' && record.data.milestoneOf === project.id)) ownerIds.add(record.data.ownedBy);
  }
  return readable.filter(record => record.type === 'Person' && ownerIds.has(record.id)).map(summaryOf);
}

function executionSource({ records, user, contextId, canRead, canWrite }) {
  if (!isManagementRole(user.role)) fail(403, '请由项目经理核对项目进展');
  const readable = records.filter(record => active(record) && canRead(user, record, records));
  const byId = new Map(readable.map(record => [record.id, record]));
  const project = byId.get(contextId);
  if (!project || !isA(project.type, 'Project')) fail(404, '请选择当前可查看的项目');
  if (project.frozen || !canWrite(user, project, records)) fail(403, '请从本人负责的项目中选择');
  const statusOf = record => byId.get(record.data.currentStatus)?.data.nameZh || '草稿';
  const taskRecords = readable.filter(record => isA(record.type, 'Task') && record.data.taskInProject === project.id);
  const milestoneRecords = readable.filter(record => record.type === 'Milestone' && record.data.milestoneOf === project.id);
  const owners = projectOwners(project, readable);
  const asOf = shanghaiDate();
  const timeline = record => ({ ...summaryOf(record), status: statusOf(record), plannedEnd: record.data.plannedEnd || '' });
  const risks = taskRecords.flatMap(record => {
    const item = timeline(record);
    if (finished.has(item.status) || (item.status === '草稿' && !record.data.ownedBy)) return [];
    const delayed = validCalendarDate(item.plannedEnd) && item.plannedEnd < asOf;
    const blocked = blockedStates.has(item.status);
    if (!delayed && !blocked) return [];
    const milestoneIds = milestoneRecords.filter(milestone => list(record.data.aboutEntity).includes(milestone.id)
      || list(milestone.data.aboutEntity).includes(item.id)).map(milestone => milestone.id);
    return [{ ...item, version: record.version, ownerId: owners.some(owner => owner.id === record.data.ownedBy) ? record.data.ownedBy : '', delayed, blocked, milestoneIds }];
  });
  return { project, byId, asOf, owners, risks, milestones: milestoneRecords.map(timeline), statusOf };
}

export function projectExecutionCandidates(args) {
  const { project, risks } = executionSource(args);
  return {
    project: summaryOf(project),
    risks: risks.map(({ id, title, status, plannedEnd, ownerId, delayed, blocked }) => ({ id, title, status, plannedEnd, ownerId, delayed, blocked })),
  };
}

export async function reviewProjectExecution(args, { run } = {}) {
  const { project, byId, asOf, owners, risks, milestones, statusOf } = executionSource(args);
  const risk = risks.find(item => item.id === args.fields?.taskId);
  if (!risk) fail(400, '请选择当前延期或受阻的任务');
  const logs = [...byId.values()].filter(log => isA(log.type, 'WorkLog') && log.data.workFor === risk.id)
    .sort((left, right) => (right.data.reportedDate || '').localeCompare(left.data.reportedDate || ''))
    .map(log => ({ ...summaryOf(log), status: statusOf(log), reportedDate: log.data.reportedDate || '', description: log.data.description || '' }));
  const issues = [...byId.values()].filter(item => item.type === 'Issue' && list(item.data.affects).includes(risk.id))
    .map(item => ({ ...summaryOf(item), status: statusOf(item), description: (item.data.description || '').slice(0, 2000) }));
  const reply = {
    id: randomUUID(), role: 'assistant', steps: [],
    content: `已核对「${risk.title}」的进展和风险。`,
  };
  const task = byId.get(risk.id);
  const owner = owners.find(person => person.id === risk.ownerId);
  const findings = [...byId.values()].filter(item => item.type === 'InspectionFinding'
    && (list(task.data.aboutEntity).includes(item.id) || list(item.data.resolvedBy).includes(task.id)))
    .map(item => ({ ...summaryOf(item), description: (item.data.description || '').slice(0, 2000) }));
  const evidenceIds = new Set([project.id, risk.id, ...(owner ? [owner.id] : []), ...findings.map(item => item.id), ...logs.map(log => log.id), ...milestones.map(item => item.id), ...issues.slice(0, 5).map(item => item.id)]);
  const execute = run ?? (await import('../assistants/coremind-runtime.mjs')).runCoreMindJson;
  const deliveries = [...byId.values()].filter(item => item.type === 'Deliverable'
    && list(item.data.deliverableOf).includes(project.id)).map(item => ({ ...summaryOf(item), status: statusOf(item), plannedEnd: item.data.plannedEnd }));
  const linked = milestones.filter(item => risk.milestoneIds.includes(item.id));
  const countedIds = new Set();
  if (args.checkPreviewSources) currentAssistantStream()?.setPreviewCheck(() => {
    const ids = new Set([...evidenceIds, ...countedIds]);
    for (const id of ids) {
      const statusId = byId.get(id)?.data.currentStatus;
      if (byId.has(statusId)) ids.add(statusId);
    }
    args.checkPreviewSources([...ids]);
    return true;
  });
  const readProgress = defineTool({ name: 'read_project_progress', description: '查看所选任务登记的阻塞问题及原因、日报、关联里程碑，或核对同项目交付情况。', effect: { operations: ['read'], reversible: true },
    parameters: { type: 'object', properties: { category: { type: 'string', enum: ['issues', 'logs', 'milestones', 'deliveries'] }, offset: { type: 'integer', minimum: 0 } }, required: ['category'], additionalProperties: false },
    execute: ({ category, offset = 0 }) => {
      const entries = { issues, logs, milestones: linked, deliveries }[category] || [];
      const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
      const rows = entries.slice(start, start + 12).map(item => ({ ...item, ...(item.description && { description: item.description.slice(0, 2000) }) }));
      args.checkSources?.([project.id, risk.id, ...rows.map(item => item.id)]);
      for (const item of entries) countedIds.add(item.id);
      for (const item of rows) evidenceIds.add(item.id);
      return { total: entries.length, rows };
    } });
  const { value, runtime } = await execute({
    assistantId: 'project-execution', sessionId: reply.id,
    systemPrompt: '你是研发项目执行助手。结合用户问题、前文和最新补充解释原因与交期影响，可调用 read_project_progress 核对任务日报、关联里程碑及本项目交付。按任务当前登记的负责人、项目和日期核对原整改要求，区分已登记的任务安排与待经理确认的新跟进安排。涉及交付依赖时区分已登记的关联和推测。区分用户报告、已确认进展和待确认内容；依据不足时指出最需要核对的事项。直接给出自然中文答复，以及供确认的风险判断和跟进措施。只返回 JSON 对象 {"answer":'
      + modelReplyExample('先说明任务现状。', '指出登记的依据，', '再说明交期影响，', '以及待核实事项。')
      + ',"assessment":"风险判断","suggestion":"具体跟进措施","composerPrediction":"这项风险可以从哪条工作记录核对？"}。追问示例仅用于说明格式，请结合实际风险和已核对的依据填写。',
    tools: [readProgress],
    input: {
      question: args.message, history: args.history || [],
      asOf, project: summaryOf(project),
      task: {
        id: risk.id, title: risk.title, status: risk.status, plannedEnd: risk.plannedEnd, delayed: risk.delayed, blocked: risk.blocked,
        owner, description: (task.data.description || '').slice(0, 6000), findings,
        issues: issues.slice(0, 5),
        logs: logs.slice(0, 5).map(({ description, ...log }) => ({ ...log, description: description.slice(0, 1200) })),
        milestones: milestones.filter(milestone => risk.milestoneIds.includes(milestone.id)),
      },
    },
  });
  const assessment = typeof value?.assessment === 'string' ? value.assessment.trim() : '';
  const suggestion = typeof value?.suggestion === 'string' ? value.suggestion.trim() : '';
  if (!assessment || !suggestion) fail(502, '风险建议未整理完成，请重新核对任务');
  reply.content = typeof value.answer === 'string' && value.answer.trim() ? value.answer.trim() : assessment;
  reply.references = [...evidenceIds].map(id => ({ id, name: titleOf(byId.get(id)), type: byId.get(id).type }));
  reply.execution = { asOf, project: summaryOf(project), owners, milestones,
    risks: [{ ...risk, logs, issueIds: issues.filter(item => evidenceIds.has(item.id)).map(item => item.id), assessment: assessment.slice(0, 1200), suggestion: suggestion.slice(0, 1200) }] };
  reply.runtime = runtime;
  reply.proposal = {
    id: randomUUID(), kind: projectExecutionCapability.id, status: 'pending', summary: '项目风险跟进任务', operations: [],
    catalogVersion: catalog.version, contextId: project.id, preconditions: [{ id: project.id, version: project.version }], recordIds: [],
  };
  return reply;
}

export function prepareProjectFollowUp(args, reviewed, followUp) {
  const { project, byId, owners, risks } = executionSource(args);
  const selected = reviewed.risks.find(item => item.id === followUp?.taskId);
  if (!selected) fail(400, '请选择本次核对的风险任务');
  const current = risks.find(item => item.id === selected.id);
  if (!current || current.version !== selected.version) fail(409, '相关任务进展已更新，请重新核对项目');
  if (!owners.some(owner => owner.id === followUp.ownerId)) fail(400, '请选择项目内的跟进负责人');
  if (!validCalendarDate(followUp.plannedEnd)) fail(400, '请填写有效的跟进截止日期');
  const title = typeof followUp.title === 'string' ? followUp.title.trim() : '';
  const description = typeof followUp.description === 'string' ? followUp.description.trim() : '';
  if (!title || title.length > 160) fail(400, '请填写 1 至 160 字的跟进任务名称');
  if (!description || description.length > 2000) fail(400, '请填写 1 至 2000 字的跟进措施');
  const supportedBy = [
    ...(selected.issueIds || []).filter(id => byId.get(id)?.type === 'Issue' && list(byId.get(id).data.affects).includes(selected.id)),
    ...selected.logs.slice(0, 5).filter(log => byId.get(log.id)?.data.workFor === selected.id).map(log => log.id),
    ...selected.milestoneIds.filter(id => current.milestoneIds.includes(id)),
  ];
  return { kind: 'create', type: 'Task', data: {
    entityId: `Task-${randomUUID()}`, nameZh: title, description, taskInProject: project.id,
    aboutEntity: [selected.id], supportedBy,
    ownedBy: followUp.ownerId, plannedEnd: followUp.plannedEnd,
  } };
}
