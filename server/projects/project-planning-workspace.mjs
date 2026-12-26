import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { projectPlanReplyText } from '../../shared/assistants/planning-reply-text.mjs';
import { randomUUID } from 'node:crypto';
import { isA } from '../ontology/catalog.mjs';
import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { generateProjectPlan, planningBasis, prepareProjectPlan } from './project-planning.mjs';
import { conversationPage, includeConversation } from '../conversations/conversation-page.mjs';

const titleOf = record => record.data.nameZh || record.id;
const time = () => new Date().toISOString();
const active = record => !record.archived && !record.deleted;
const approved = new Set(['已批准', '已确认', '已实施', '已验收', '已冻结', '生效']);
export const approvedRevision = (record, records) => record.type === 'RequirementRevision'
  && (record.frozen || approved.has(records.find(status => status.id === record.data.currentStatus)?.data.nameZh));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function confirmedView(thread) {
  const savedAt = thread?.receipt?.savedAt;
  if (!savedAt || thread.updatedAt === savedAt) return thread;
  // 旧会话可能在确认后被覆盖，原办理回执与业务记录仍可回查。
  return { ...thread, plan: null, messages: thread.messages.filter(message => message.createdAt <= savedAt) };
}

export function createProjectPlanningWorkspace({ store, canRead, canWrite, prepareCreate, commit, digest, getVersionPlan,
  canReadOrigin = () => true, canReadSkillHistory = () => true, generate = generateProjectPlan }) {
  const busy = new Set();
  const canConfirm = user => (user.role === 'admin' || isManagementRole(user.role));
  function usableThread(user, thread, requirementId, { source, revisionOnly }, records) {
    if (thread?.kind !== 'project-planning' || thread.requirementId !== requirementId || !canReadSkillHistory(user, thread, records)) return null;
    if (source.project && thread.basisIds?.some(id => !source.records.some(item => item.id === id))) return null;
    return !revisionOnly || (thread.revisionOnly === true && thread.basisRevisionId === source.revision.id) ? thread : null;
  }
  function history(user, requirementId, data, before, records) {
    return conversationPage(before, options => store.threads(user.id, 'project-planning', null, null, { requirementId, ...options }),
      thread => confirmedView(usableThread(user, thread, requirementId, data, records)));
  }

  function context(user, requirementId, records, { versionBasisOnly = false } = {}) {
    const readable = records.filter(record => active(record)
      && (!versionBasisOnly || record.id === requirementId || record.data.revisionOfRequirement === requirementId)
      && canRead(user, record, records));
    const project = readable.find(record => record.id === requirementId && isA(record.type, 'Project'));
    if (project) {
      if (!canConfirm(user) || project.frozen || !canWrite(user, project, records)) fail(403, '请从本人可办理的项目拟订计划');
      const people = readable.filter(record => record.type === 'Person').map(record => ({ id: record.id, title: titleOf(record) }));
      const names = new Map(people.map(person => [person.id, person.title]));
      const describe = record => ({ id: record.id, title: titleOf(record), description: record.data.description || '',
        ownerName: names.get(record.data.ownedBy),
        plannedStart: record.data.plannedStart, plannedEnd: record.data.plannedEnd, acceptanceCriteria: record.data.acceptanceCriteria || '' });
      const related = readable.filter(record => (isA(record.type, 'Task') && record.data.taskInProject === project.id)
        || (record.type === 'Milestone' && record.data.milestoneOf === project.id)
        || (['Objective', 'BusinessGoal', 'Deliverable'].includes(record.type) && [record.data.aboutEntity, record.data.deliverableOf].flat().includes(project.id)));
      const source = { project: describe(project), records: related.map(describe) };
      const relationNames = { Milestone: '里程碑', Objective: '目标', BusinessGoal: '业务目标', Deliverable: '交付物' };
      const tracePath = [...new Set(related.map(record => '项目 → ' + (relationNames[record.type] || '所属任务')))].join('；');
      return { source, tracePath, fingerprint: digest(source), projects: [{ id: project.id, title: titleOf(project) }], people };
    }
    const requirement = readable.find(record => record.id === requirementId && isA(record.type, 'Requirement'));
    if (!requirement) fail(404, '没有找到可以访问的需求');
    const originSnapshot = store.analysisOrigin(requirement.id);
    const revisionOnly = !!originSnapshot && !canReadOrigin(user, originSnapshot, records);
    const origin = revisionOnly ? null : originSnapshot;
    const revision = readable.filter(record => record.data.revisionOfRequirement === requirement.id && approvedRevision(record, records))
      .sort((a, b) => (b.data.versionLabel || '').localeCompare(a.data.versionLabel || '', 'zh-CN', { numeric: true }) || (b.createdAt || '').localeCompare(a.createdAt || ''))[0];
    if (revisionOnly && !revision) fail(403, '请先确认一版可读取的需求修订和验收条件');
    if (!origin && !revision) fail(409, '请先从需求分析确认结果入池，或在需求详情确认一版需求范围和验收条件');
    const describe = record => ({
      id: record.id, title: titleOf(record), version: record.version,
      description: record.data.description || '', acceptanceCriteria: record.data.acceptanceCriteria || '',
    });
    const basis = {
      requirement: revisionOnly ? { ...describe(requirement), description: '', acceptanceCriteria: '' } : describe(requirement),
      ...(revision && { revision: { ...describe(revision), versionLabel: revision.data.versionLabel || '' } }),
    };
    // 版本核对自行读取可见方案，提取需求依据时无需装载项目计划、人员和附件。
    if (versionBasisOnly) return { source: { ...basis, assessment: origin?.assessment }, revisionOnly };
    const versionPlan = revisionOnly ? null : getVersionPlan?.(user, requirementId, records);
    const requirementStatus = records.find(record => record.id === requirement.data.currentStatus)?.data.nameZh;
    const target = versionPlan?.targetVersionId;
    const containsVersion = record => [record?.data.targetsVersion].flat().includes(target);
    const formallyPlanned = revision && containsVersion(requirement) && containsVersion(revision)
      && ['已纳入版本', '待验收', '已验收'].includes(requirementStatus);
    const planningHold = versionPlan && (
      (versionPlan.revisionId && versionPlan.revisionId !== revision?.id && '需求修订已更新，请先确认当前修订的版本范围。') ||
      (!versionPlan.scope && '这份版本规划没有待开发事项。') ||
      (!formallyPlanned && '任务可先拟订，正式纳入目标版本后即可保存并分派。')
    );

    const versionTargets = revisionOnly || revision?.data.targetsVersion?.length ? revision?.data.targetsVersion : requirement.data.targetsVersion;
    const versionIds = new Set([versionTargets].flat().filter(Boolean));
    const files = revisionOnly ? [] : store.db.prepare('SELECT id,name FROM files WHERE recordId=? ORDER BY createdAt').all(requirement.id);
    const materials = origin?.materials || [];
    const attachedIds = new Set(materials.map(material => material.downloadUrl?.split('/').at(-1)).filter(Boolean));
    const source = {
      ...basis,
      versions: readable.filter(record => (versionPlan ? record.id === target : versionIds.has(record.id)) && record.type === 'ProductVersion').map(record => ({ id: record.id, title: titleOf(record) })),
      ...(versionPlan && { versionPlan }),
      assessment: origin && { ...origin.assessment, basedOnRecordVersion: origin.recordVersion },
      customerText: origin?.customerText || '',
      attachments: [
        ...materials.map(material => ({ id: material.id, title: material.name, downloadUrl: material.downloadUrl, excerpts: material.excerpts })),
        ...files.filter(file => !attachedIds.has(file.id)).map(file => ({ id: file.id, title: file.name, downloadUrl: `/api/files/${file.id}` })),
      ],
    };
    const choices = records => records.map(record => ({ id: record.id, title: titleOf(record) }));
    const versionFrom = versionPlan ? '需求 → 版本规划' : revisionOnly || revision?.data.targetsVersion?.length ? '需求 → 已批准修订' : '需求';
    return {
      source,
      tracePath: [revision && '需求 → 已批准修订', source.versions.length && (versionFrom + ' → 目标版本')].filter(Boolean).join('；'),
      revisionOnly,
      fingerprint: digest(versionPlan || source),
      ...(planningHold && { planningHold }),
      projects: choices(readable.filter(record => isA(record.type, 'Project') && canWrite(user, record, records))),
      people: choices(readable.filter(record => record.type === 'Person')),
    };
  }

  return {
    // 版本规划只需要当前需求依据，无需加载项目计划的会话列表。
    requirementContext: context,
    eligibleRequirementIds(records) {
      const revisions = new Set(records.filter(record => active(record) && approvedRevision(record, records))
        .map(record => record.data.revisionOfRequirement));
      const origins = new Set(store.analysisOriginIds());
      return records.filter(record => active(record) && isA(record.type, 'Requirement')
        && (revisions.has(record.id) || origins.has(record.id))).map(record => record.id);
    },
    get(user, requirementId, before, includeId, records = store.records()) {
      const { fingerprint, tracePath, ...data } = context(user, requirementId, records);
      const page = history(user, requirementId, data, before, records);
      page.threads = includeConversation(page.threads, includeId, id =>
        confirmedView(usableThread(user, store.thread(user.id, id), requirementId, data, records)));
      return { ...data, thread: page.threads[0] || null, ...page, canConfirm: canConfirm(user),
        canEditDraft: Boolean(data.source.versionPlan) && user.role !== 'viewer' };
    },
    async chat(user, requirementId, input, currentUser = () => user) {
      const message = typeof input.message === 'string' ? input.message.trim() : '';
      if (!message || message.length > 16_000) fail(400, '请输入计划问题或补充的交付条件');
      const records = store.records();
      const { source, fingerprint, tracePath, revisionOnly, people } = context(user, requirementId, records);
      const data = { source, revisionOnly };
      const previous = input.threadId ? usableThread(user, store.thread(user.id, input.threadId), requirementId, data, records) : null;
      const thread = previous || {
        id: randomUUID(), kind: 'project-planning', requirementId, messages: [], createdAt: time(),
      };
      if (input.threadId && input.threadId !== thread.id) fail(404, '找不到这次项目计划会话');
      if (thread.receipt) fail(409, '计划已保存，请打开承接项目继续办理');
      const key = `${user.id}:${requirementId}`;
      if (busy.has(key)) fail(409, '正在拟订计划，请等本轮结果更新');
      busy.add(key);
      try {
        const messages = [...thread.messages, { id: randomUUID(), role: 'user', content: message, createdAt: time() }];
        if (input.targetKey && ![...(thread.plan?.tasks || []), ...(thread.plan?.milestones || [])].some(item => item.key === input.targetKey))
          fail(400, '请选择当前草稿中要调整的安排');
        const requirementBasis = source.project ? undefined : digest(planningBasis(source));
        const review = () => {
          const latestUser = currentUser();
          if (latestUser?.id !== user.id) fail(401, '请重新登录后拟订计划');
          const latest = context(latestUser, requirementId, store.records());
          if (source.project && latest.fingerprint !== fingerprint) fail(409, '项目依据已更新，请重新拟订计划');
          if (latest.revisionOnly && (!revisionOnly || latest.source.revision.id !== source.revision.id)) {
            fail(409, '需求依据已更新，请从当前修订重新拟订');
          }
          if (requirementBasis && digest(planningBasis(latest.source)) !== requirementBasis) {
            fail(409, '需求依据已更新，请重新拟订计划');
          }
          return latest;
        };
        const stream = currentAssistantStream();
        if (stream) {
          const previewFingerprint = digest({ source, people });
          stream.setPreviewCheck(() => {
            const latest = review();
            return digest({ source: latest.source, people: latest.people }) === previewFingerprint;
          });
        }
        currentAssistantUsage()?.recordStep('已核对拟订计划可用的资料', source.project
          ? { source: '当前项目及可查看的关联记录', path: tracePath,
            action: '按项目归属筛选有效且可见的记录', result: `找到 ${source.records.length} 条关联记录。` }
          : { source: '当前需求及可查看的修订、版本和材料', path: tracePath,
            action: '核对适用的计划依据', result: `${source.revision ? '有适用的需求修订' : '没有适用的需求修订'}，关联 ${source.versions.length} 个可见版本、${source.attachments.length} 份材料。` });
        const { reply, plan, runtime } = await generate({
          source, people, thread: { ...thread, messages }, targetKey: input.targetKey, sessionId: messages.at(-1).id,
        }, user, input, currentUser);
        currentAssistantUsage()?.status('正在复核计划所用的业务依据');
        review();
        currentAssistantUsage()?.recordStep('已整理项目计划草稿', { source: '本轮计划建议及经复核的项目或需求依据',
          action: '整理任务、里程碑和仍需确认的事项',
          result: `草稿有 ${plan.tasks.length} 项任务、${plan.milestones.length} 个里程碑和 ${plan.openQuestions?.length ?? 0} 项待确认事项。` });
        const updatedAt = time();
        // 项目其他任务变更时，全量指纹会变化。只为本轮新核对的原件登记指纹，局部改稿不替旧引文换版。
        const cited = rows => new Set([...(rows?.tasks ?? []), ...(rows?.milestones ?? [])]
          .flatMap(item => (item.evidence ?? []).map(ref => ref.sourceId)));
        const used = cited(plan), previousSources = cited(thread.plan);
        const documentDigests = planningBasis(source, messages).documents
          .filter(doc => used.has(doc.id) && (!previousSources.has(doc.id) || thread.documentDigests?.includes(digest(doc))))
          .map(doc => digest(doc));
        const updated = {
          ...thread, sourceFingerprint: fingerprint, documentDigests, revisionOnly, basisRevisionId: source.revision?.id,
          ...(source.project && { basisIds: source.records.map(item => item.id) }), plan, runtime, updatedAt,
          messages: [...messages, { id: randomUUID(), role: 'assistant', content: reply,
            copyText: projectPlanReplyText(reply, plan, people), createdAt: updatedAt,
            ...(runtime?.skillLoads?.length && { skillLoads: runtime.skillLoads }) }],
        };
        store.saveThread(user.id, updated);
        return updated;
      } finally {
        busy.delete(key);
      }
    },
    confirm(user, requirementId, input) {
      if (!canConfirm(user)) fail(403, '项目计划由项目经理确认保存');
      if (busy.has(`${user.id}:${requirementId}`)) fail(409, '请等本轮拟订结束再确认');
      const before = store.records();
      const { source, fingerprint, projects, people, planningHold, revisionOnly } = context(user, requirementId, before);
      const thread = typeof input.threadId === 'string' && usableThread(user, store.thread(user.id, input.threadId), requirementId, { source, revisionOnly }, before);
      if (!thread || thread.id !== input.threadId) fail(404, '找不到这次项目计划会话');
      const confirmation = digest({ plan: input.plan, projectId: input.projectId, newProjectTitle: input.newProjectTitle, updatedAt: input.updatedAt });
      if (thread.receipt) {
        if (confirmation !== thread.confirmation) fail(409, '计划已保存，请打开承接项目继续办理');
        return { thread: confirmedView(thread), receipt: thread.receipt };
      }
      if (planningHold) fail(409, planningHold);
      if (!thread.plan) fail(400, '请先拟订项目计划');
      if (thread.updatedAt !== input.updatedAt || thread.sourceFingerprint !== fingerprint) {
        fail(409, '需求或会话已有更新，请重新拟订并核对计划');
      }
      const after = [...before];
      let projectId = input.projectId;
      if (source.project && projectId !== source.project.id) fail(400, '请将计划保存在当前项目');
      if (projectId) {
        if (!projects.some(project => project.id === projectId)) fail(403, '请选择可以维护的承接项目');
      } else {
        const title = typeof input.newProjectTitle === 'string' ? input.newProjectTitle.trim() : '';
        if (!title || title.length > 160) fail(400, '请选择承接项目，或填写新项目名称');
        const project = prepareCreate({ type: 'Project', data: { nameZh: title } }, after, user);
        after.push(project);
        projectId = project.id;
      }
      const prepared = prepareProjectPlan({ source, plan: input.plan, draft: thread.plan, projectId, people });
      const createAll = inputs => inputs.map(record => {
        const created = prepareCreate(record, after, user);
        after.push(created);
        return created.id;
      });
      const taskIds = createAll(prepared.tasks);
      const milestoneIds = createAll(prepared.milestones);
      const updatedAt = time();
      const plan = prepared.confirmedPlan;
      const receipt = {
        projectId, taskIds, milestoneIds, savedAt: updatedAt,
        taskTitles: plan.tasks.map(task => task.title), milestoneTitles: plan.milestones.map(milestone => milestone.title),
      };
      const updated = { ...thread, plan, confirmation, updatedAt, receipt };
      store.transaction(() => {
        commit(before, after, user, 'project.plan.confirm', [projectId, ...taskIds, ...milestoneIds], thread.id, '确认并保存项目计划');
        store.saveThread(user.id, updated);
      });
      return { thread: updated, receipt };
    },
  };
}
