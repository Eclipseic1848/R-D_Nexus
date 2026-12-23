import { randomUUID } from 'node:crypto';
import { analyzeRequirement } from './requirement-analysis.mjs';
import { parseAnalysisMaterial } from './analysis-materials.mjs';
import { artifactHistory, artifactType, planDelivery, prepareDelivery, deliveryPrediction } from './analysis-delivery.mjs';
import { assessmentChanges, describeSelection, mentionedTurn, skillHistory, versionsOf } from './analysis-history.mjs';
import { reviewText } from './analysis-review.mjs';
import { quoteLocation } from './evidence-location.ts';
import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { conversationPage, conversationPageSize } from '../conversations/conversation-page.mjs';
import { conversationSummary } from '../../shared/conversations/conversation-summary.ts';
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

function materialSources(materials) {
  return materials.flatMap(material => material.excerpts.map(excerpt => ({
    id: excerpt.id, materialId: material.id, sourceName: material.name, locator: excerpt.location, text: excerpt.text,
    ...(material.truncated && { materialTruncated: true }),
    // 旧解析每 1800 字切段时可能插入换行，尾部空行被裁掉后，段落行数仍可能恰好匹配。
    ...(!material.preciseLines && /(?:^|\n)[^\n]{1800}\n/u.test(excerpt.text) && { possibleWrap: true }),
  })));
}

// 旧记录保存的是整段位置。只校准当前评估的展示，不覆盖原会话和已确认快照。
function visibleAnalysis({ analysis, materials }) {
  if (!analysis?.requirements?.some(item => item.evidence?.some(e => /^第 \d+–\d+ 行$/u.test(e.locator)))) return analysis;
  const excerpts = new Map(materialSources(materials).map(source => [source.id, source]));
  return { ...analysis, requirements: analysis.requirements.map(item => ({
    ...item, evidence: item.evidence?.map(ref => {
      const source = excerpts.get(ref.sourceId);
      if (!source?.text || ref.locator !== source.locator) return ref;
      return { ...ref, locator: quoteLocation(source, ref.quote) };
    }),
  })) };
}

function view(store, thread) {
  const available = new Set(store.availableAnalysisMaterials(thread.id, thread.materials.filter(material => !material.feedbackId).map(material => material.id)));
  const { previousAssessments, ...detail } = thread;
  const analysis = visibleAnalysis(thread);
  const versions = versionsOf({ ...detail, previousAssessments, analysis });
  return {
    ...detail, analysis,
    versions: versions.map(({ analysis: snapshot, ...meta }, index) =>
      index === versions.length - 1 && snapshot === analysis ? { ...meta, current: true } : { ...meta, analysis: snapshot }),
    materials: thread.materials.map(material => ({
      id: material.id,
      name: material.name,
      ...(material.feedbackId && { feedbackId: material.feedbackId, originalOnly: material.originalOnly }),
      ...(available.has(material.id) && { downloadUrl: `/api/requirement-analysis/${thread.id}/materials/${material.id}` }),
      truncated: material.truncated,
      ...(material.coverage && { coverage: material.coverage, pages: material.pages }),
      excerpts: material.excerpts.map(({ id, location }) => ({ id, location })),
    })),
  };
}

export function createAnalysisWorkspace(store, learning, canReadSources = () => true, dependencies = () => [], platformSkills) {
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
    threads(username, user, before, summary = false) {
      const rows = store.threads(username, kind, null, null, { before, limit: conversationPageSize + 1 });
      // 只在本页复用业务记录，来源权限仍逐条核对，下一次请求重新读取。
      const records = rows.length ? store.records() : [];
      return conversationPage(rows, thread => {
        if (!canReadSources(user, thread, records)) return null;
        return summary ? conversationSummary(thread) : view(store, thread);
      });
    },
    thread: (user, id) => view(store, readableThread(user, id)),
    material(user, threadId, materialId) {
      const thread = readableThread(user, threadId);
      const material = thread.materials.find(item => item.id === materialId && !item.feedbackId);
      const content = material && store.analysisMaterial(thread.id, material.id);
      if (!content) fail(404, '附件不存在');
      return { name: material.name, content };
    },
    artifact(user, threadId, fileId) {
      const thread = readableThread(user, threadId);
      const file = artifactHistory(thread).find(item => item.id === fileId);
      const content = file && store.analysisMaterial(thread.id, file.id);
      if (!content) fail(404, '找不到这份成果文件');
      return { name: file.name, format: file.format, type: artifactType(file.format), content };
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
      if (input.analysisTurn != null && (!Number.isSafeInteger(input.analysisTurn) || input.analysisTurn < 0)) fail(400, '请选择已有的评估版本');
      if (input.skill != null && typeof input.skill !== 'string') fail(400, '请重新选择办理方法');
      if (busyUsers.has(username)) fail(409, '正在分析上一条消息，请等结果更新后继续');

      const thread = input.threadId ? findThread(username, input.threadId) : {
        id: randomUUID(), kind, title: '', messages: [], materials: [], createdAt: new Date().toISOString(),
      };

      if (!canReadSources(user, thread)) fail(403, '当前账号已无权读取本次分析使用的来源，请重新分析');
      const plan = planDelivery(thread, message, input.exportFormats, input.exportTemplate);
      const historyReply = !files.length && !plan && skillHistory(thread.messages, message);
      const reportReply = !files.length && !plan && thread.analysis?.requirements?.length
        && /^(?:请|帮我)?(?:查看|核对|检查|列出|给出|显示|生成)(?:当前|已有|本次)?(?:需求评估核对报告|评估完整性|报告完整性|完整需求清单)[。！？?]?$/u.test(message)
        ? requirementReplyText(reviewText(thread.review, thread.analysis.requirements), thread.analysis) : '';
      const turn = thread.messages.filter(item => item.role === 'assistant').length + 1;
      const requestedTurn = input.analysisTurn ?? (plan ? mentionedTurn(message) : undefined);
      const version = requestedTurn == null ? null : versionsOf(thread).find(v => v.turn === requestedTurn);
      if (requestedTurn != null && (!plan || !version || files.length)) fail(400, '这一轮没有单独保存的评估，请选择已有版本导出。');
      let skillDecision;
      busyUsers.add(username);
      try {
        const materials = [...thread.materials];
        const addedMaterials = [];
        if (files.length) currentAssistantUsage()?.status('正在读取你上传的需求材料');
        for (const file of files) {
          if (/\.pptx$/iu.test(file.name)) currentAssistantUsage()?.status('正在按幻灯片页码提取文字并辨认图片');
          const parsed = await parseAnalysisMaterial(file, { preciseLines: true, detailed: true });
          if (parsed.coverage) currentAssistantUsage()?.recordStep('已按页核对幻灯片', {
            source: file.name, action: '按原件页码读取正文，在本机识别图片文字', result: parsed.coverage,
          });
          const material = {
            ...parsed,
            preciseLines: true,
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
        async function finish(fields, reply, analysisRetained, authorize) {
          const updatedAt = new Date().toISOString();
          const updated = {
            ...thread, ...fields, materials, updatedAt, selectedSkill: '',
            ...assessmentChanges(thread, materials, turn, analysisRetained, updatedAt),
            title: thread.title || (message ? message.split(/\r?\n/)[0].slice(0, 46) : addedMaterials[0].name),
          };
          const exported = version ? { ...thread, analysis: version.analysis } : updated;
          const delivery = plan ? await prepareDelivery(thread.id, { ...plan, turn: version?.turn }, visibleAnalysis(exported),
            version?.turn ?? updated.analysisTurn, version ? version.review : updated.review) : undefined;
          const content = [reply, delivery?.text].filter(Boolean).join('\n\n');
          const meter = currentAssistantUsage();
          if (meter) meter.prediction = deliveryPrediction(meter.prediction, updated.analysis, delivery?.files);
          updated.messages = [...messages, {
            id: randomUUID(), role: 'assistant', content, createdAt: updatedAt,
            copyText: analysisRetained ? content : requirementReplyText([content, reviewText(updated.review, updated.analysis.requirements)].filter(Boolean).join('\n\n'), updated.analysis),
            ...(analysisRetained && { analysisRetained: true }),
            ...(skillDecision && { skillDecision, skillDescription: describeSelection(skillDecision, fields.reuse?.skills || []) }),
            ...(fields.reuse?.skills?.length && { skillLoads: fields.reuse.skills }),
            ...(delivery?.files.length && { artifacts: delivery.files.map(file => file.info) }),
          }];
          currentAssistantStream()?.signal.throwIfAborted();
          const actor = authorize();
          if (!canReadSources(actor, updated)) fail(403, '来源权限已更新，请重新分析');
          // 文件和回复同一事务写入，沿用会话删除时的附件回收。成果不会进入下轮资料目录。
          store.transaction(() => {
            store.saveThread(username, updated);
            addedMaterials.forEach((material, index) => store.saveAnalysisMaterial(
              updated.id, material.id, Buffer.from(files[index].content, 'base64'),
            ));
            for (const file of delivery?.files || []) store.saveAnalysisMaterial(updated.id, file.info.id, file.content);
          });
          if (delivery) currentAssistantStream()?.delta((reply ? '\n\n' : '') + delivery.text);
          return view(store, updated);
        }
        // 仅改变文件格式或版式时直接使用已核对的评估，不再检索或请求模型。
        const analyzeFirst = /(?:重新|重做|先|请|帮我)(?:分析|评估|拆分|拆解)|(?:分析|评估|拆分|拆解)(?:后|并|完)|(?:更新|补充|修改)(?:需求|评估)|客户原话[：:]/u.test(message);
        if (reportReply || historyReply || (plan && !files.length && (!analyzeFirst || version))) {
          skillDecision = { reason: reportReply ? 'report' : historyReply ? 'history' : 'export' };
          if (historyReply) currentAssistantUsage()?.recordStep('已核对技能使用记录', {
            source: '当前会话中已完成的回复', action: '逐轮核对选用原因和实际读取的版本', result: historyReply,
          });
          if (reportReply) currentAssistantUsage()?.recordStep('已逐项核对需求评估', {
            source: '当前评估和引用', action: '按保存的条目汇总范围、投入与原文', result: '列出 ' + thread.analysis.requirements.length + ' 项需求。',
          });
          const response = reportReply || historyReply || '';
          if (response) currentAssistantStream()?.delta(response);
          return await finish({ analysis: thread.analysis || { summary: '', requirements: [] } }, response, true, () => {
            const actor = currentUser();
            if (actor?.id !== username) fail(401, '请重新登录后导出');
            if (input.threadId && findThread(username, thread.id).updatedAt !== thread.updatedAt) {
              fail(409, '需求评估已更新，请重新打开会话再导出');
            }
            return actor;
          });
        }
        const sources = materialSources(materials);
        let confirmedRecords;
        for (const { recordId } of Object.values(thread.savedItems || {})) {
          const origin = store.analysisOrigin(recordId);
          if (origin?.threadId !== thread.id || !canReadSources(user, origin, confirmedRecords ??= store.records())) continue;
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
        const { knowledge } = learning.retrieve(user, topics);
        const selectedSkill = input.skill || '';
        const skillMode = input.skillMode ?? (selectedSkill ? 'manual' : 'auto');
        if (!platformSkills && skillMode === 'manual') fail(409, '当前无法使用指定的办理方法，请重新选择。');
        let clarification;
        const skills = platformSkills ? await platformSkills(user, {
          assistantKey: 'analysis', skillMode, skill: selectedSkill, query: message || topics, history: thread.messages,
          attachmentOnly: !message && !thread.messages.length && addedMaterials.length > 0,
          materials: addedMaterials.length ? addedMaterials : materials.slice(-2), runtimeOptions, currentUser,
          onDecision: value => { skillDecision = value; },
          onQuestion: (question, runtime) => { clarification = { question, runtime }; },
        }) : [];
        skillDecision ??= { reason: skillMode === 'none' ? 'disabled' : !platformSkills ? 'unavailable'
          : clarification ? 'clarify' : !skills.length ? 'empty' : selectedSkill ? 'manual' : 'auto' };
        const selectedId = Number(selectedSkill.split('/')[0]);
        const preferred = selectedId && skills.find(skill => skill.id.startsWith('skillhub-' + selectedId + '-'));
        const priorDependencies = [...dependencies(thread), ...knowledge.map(entry => entry.recordId),
          ...sources.filter(entry => entry.sourceType === 'confirmed-assessment').map(entry => entry.id.slice('confirmed-'.length))];
        const readSources = new Set(priorDependencies.filter(Boolean));
        const usedIds = new Set([...readSources, ...skills.map(entry => entry.recordId), ...(thread.feedbackIds || [])]);
        const versions = new Map(store.records().filter(record => usedIds.has(record.id)).map(record => [record.id, record.version]));
        const turnSkills = skills.map(skill => {
          if (!skill.recordId || !skill.loadBody) return skill;
          return { ...skill, async loadBody() {
            const body = await skill.loadBody();
            readSources.add(skill.recordId);
            checkSources();
            return body;
          } };
        });
        function checkSources() {
          const actor = currentUser();
          if (actor?.id !== username) fail(401, '请重新登录后分析需求');
          if (input.threadId) findThread(username, input.threadId);
          const records = store.records();
          if (!canReadSources(actor, { ...thread, knowledgeDependencies: [...readSources] }, records)) fail(403, '来源权限已更新，请重新分析');
          const current = new Map(records.map(record => [record.id, record.version]));
          if ([...readSources, ...(thread.feedbackIds || [])].some(id => versions.has(id) && current.get(id) !== versions.get(id))) {
            fail(409, '来源资料已更新，请重新分析');
          }
          return actor;
        }
        currentAssistantStream()?.setPreviewCheck(() => Boolean(checkSources()));
        currentAssistantUsage()?.recordStep('已整理需求分析的依据', {
          source: '本轮及此前的需求原话、资料摘录、已确认的评估和已发布的知识',
          action: '保留当前账号能查看的依据，用最近的需求描述和新材料查找相关知识和办理方法',
          result: `本轮新增 ${addedMaterials.length} 份材料，可用的材料段落和历史评估共 ${sources.length} 条。找到 ${knowledge.length} 条知识、${skills.length} 项办理方法。`,
        });
        if (clarification) currentAssistantStream()?.delta(clarification.question);
        const { reply, analysis, model, runtime, analysisRetained, review, assessmentMatching } = clarification ? {
          reply: clarification.question, analysis: thread.analysis ?? { summary: '', requirements: [] },
          model: clarification.runtime?.model, runtime: clarification.runtime, analysisRetained: true,
        } : await analyzeRequirement({
          messages, materials: sources, previousAnalysis: thread.analysis, previousMatching: thread.assessmentMatching,
          sessionId: userMessage.id, skills: turnSkills, knowledge, ...(preferred && { preferredSkillId: preferred.id }),
        }, runtimeOptions);
        const cited = new Set(analysisRetained ? [] : analysis.requirements.flatMap(item => item.evidence.map(evidence => evidence.sourceId)));
        const reuse = {
          knowledge: knowledge.filter(entry => cited.has(entry.id)).map(entry => ({
            id: entry.id, title: entry.sourceName, version: entry.version, recordId: entry.recordId,
          })),
          skills: runtime?.skillLoads || [],
        };
        currentAssistantUsage()?.recordStep('已核对本轮技能使用情况', {
          source: '本轮可用的办理方法', action: '按本轮选择及适用范围核对实际读取记录', result: describeSelection(skillDecision, reuse.skills),
        }, undefined, { source: '本轮可用的办理方法', action: '核对读取记录', result: describeSelection(skillDecision, reuse.skills) });
        const loaded = new Set(reuse.skills.map(skill => skill.id));
        const knowledgeDependencies = [...new Set([...priorDependencies, ...skills
          .filter(skill => loaded.has(skill.id)).map(skill => skill.recordId)].filter(Boolean))];
        if (analysisRetained) currentAssistantUsage()?.recordStep('已保留原需求评估', {
          source: '本轮核对用到的资料和原评估', action: '核对相关资料的访问权限与版本', result: '新答复随原会话保存，继续沿用原评估。',
        });
        else currentAssistantUsage()?.recordStep('已核对需求分析的出处', {
          source: '本轮分析结果和仍可查看的原始依据', action: '按每项需求核对引用，并确认来源权限及版本',
          result: `整理了 ${analysis.requirements.length} 项需求，引用了 ${cited.size} 处不同来源，其中有 ${reuse.knowledge.length} 条已发布知识。`,
        });
        return await finish({ analysis, model, runtime, reuse, knowledgeDependencies, ...(!analysisRetained && { review, assessmentMatching }) }, reply, analysisRetained, checkSources);
      } finally {
        busyUsers.delete(username);
      }
    },
  };
}
