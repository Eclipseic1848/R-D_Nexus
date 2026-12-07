import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { randomUUID } from 'node:crypto';
import { catalog, isA } from '../ontology/catalog.mjs';
import { projectOwners } from '../projects/project-execution.mjs';
import { validCalendarDate } from '../../shared/time/time.mjs';
import { currentAssistantStream } from '../assistants/assistant-stream.mjs';
import { restoreModelText } from '../assistants/model-stream.mjs';

export const changeImpactCapability = {
  id: 'requirement.change-impact', label: '需求变更影响助手', description: '对比需求修订，核对受影响的任务、用例与交付承诺。',
  contextTypes: ['ChangeRequest'], fields: [],
};

const active = record => record && !record.deleted && !record.archived;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const summaryOf = record => ({ id: record.id, title: record.data.nameZh || record.id });
const text = value => typeof value === 'string' ? value.trim() : '';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const revisionOf = record => ({ ...summaryOf(record), versionLabel: record.data.versionLabel || '',
  description: record.data.description || '', acceptanceCriteria: record.data.acceptanceCriteria || '' });

function edge(record, relation, toId) {
  return { fromId: record.id, toId, relation, label: catalog.relations[relation].name };
}

function linksTo(record, relations, targets) {
  return relations.flatMap(relation => list(record.data[relation]).filter(id => targets.has(id)).map(id => edge(record, relation, id)));
}

function affectedRecords(records, anchors) {
  const impacts = new Map();
  const add = (record, type, evidence) => {
    if (!evidence.length) return;
    const unique = new Map(evidence.map(item => [`${item.fromId}/${item.relation}/${item.toId}`, item]));
    impacts.set(record.id, { ...summaryOf(record), type, evidence: [...unique.values()] });
  };
  const tasks = records.filter(record => isA(record.type, 'Task'));
  for (const task of tasks) add(task, 'Task', linksTo(task, ['addressesRequirement', 'aboutEntity', 'supportedBy'], anchors));
  for (const test of records.filter(record => record.type === 'TestCase')) {
    add(test, 'TestCase', linksTo(test, ['coversRequirement', 'tracesRequirement', 'aboutEntity', 'supportedBy'], anchors));
  }

  const deliverableTargets = new Set([...anchors, ...impacts.keys()]);
  const deliveringTasks = tasks.filter(task => impacts.has(task.id));
  const deliverables = records.filter(record => record.type === 'Deliverable');
  for (const deliverable of deliverables) {
    const links = linksTo(deliverable, ['aboutEntity', 'supportedBy', 'validatedBy'], deliverableTargets);
    const production = deliveringTasks.filter(task => list(task.data.produces).includes(deliverable.id));
    const chain = [...links.flatMap(link => impacts.get(link.toId)?.evidence || []), ...production.flatMap(task => impacts.get(task.id).evidence)];
    add(deliverable, 'Deliverable', [...links, ...production.map(task => edge(task, 'produces', deliverable.id)), ...chain]);
  }

  const delivering = deliverables.filter(deliverable => impacts.has(deliverable.id));
  const obligationTargets = new Set([...anchors, ...delivering.map(record => record.id)]);
  for (const obligation of records.filter(record => record.type === 'ContractObligation')) {
    const links = linksTo(obligation, ['addressesRequirement', 'aboutEntity', 'supportedBy'], obligationTargets);
    const target = new Set([obligation.id]);
    const promises = delivering.flatMap(deliverable => linksTo(deliverable, ['deliverableOf', 'aboutEntity'], target));
    const chain = [...links.flatMap(link => impacts.get(link.toId)?.evidence || []), ...promises.flatMap(link => impacts.get(link.fromId).evidence)];
    add(obligation, 'ContractObligation', [...links, ...promises, ...chain]);
  }
  return [...impacts.values()];
}

function changeSource({ records, user, contextId, canRead, canWrite }) {
  if (!isManagementRole(user.role)) fail(403, '请由项目经理核对需求变更影响');
  const readable = records.filter(record => active(record) && canRead(user, record, records));
  const byId = new Map(readable.map(record => [record.id, record]));
  const change = byId.get(contextId);
  if (change?.type !== 'ChangeRequest') fail(404, '请选择当前可查看的变更申请');
  const candidate = list(change.data.aboutEntity).map(id => byId.get(id)).find(item => item?.type === 'RequirementRevision');
  const baseline = byId.get(list(candidate?.data.supersedes)[0]);
  const requirement = byId.get(candidate?.data.revisionOfRequirement);
  if (baseline?.type !== 'RequirementRevision' || !requirement || !isA(requirement.type, 'Requirement')
      || baseline.id === candidate.id || baseline.data.revisionOfRequirement !== requirement.id) {
    fail(409, '变更申请尚未关联同一需求的原修订和候选修订');
  }
  const anchors = new Set([change.id, requirement.id, baseline.id, candidate.id]);
  const impacts = affectedRecords(readable, anchors);
  const projectIds = new Set(impacts.flatMap(item => {
    const record = byId.get(item.id);
    return item.type === 'Task' ? list(record.data.taskInProject) : item.type === 'Deliverable' ? list(record.data.deliverableOf) : [];
  }));
  const projects = canWrite(user, change, records) ? readable.filter(record => isA(record.type, 'Project')
    && (projectIds.has(record.id) || linksTo(record, ['addressesRequirement', 'aboutEntity'], anchors).length)
    && !record.frozen && canWrite(user, record, records))
    .map(record => ({ ...summaryOf(record), owners: projectOwners(record, readable) })) : [];
  const statusOf = record => byId.get(record.data.currentStatus)?.data.nameZh || '草稿';
  return { change, requirement, baseline, candidate, impacts, projects, byId, statusOf };
}

function changeComparison({ change, requirement, baseline, candidate, impacts, projects, statusOf }) {
  return { change: { ...summaryOf(change), status: statusOf(change) }, requirement: summaryOf(requirement),
    baseline: revisionOf(baseline), candidate: revisionOf(candidate), impacts, projects };
}

export async function reviewRequirementChange(args, { run, currentArgs } = {}) {
  const initial = changeSource(args);
  const { change, requirement, baseline, candidate, impacts, projects, byId } = initial;
  const comparison = changeComparison(initial);
  const snapshot = JSON.stringify([comparison, text(change.data.description)]);
  const isCurrent = () => {
    const latest = changeSource(currentArgs());
    return snapshot === JSON.stringify([changeComparison(latest), text(latest.change.data.description)]);
  };
  if (currentArgs) currentAssistantStream()?.setPreviewCheck(isCurrent);
  const types = [...new Set(impacts.map(item => item.type))];
  const suggestionsExample = Object.fromEntries(types.map(type => [type, '填写本类对象的跟进建议']));
  const format = currentAssistantStream()
    ? '先按下列行结构直接写答复。每句单独换行，较长句按语意分开，空行分段。正文用业务名称和中文引号。\n'
      + '[答复]\n概括范围变化。\n列出新增的验收条件。\n说明仍沿用的要求。\n\n解释对任务和用例的影响。\n'
      + '[办理结果]\n' + JSON.stringify({ suggestions: suggestionsExample }, null, 2)
    : '返回一个 JSON 对象：\n' + JSON.stringify({
      summary: '概括范围、验收条件和影响。', suggestions: suggestionsExample,
    }, null, 2);
  const id = randomUUID();
  const execute = run ?? (await import('../assistants/coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'requirement-change-impact', sessionId: id,
    systemPrompt: '你是需求变更影响助手。根据两版文字说明范围和验收条件的实际变化，文字缺失时说明该版未填写。为实际受影响的每种对象写一条可执行建议。suggestions 的键逐字沿用示例给出的类别标识，保留所有键。负责人、期限和审批结论由经办人确定。\n' + format,
    input: { baseline: comparison.baseline, candidate: comparison.candidate, reason: text(change.data.description), impactTypes: types,
      impacts: impacts.map(({ id, type, title }) => ({ id, type, title })) },
  });
  if (currentArgs && !isCurrent()) fail(409, '需求变更依据已有更新，请重新核对');
  const { summary: modelSummary } = restoreModelText(value ?? {}, ['summary']);
  const modelSuggestions = restoreModelText(value?.suggestions ?? {}, types);
  const summary = text(modelSummary);
  const suggestions = Object.fromEntries(types.map(type => [type, text(modelSuggestions[type]).slice(0, 1200)]));
  if (!summary || Object.values(suggestions).some(value => !value)) fail(502, '变更影响未整理完成，请重新核对');
  const referenceIds = new Set([change.id, requirement.id, baseline.id, candidate.id, ...projects.map(project => project.id),
    ...impacts.flatMap(item => [item.id, ...item.evidence.flatMap(link => [link.fromId, link.toId])])]);
  const references = [...referenceIds].map(id => ({ id, name: summaryOf(byId.get(id)).title, type: byId.get(id).type }));
  return { id, role: 'assistant', content: `已核对「${comparison.requirement.title}」的新旧修订。`, steps: [], references, runtime,
    changeImpact: { ...comparison, summary: summary.slice(0, 1200), suggestions },
    ...(impacts.length && projects.some(project => project.owners.length) && { proposal: {
      id: randomUUID(), kind: changeImpactCapability.id, status: 'pending', summary: '需求变更跟进任务', operations: [],
      catalogVersion: catalog.version, contextId: change.id, preconditions: [], recordIds: [],
    } }),
  };
}

export function changeImpactRevision(args, source, fields = {}) {
  const { change, baseline, candidate, impacts, projects, byId } = changeSource(args);
  const previous = source.changeImpact;
  const [exampleType] = Object.keys(previous.suggestions);
  let assignment = previous.assignment;
  if (fields.assignment) {
    const { projectId, sourceId, ownerId, plannedEnd, description } = fields.assignment;
    const project = projects.find(item => item.id === projectId), impact = impacts.find(item => item.id === sourceId);
    if ((projectId && !project) || (sourceId && !impact) || (ownerId && !project?.owners.some(owner => owner.id === ownerId))
      || (plannedEnd && !validCalendarDate(plannedEnd)) || text(description).length > 2000) fail(400, '请核对跟进措施、依据、项目、负责人和期限');
    assignment = { projectId: text(projectId), sourceId: text(sourceId), ownerId: text(ownerId), plannedEnd: text(plannedEnd),
      ...(typeof description === 'string' && description !== previous.suggestions[impact?.type] && { description: text(description) }) };
  }
  return {
    previous: { changeImpact: { ...previous, assignment } },
    sourceIds: impacts.flatMap(item => [item.id, ...item.evidence.flatMap(edge => [edge.fromId, edge.toId])]),
    facts: { change: summaryOf(change), baseline: revisionOf(baseline), candidate: revisionOf(candidate),
      reason: text(change.data.description), impacts: impacts.map(item => ({ ...item,
        plannedEnd: byId.get(item.id).data.plannedEnd, description: text(byId.get(item.id).data.description).slice(0, 1500) })),
      summary: previous.summary, suggestions: previous.suggestions },
    format: '结合实际任务、用例、交付项、合同义务及其关联说明回答追问；追问先跟哪项时给出依据，按需引用具体对象。'
      + '问经办人在业务记录中要填什么时，对照两版范围与验收原文，回答实际要求的业务字段；问修订表本身改了哪里时，回答发生变化的栏目。'
      + '纯查询返回空 changes。答复中说明做了什么，changes 只放指定栏目的新内容。保留的栏目直接省略。'
      + '只改影响摘要时，给出唯一定位的原文和替换文字：{"changes":{"summary":{"before":"原摘要中的连续原文","after":"替换后的业务表述"}}}。'
      + (exampleType ? '只改跟进建议时，按 facts.suggestions 的实际类别填写，例如：'
        + JSON.stringify({ changes: { suggestions: { [exampleType]: '新的跟进建议' } } }) + '。' : ''),
    apply(changes) {
      if (!changes || Array.isArray(changes) || typeof changes !== 'object'
        || Object.keys(changes).some(key => !['summary', 'suggestions'].includes(key))) fail(502, '变更建议修改内容不完整，请重试');
      const edits = changes.suggestions ?? {};
      if (typeof edits !== 'object' || Array.isArray(edits) || Object.entries(edits).some(([key, value]) =>
        !Object.hasOwn(previous.suggestions, key) || !text(value) || value.length > 1200))
        fail(502, '未能核对所修改的变更建议，请重试');
      let summary = previous.summary;
      if (Object.hasOwn(changes, 'summary')) {
        const { before, after } = changes.summary ?? {};
        if (!text(before) || typeof after !== 'string' || !summary.includes(before) || summary.indexOf(before) !== summary.lastIndexOf(before))
          fail(502, '未能在原影响摘要中定位本次修改，请重试');
        summary = summary.replace(before, () => after);
        if (!text(summary) || summary.length > 1200) fail(502, '修改后的影响摘要为空或过长，请重试');
      }
      if (summary === previous.summary && !Object.keys(edits).length) return null;
      return { changeImpact: { ...previous, assignment, summary,
        suggestions: { ...previous.suggestions, ...edits } } };
    },
  };
}

export function prepareChangeFollowUp(args, reviewed, followUp) {
  const { change, requirement, baseline, candidate, impacts, projects, statusOf } = changeSource(args);
  if (statusOf(change) !== '已批准' || statusOf(candidate) !== '已批准') fail(409, '请先批准这条需求变更');
  if (reviewed.requirement.id !== requirement.id || [baseline, candidate].some((record, index) => {
    const before = index ? reviewed.candidate : reviewed.baseline;
    const current = revisionOf(record);
    return ['id', 'versionLabel', 'description', 'acceptanceCriteria'].some(key => before[key] !== current[key]);
  })) fail(409, '需求修订内容已变更，请重新核对影响');
  if (!reviewed.impacts.some(item => item.id === followUp?.sourceId) || !impacts.some(item => item.id === followUp.sourceId)) fail(400, '请选择本次核对的受影响对象');
  const project = projects.find(item => item.id === followUp.projectId);
  if (!project || !reviewed.projects.some(item => item.id === project.id)) fail(403, '请选择当前可办理的关联项目');
  if (!project.owners.some(owner => owner.id === followUp.ownerId)) fail(400, '请选择该项目内的负责人');
  if (!validCalendarDate(followUp.plannedEnd)) fail(400, '请填写有效的跟进截止日期');
  const title = text(followUp.title), description = text(followUp.description);
  if (!title || title.length > 160) fail(400, '请填写 1 至 160 字的跟进任务名称');
  if (!description || description.length > 2000) fail(400, '请填写 1 至 2000 字的跟进措施');
  return { kind: 'create', type: 'Task', data: {
    entityId: `Task-${randomUUID()}`, nameZh: title, description, ownedBy: followUp.ownerId,
    plannedEnd: followUp.plannedEnd, taskInProject: project.id, addressesRequirement: [requirement.id],
    aboutEntity: [change.id, baseline.id, candidate.id, followUp.sourceId],
  } };
}
