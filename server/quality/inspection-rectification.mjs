import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { randomUUID } from 'node:crypto';
import { catalog, isA } from '../ontology/catalog.mjs';
import { projectOwners } from '../projects/project-execution.mjs';
import { validCalendarDate } from '../../shared/time/time.mjs';
import { currentAssistantStream } from '../assistants/assistant-stream.mjs';

export const inspectionRectificationCapability = {
  id: 'inspection.rectify', label: '质量巡检整改助手', description: '根据巡检发现拟订整改要求和复验事项。',
  contextTypes: ['InspectionFinding'], fields: [],
};

const active = record => record && !record.archived && !record.deleted;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const text = value => typeof value === 'string' ? value.trim() : '';
const summaryOf = record => ({ id: record.id, title: record.data.nameZh || record.id });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

function sourceFor(finding, records, user, canRead, canWrite, scope = {}) {
  if (!active(finding) || finding.type !== 'InspectionFinding' || finding.frozen || !canWrite(user, finding, records)) return null;
  const byId = scope.byId ??= new Map(records.map(record => [record.id, record]));
  const statusOf = record => byId.get(record.data.currentStatus)?.data.nameZh || '草稿';
  if (!['草稿', '待处理'].includes(statusOf(finding)) || list(finding.data.resolvedBy).length) return null;
  const readable = record => active(record) && canRead(user, record, records);
  const inspection = byId.get(finding.data.foundDuring);
  if (!readable(inspection) || !isA(inspection.type, 'Inspection')) return null;
  const affected = list(finding.data.affects).map(id => byId.get(id)).filter(active);
  const inspected = list(inspection.data.inspectionOf).map(id => byId.get(id)).filter(active);
  const projectsOf = items => items.flatMap(record => {
    if (isA(record.type, 'Project')) return [record.id];
    if (isA(record.type, 'Task')) return list(record.data.taskInProject);
    return record.type === 'Deliverable' ? list(record.data.deliverableOf).filter(id => isA(byId.get(id)?.type, 'Project')) : [];
  });
  const affectedProjects = projectsOf(affected);
  const projectIds = new Set(affectedProjects.length ? affectedProjects : projectsOf(inspected));
  const visible = scope.visible ??= records.filter(readable);
  const candidates = scope.projects ??= visible.filter(record => isA(record.type, 'Project') && !record.frozen);
  const options = scope.options ??= new Map();
  const projects = [];
  for (const project of candidates) {
    if (projectIds.size && !projectIds.has(project.id)) continue;
    if (!options.has(project.id)) options.set(project.id, canWrite(user, project, records)
      ? { ...summaryOf(project), owners: projectOwners(project, visible) } : null);
    const option = options.get(project.id);
    if (option) projects.push(option);
  }
  if (!projects.some(project => project.owners.length)) return null;
  const evidence = list(finding.data.supportedBy).map(id => byId.get(id)).filter(readable);
  return { finding, inspection, affected: affected.filter(readable), evidence, projects, statusOf };
}

export function inspectionRectificationFindingIds(user, records, canRead, canWrite) {
  if (!isManagementRole(user.role)) return [];
  const scope = {};
  return records.filter(record => record.type === 'InspectionFinding' && sourceFor(record, records, user, canRead, canWrite, scope)).map(record => record.id);
}

function rectificationSource({ contextId, records, user, canRead, canWrite }) {
  if (!isManagementRole(user.role)) fail(403, '请由项目经理安排整改和复验');
  const finding = records.find(item => item.id === contextId);
  if (!active(finding) || finding.type !== 'InspectionFinding' || !canRead(user, finding, records)) fail(404, '请选择当前可查看的巡检发现');
  const source = sourceFor(finding, records, user, canRead, canWrite);
  if (!source) fail(409, '请选择尚未安排整改且有承接项目的巡检发现');
  return source;
}

function rectificationFields(input) {
  const title = text(input?.title), requirements = text(input?.requirements), verification = text(input?.verification);
  return title && title.length <= 160 && requirements && requirements.length <= 2000 && verification && verification.length <= 2000
    ? { title, requirements, verification } : null;
}

function rectificationFacts({ finding, inspection, affected, evidence, statusOf }) {
  return {
    finding: { ...summaryOf(finding), status: statusOf(finding), description: finding.data.description || '' },
    inspection: { ...summaryOf(inspection), status: statusOf(inspection) },
    affected: affected.map(record => ({ ...summaryOf(record), type: record.type })),
    evidence: evidence.map(record => ({ ...summaryOf(record), type: record.type, description: record.data.description || '' })),
  };
}

export async function reviewInspectionRectification(args, { run, currentArgs } = {}) {
  const initial = rectificationSource(args);
  const { finding, inspection, affected, evidence, projects } = initial;
  const source = rectificationFacts(initial);
  const snapshot = JSON.stringify([source, projects, finding.version]);
  const isCurrent = () => {
    const latest = rectificationSource(currentArgs());
    return snapshot === JSON.stringify([rectificationFacts(latest), latest.projects, latest.finding.version]);
  };
  if (currentArgs) currentAssistantStream()?.setPreviewCheck(isCurrent);
  const id = randomUUID();
  const execute = run ?? (await import('../assistants/coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'inspection-rectification', sessionId: id,
    systemPrompt: '你是研发巡检整改助手。依据巡检发现及所附证据，为一个整改任务拟订明确的整改要求和可执行的复验事项。写需要改变的业务结果、需要重新核对的操作和可观察的通过标准，围绕本次发现。只返回 JSON 对象 {"title":"整改任务名称","requirements":"整改要求","verification":"复验事项"}。整改及复验均写为待执行工作，真实整改和复验结论由责任人据实记录，负责人、承接项目和日期由项目经理确认。',
    input: { ...source, evidence: source.evidence.map(item => ({ ...item, description: item.description.slice(0, 3000) })) },
  });
  if (currentArgs && !isCurrent()) fail(409, '巡检或整改依据已有更新，请重新核对');
  const recommendation = rectificationFields(value);
  if (!recommendation) fail(502, '整改要求和复验事项未整理完成，请重新拟订');
  const referencedRecords = new Map([finding, inspection, ...affected, ...evidence].map(record => [record.id, record]));
  return { id, role: 'assistant', content: `已拟订「${source.finding.title}」的整改要求和复验事项。`, steps: [], runtime,
    references: [...referencedRecords.values()].map(record => ({ id: record.id, name: summaryOf(record).title, type: record.type })),
    inspectionRectification: { ...source, recommendation, projects },
    proposal: { id: randomUUID(), kind: inspectionRectificationCapability.id, status: 'pending', summary: '整改任务', operations: [],
      catalogVersion: catalog.version, contextId: finding.id, preconditions: [{ id: finding.id, version: finding.version }], recordIds: [] },
  };
}

export function prepareInspectionRectification(args, reviewed, followUp) {
  const { finding, evidence, projects } = rectificationSource(args);
  const project = projects.find(item => item.id === followUp?.projectId);
  if (!project || !reviewed.projects.some(item => item.id === project.id)) fail(403, '请选择当前可办理的承接项目');
  if (!project.owners.some(owner => owner.id === followUp.ownerId)) fail(400, '请选择该项目内的整改负责人');
  if (!validCalendarDate(followUp.plannedEnd)) fail(400, '请填写有效的整改期限');
  const fields = rectificationFields(followUp);
  if (!fields) fail(400, '请填写整改任务名称、整改要求及复验事项');
  return { kind: 'create', type: 'Task', data: {
    entityId: `Task-${randomUUID()}`, nameZh: fields.title, ownedBy: followUp.ownerId,
    description: `整改要求\n${fields.requirements}\n\n复验事项\n${fields.verification}`,
    taskInProject: project.id, plannedEnd: followUp.plannedEnd, aboutEntity: [finding.id], supportedBy: evidence.map(item => item.id),
  } };
}

export function inspectionRevision(args, source, fields = {}) {
  const { projects } = rectificationSource(args);
  const previous = source.inspectionRectification;
  const original = fields.recommendation ? rectificationFields(fields.recommendation) : previous.recommendation;
  if (!original) fail(400, '请填写整改任务名称、整改要求和复验事项');
  const { finding, inspection, affected, evidence, supplements = [] } = previous;
  let assignment = previous.assignment;
  if (fields.assignment) {
    const { projectId, ownerId, plannedEnd } = fields.assignment;
    const project = projects.find(item => item.id === projectId);
    if ((projectId && !project) || (ownerId && !project?.owners.some(owner => owner.id === ownerId))
      || (plannedEnd && !validCalendarDate(plannedEnd))) fail(400, '请核对承接项目、负责人和日期');
    assignment = { projectId: text(projectId), ownerId: text(ownerId), plannedEnd: text(plannedEnd) };
  }
  return {
    previous: { inspectionRectification: { ...previous, recommendation: original, assignment } },
    facts: { finding, inspection, affected, evidence, supplements, current: original },
    format: '区分已登记发现、原有证据与经办人在对话中补充的现场事实，不能说已复验。changes 是对象，只放明确要求修改的 title、requirements、verification 字段，其他字段逐字保留。纯追问返回空对象。',
    apply(changes, question) {
      if (!changes || Array.isArray(changes) || typeof changes !== 'object'
        || Object.keys(changes).some(key => !['title', 'requirements', 'verification'].includes(key))) fail(502, '整改修改内容不完整，请重试');
      if (!Object.keys(changes).length) return null;
      const recommendation = rectificationFields({ ...original, ...changes });
      if (!recommendation) fail(502, '整改要求或复验事项不完整，请重试');
      return { inspectionRectification: { ...previous, recommendation, supplements: [...supplements, question],
        assignment } };
    },
  };
}
