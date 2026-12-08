import { randomUUID } from 'node:crypto';
import { analyzeRequirement } from './requirement-analysis.mjs';
import { parseAnalysisMaterial } from './analysis-materials.mjs';
import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { runCoreMindJson } from '../assistants/coremind-runtime.mjs';
import { conversationPage, conversationPageSize } from '../conversations/conversation-page.mjs';
import { requirementReplyText } from '../../shared/assistants/planning-reply-text.mjs';

const kind = 'requirement-analysis';
const maxUploadBytes = 5 * 1024 * 1024;
const confirmedFields = [
  ['title', '需求名称'], ['scope', '确认范围'], ['acceptanceCriteria', '验收条件'],
  ['people', '人员估算'], ['hours', '工时估算'], ['cost', '成本估算'], ['estimateBasis', '人工估算依据'],
];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function applicableSkills(candidates, message, history, materials, { run = runCoreMindJson, ...options } = {}) {
  if (!candidates.length) return [];
  const { value } = await run({
    assistantId: 'requirement-skill-selection',
    systemPrompt: '判断本轮需求要做的业务与各项办理方法的适用范围。先确定用户本轮要交付的事项，只有该方法能帮助完成其中一项才选用。'
      + '区分被明确排除、仅用于对比的事项，以及用户真正要求处理的问题。未完成、异常或否定判断也可能正是要办理的业务。'
      + '本轮和新材料优先，上文只用于识别指代和续办事项。按候选顺序返回 JSON 对象 {"uses":[true,false]}，每项一个布尔值。',
    input: { question: message, history: history.filter(item => typeof item.content === 'string').slice(-4)
      .map(({ role, content }) => ({ role, content: content.slice(0, 800) })),
      materials: materials.map(({ name, excerpts }) => ({ name, text: excerpts.map(item => item.text).join('\n').slice(0, 800) })),
      candidates: candidates.map(({ name, description }) => ({ name: name.slice(0, 200), description: description.slice(0, 1000) })) },
    previewText: () => undefined,
  }, options);
  if (!Array.isArray(value?.uses) || value.uses.length !== candidates.length || !value.uses.every(flag => typeof flag === 'boolean')) {
    fail(502, '暂时无法判断办理方法的适用范围，请重试');
  }
  return candidates.filter((_, index) => value.uses[index]).map(item => item.id);
}

function view(store, thread) {
  const available = new Set(store.availableAnalysisMaterials(thread.id, thread.materials.filter(material => !material.feedbackId).map(material => material.id)));
  return {
    ...thread,
    materials: thread.materials.map(material => ({
      id: material.id,
      name: material.name,
      ...(material.feedbackId && { feedbackId: material.feedbackId, originalOnly: material.originalOnly }),
      ...(available.has(material.id) && { downloadUrl: `/api/requirement-analysis/${thread.id}/materials/${material.id}` }),
      truncated: material.truncated,
      excerpts: material.excerpts.map(({ id, location }) => ({ id, location })),
    })),
  };
}

export function createAnalysisWorkspace(store, learning, canReadSources = () => true, dependencies = () => [], platformSkills, claimed = () => false) {
  const busyUsers = new Set();
  function findThread(username, id) {
    const thread = store.thread(username, id);
    if (thread?.kind !== kind) fail(404, '找不到这次需求分析，请重新选择会话');
    return thread;
  }
  function readableThread(user, id) {
    const thread = findThread(user.id, id);
    if (!canReadSources(user, thread)) fail(404, '找不到这次需求分析');
    return thread;
  }
  return {
    threads: (username, user, before) => conversationPage(
      store.threads(username, kind, null, null, { before, limit: conversationPageSize + 1 }),
      thread => canReadSources(user, thread) && view(store, thread),
    ),
    thread: (user, id) => view(store, readableThread(user, id)),
    material(user, threadId, materialId) {
      const thread = readableThread(user, threadId);
      const material = thread.materials.find(item => item.id === materialId && !item.feedbackId);
      const content = material && store.analysisMaterial(thread.id, material.id);
      if (!content) fail(404, '附件不存在');
      return { name: material.name, content };
    },
    forConfirmation(username, id, user) {
      if (busyUsers.has(username)) fail(409, '等本轮分析完成后再确认结果');
      const thread = findThread(username, id);
      if (!canReadSources(user, thread)) fail(403, '当前账号已无权读取本次分析使用的来源，请重新分析');
      return thread;
    },
    async chat(user, input, runtimeOptions, currentUser = () => user) {
      const username = user.id;
      const message = typeof input.message === 'string' ? input.message.trim() : '';
      const files = input.materials ?? [];
      if (!Array.isArray(files) || files.some(file => typeof file?.name !== 'string' || typeof file.content !== 'string')) {
        fail(400, '请重新选择资料并上传');
      }
      if (!message && files.length === 0) fail(400, '请输入客户原话、补充条件或上传资料');
      if (message.length > 24_000) fail(400, '这段文字较长，可以保存为文档上传');
      if (files.length > 10 || files.reduce((bytes, file) => bytes + Buffer.byteLength(file.content, 'base64'), 0) > maxUploadBytes) {
        fail(413, '每次最多上传 10 份文件，合计不超过 5 MB');
      }
      if (input.threadId != null && typeof input.threadId !== 'string') fail(400, '请重新选择分析会话');
      if (input.skill != null && typeof input.skill !== 'string') fail(400, '请重新选择办理方法');
      if (busyUsers.has(username)) fail(409, '正在分析上一条消息，请等结果更新后继续');

      const thread = input.threadId ? findThread(username, input.threadId) : {
        id: randomUUID(), kind, title: '', messages: [], materials: [], createdAt: new Date().toISOString(),
      };

      if (!canReadSources(user, thread)) fail(403, '当前账号已无权读取本次分析使用的来源，请重新分析');
      busyUsers.add(username);
      try {
        const materials = [...thread.materials];
        const addedMaterials = [];
        if (files.length) currentAssistantUsage()?.status('正在读取你上传的需求材料');
        for (const file of files) {
          const parsed = await parseAnalysisMaterial(file);
          const material = {
            ...parsed,
            id: randomUUID(),
            excerpts: parsed.excerpts.map(excerpt => ({ ...excerpt, id: randomUUID() })),
          };
          materials.push(material);
          addedMaterials.push(material);
        }
        const userMessage = {
          id: randomUUID(),
          role: 'user',
          content: message,
          materialIds: addedMaterials.map(material => material.id),
          createdAt: new Date().toISOString(),
        };
        const messages = [...thread.messages, userMessage];
        const sources = materials.flatMap(material => material.excerpts.map(excerpt => ({
          id: excerpt.id, sourceName: material.name, locator: excerpt.location, text: excerpt.text,
        })));
        for (const { recordId } of Object.values(thread.savedItems || {})) {
          const origin = store.analysisOrigin(recordId);
          if (origin?.threadId !== thread.id || !canReadSources(user, origin)) continue;
          const text = confirmedFields.filter(([field]) => origin.assessment[field])
            .map(([field, label]) => `${label}：${origin.assessment[field]}`).join('\n');
          sources.push({
            id: `confirmed-${recordId}`, sourceType: 'confirmed-assessment',
            sourceName: '上次确认的需求评估', locator: origin.assessment.title, text,
          });
        }
        const topics = [
          ...messages.filter(item => item.role === 'user').slice(-3).map(item => item.content),
          ...addedMaterials.flatMap(material => material.excerpts.map(excerpt => excerpt.text)),
        ].join('\n');
        currentAssistantUsage()?.status('正在查找适用于本次需求的知识和办理方法');
        const { skills: learned, knowledge } = learning.retrieve(user, topics);
        const nativeSkills = learned.filter(skill => !claimed(skill.recordId));
        const selectedSkill = platformSkills ? input.skill ?? thread.selectedSkill ?? '' : '';
        const skills = platformSkills ? await platformSkills(user, selectedSkill, nativeSkills, message || topics,
          candidates => applicableSkills(candidates, message, thread.messages,
            addedMaterials.length ? addedMaterials : materials.slice(-2), runtimeOptions)) : nativeSkills;
        const selectedId = Number(selectedSkill.split('/')[0]);
        const preferred = selectedId && skills.find(skill => skill.id.startsWith('skillhub-' + selectedId + '-'));
        const priorDependencies = [...dependencies(thread), ...knowledge.map(entry => entry.recordId),
          ...nativeSkills.map(entry => entry.recordId), ...sources.filter(entry => entry.sourceType === 'confirmed-assessment').map(entry => entry.id.slice('confirmed-'.length))];
        const candidateDependencies = [...new Set([...priorDependencies, ...skills.map(entry => entry.recordId)].filter(Boolean))];
        const usedIds = new Set([...candidateDependencies, ...(thread.feedbackIds || [])]);
        const versions = new Map(store.records().filter(record => usedIds.has(record.id)).map(record => [record.id, record.version]));
        function checkSources() {
          const actor = currentUser();
          if (actor?.id !== username) fail(401, '请重新登录后分析需求');
          if (input.threadId) findThread(username, input.threadId);
          const records = store.records();
          if (!canReadSources(actor, { ...thread, knowledgeDependencies: candidateDependencies }, records)) fail(403, '来源权限已更新，请重新分析');
          const live = records.filter(record => versions.has(record.id) && versions.get(record.id) === record.version);
          if (live.length !== versions.size) fail(409, '来源资料已更新，请重新分析');
          return actor;
        }
        currentAssistantStream()?.setPreviewCheck(() => Boolean(checkSources()));
        currentAssistantUsage()?.recordStep('已整理需求分析的依据', {
          source: '本轮及此前的需求原话、资料摘录、已确认的评估和已发布的知识',
          action: '保留当前账号能查看的依据，用最近的需求描述和新材料查找相关知识和办理方法',
          result: `本轮新增 ${addedMaterials.length} 份材料，可用的材料段落和历史评估共 ${sources.length} 条。找到 ${knowledge.length} 条知识、${skills.length} 项办理方法。`,
        });
        const { reply, analysis, model, runtime } = await analyzeRequirement({
          messages, materials: sources, previousAnalysis: thread.analysis,
          sessionId: userMessage.id, skills, knowledge, ...(preferred && { preferredSkillId: preferred.id }),
        }, runtimeOptions);
        const cited = new Set(analysis.requirements.flatMap(item => item.evidence.map(evidence => evidence.sourceId)));
        const reuse = {
          knowledge: knowledge.filter(entry => cited.has(entry.id)).map(entry => ({
            id: entry.id, title: entry.sourceName, version: entry.version, recordId: entry.recordId,
          })),
          skills: runtime.skillLoads || [],
        };
        const loaded = new Set(reuse.skills.map(skill => skill.id));
        const knowledgeDependencies = [...new Set([...priorDependencies, ...skills
          .filter(skill => loaded.has(skill.id)).map(skill => skill.recordId)].filter(Boolean))];
        const updatedAt = new Date().toISOString();
        const updated = {
          ...thread,
          title: thread.title || (message ? message.split(/\r?\n/)[0].slice(0, 46) : addedMaterials[0].name),
          messages: [...messages, { id: randomUUID(), role: 'assistant', content: reply,
            copyText: requirementReplyText(reply, analysis), createdAt: updatedAt,
            ...(reuse.skills.length && { skillLoads: reuse.skills }) }],
          materials, analysis, model, runtime, reuse, knowledgeDependencies, updatedAt,
          ...(platformSkills && { selectedSkill }),
        };
        const actor = checkSources();
        if (!canReadSources(actor, updated)) fail(403, '来源权限已更新，请重新分析');
        currentAssistantUsage()?.recordStep('已核对需求分析的出处', {
          source: '本轮分析结果和仍可查看的原始依据', action: '按每项需求核对引用，并确认来源权限及版本',
          result: `整理了 ${analysis.requirements.length} 项需求，引用了 ${cited.size} 处不同来源，其中有 ${reuse.knowledge.length} 条已发布知识。`,
        });
        store.transaction(() => {
          store.saveThread(username, updated);
          addedMaterials.forEach((material, index) => store.saveAnalysisMaterial(
            updated.id, material.id, Buffer.from(files[index].content, 'base64'),
          ));
        });
        return view(store, updated);
      } finally {
        busyUsers.delete(username);
      }
    },
  };
}
