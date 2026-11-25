import { isManagementRole } from '../shared/account-roles.mjs';
import { randomUUID } from 'node:crypto';
import { isA } from './catalog.mjs';
import { generateProjectPlan, prepareProjectPlan } from './project-planning.mjs';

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

export function createProjectPlanningWorkspace({ store, canRead, canWrite, prepareCreate, commit, digest, getVersionPlan, canReadOrigin = () => true }) {
  const busy = new Set();
  const canConfirm = user => (user.role === 'admin' || isManagementRole(user.role));

  function context(user, requirementId, records) {
    const readable = records.filter(record => active(record) && canRead(user, record, records));
    const requirement = readable.find(record => record.id === requirementId && isA(record.type, 'Requirement'));
    if (!requirement) fail(404, '没有找到可以访问的需求');
    const origin = store.analysisOrigin(requirement.id);
    if (origin && !canReadOrigin(user, origin, records)) fail(403, '当前账号无权读取这次需求分析的依据');
    const revision = readable.filter(record => record.data.revisionOfRequirement === requirement.id && approvedRevision(record, records))
      .sort((a, b) => (b.data.versionLabel || '').localeCompare(a.data.versionLabel || '', 'zh-CN', { numeric: true }) || (b.createdAt || '').localeCompare(a.createdAt || ''))[0];
    if (!origin && !revision) fail(409, '请先从需求分析确认结果入池，或在需求详情确认一版需求范围和验收条件');
    const versionPlan = getVersionPlan?.(user, requirementId, records);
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

    const describe = record => ({
      id: record.id, title: titleOf(record), version: record.version,
      description: record.data.description || '', acceptanceCriteria: record.data.acceptanceCriteria || '',
    });
    const versionIds = new Set([revision?.data.targetsVersion?.length ? revision.data.targetsVersion : requirement.data.targetsVersion].flat().filter(Boolean));
    const files = store.db.prepare('SELECT id,name FROM files WHERE recordId=? ORDER BY createdAt').all(requirement.id);
    const materials = origin?.materials || [];
    const attachedIds = new Set(materials.map(material => material.downloadUrl?.split('/').at(-1)).filter(Boolean));
    const source = {
      requirement: describe(requirement),
      ...(revision && { revision: { ...describe(revision), versionLabel: revision.data.versionLabel || '' } }),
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
    return {
      source,
      fingerprint: digest(versionPlan || source),
      ...(planningHold && { planningHold }),
      projects: choices(readable.filter(record => isA(record.type, 'Project') && canWrite(user, record, records))),
      people: choices(readable.filter(record => record.type === 'Person')),
    };
  }

  return {
    eligibleRequirementIds(records) {
      const revisions = new Set(records.filter(record => active(record) && approvedRevision(record, records))
        .map(record => record.data.revisionOfRequirement));
      const origins = new Set(store.analysisOriginIds());
      return records.filter(record => active(record) && isA(record.type, 'Requirement')
        && (revisions.has(record.id) || origins.has(record.id))).map(record => record.id);
    },
    get(user, requirementId) {
      const { fingerprint, ...data } = context(user, requirementId, store.records());
      return { ...data, thread: confirmedView(store.projectPlanningThread(user.id, requirementId)), canConfirm: canConfirm(user),
        canEditDraft: Boolean(data.source.versionPlan) && user.role !== 'viewer' };
    },
    async chat(user, requirementId, input) {
      const message = typeof input.message === 'string' ? input.message.trim() : '';
      if (!message || message.length > 16_000) fail(400, '请输入计划问题或补充的交付条件');
      const { source, fingerprint } = context(user, requirementId, store.records());
      const thread = store.projectPlanningThread(user.id, requirementId) || {
        id: randomUUID(), kind: 'project-planning', requirementId, messages: [], createdAt: time(),
      };
      if (input.threadId && input.threadId !== thread.id) fail(404, '找不到这次项目计划会话');
      if (thread.receipt) fail(409, '计划已保存，请打开承接项目继续办理');
      const key = `${user.id}:${requirementId}`;
      if (busy.has(key)) fail(409, '正在拟订计划，请等本轮结果更新');
      busy.add(key);
      try {
        const messages = [...thread.messages, { id: randomUUID(), role: 'user', content: message, createdAt: time() }];
        const { reply, plan, runtime } = await generateProjectPlan({
          source, thread: { ...thread, messages }, sessionId: `project:${user.id}:${thread.id}`,
        });
        const updatedAt = time();
        const updated = {
          ...thread, sourceFingerprint: fingerprint, plan, runtime, updatedAt,
          messages: [...messages, { id: randomUUID(), role: 'assistant', content: reply, createdAt: updatedAt }],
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
      const { source, fingerprint, projects, people, planningHold } = context(user, requirementId, before);
      const thread = store.projectPlanningThread(user.id, requirementId);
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
