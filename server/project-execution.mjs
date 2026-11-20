import { isManagementRole } from '../shared/account-roles.mjs';
import { randomUUID } from 'node:crypto';
import { catalog, isA } from './catalog.mjs';
import { shanghaiDate, validCalendarDate } from './time.mjs';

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
  const reply = {
    id: randomUUID(), role: 'assistant', steps: [],
    content: `已核对「${risk.title}」的进展和风险。`,
  };
  const evidenceIds = new Set([project.id, risk.id, ...logs.map(log => log.id), ...milestones.map(item => item.id)]);
  reply.references = [...evidenceIds].map(id => ({ id, name: titleOf(byId.get(id)), type: byId.get(id).type }));

  const execute = run ?? (await import('./coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'project-execution', sessionId: reply.id,
    systemPrompt: '你是研发项目执行助手。根据该任务的状态和日期、该任务的日报及关联里程碑，整理风险和一条具体跟进措施。只返回 JSON 对象 {"assessment":"风险判断","suggestion":"跟进建议"}。用日报状态区分已确认和待确认进展，资料为空时说明该任务待核对的内容。关联里程碑的日期和状态是经理核对影响的线索，影响与前置关系作为待核对事项。由项目经理决定具体跟进人和日期。风险和建议各控制在 400 字内。',
    input: {
      asOf, project: summaryOf(project),
      task: {
        id: risk.id, title: risk.title, status: risk.status, plannedEnd: risk.plannedEnd, delayed: risk.delayed, blocked: risk.blocked,
        logs: logs.slice(0, 5).map(({ description, ...log }) => ({ ...log, description: description.slice(0, 1200) })),
        milestones: milestones.filter(milestone => risk.milestoneIds.includes(milestone.id)),
      },
    },
  });
  const assessment = typeof value?.assessment === 'string' ? value.assessment.trim() : '';
  const suggestion = typeof value?.suggestion === 'string' ? value.suggestion.trim() : '';
  if (!assessment || !suggestion) fail(502, '风险建议未整理完成，请重新核对任务');
  reply.execution = { asOf, project: summaryOf(project), owners, milestones,
    risks: [{ ...risk, logs, assessment: assessment.slice(0, 1200), suggestion: suggestion.slice(0, 1200) }] };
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
    ...selected.logs.slice(0, 5).filter(log => byId.get(log.id)?.data.workFor === selected.id).map(log => log.id),
    ...selected.milestoneIds.filter(id => current.milestoneIds.includes(id)),
  ];
  return { kind: 'create', type: 'Task', data: {
    entityId: `Task-${randomUUID()}`, nameZh: title, description, taskInProject: project.id,
    aboutEntity: [selected.id], supportedBy,
    ownedBy: followUp.ownerId, plannedEnd: followUp.plannedEnd,
  } };
}
