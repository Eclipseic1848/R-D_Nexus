import { parse as parsePartial, Allow } from 'partial-json';
import { redactSensitiveText } from 'coremind-ai/internal';
import { fromModelRefText, mapJsonRefs } from './coremind-record-refs.mjs';
import { revisedText } from './business-text-revision.mjs';
import { modelProgress, toolProgress } from './processing-progress.mjs';
import { arithmeticConflict } from './arithmetic.ts';

const narrativeFields = {
  wence: 'message', 'requirement-analysis': 'reply', 'project-planning': 'reply',
  'product-version-planning': 'reply', 'project-execution': 'answer', 'requirement-change-impact': 'summary',
  'quote-preparation': 'description', 'application-follow-up': 'description', 'governance-review': 'note',
  'analysis-learning-review': 'answer', 'project-weekly-review': 'answer',
};
const draftFields = {
  cases: '测试用例', rows: '工作条目', items: '版本范围', changes: '修改项', requirements: '需求条目',
  tasks: '计划任务', milestones: '里程碑',
};
const progressLists = {
  'test-design': ['cases'], 'test-design-review': ['changes'], 'employee-work-report': ['rows'],
  'project-weekly-review': ['rows', 'changes'], 'product-version-planning': ['items'],
  'project-planning': ['milestones', 'tasks'], 'requirement-analysis': ['requirements'],
};
const draftPreviews = new Set(['analysis-learning', 'analysis-learning-review', 'project-weekly-review',
  'employee-work-report', 'test-design', 'inspection-rectification']);

export function changeMarkdownField(assistantId) {
  if (assistantId === 'requirement-change-impact') return 'summary';
  if (assistantId === 'requirement-change-impact-review' || assistantId === 'test-design-review') return 'answer';
}

// 正文先随已脱敏事件送达，办理结果只在整轮结束后解析。追问沿用业务层的出处校验。
export function changeMarkdownReply(source, field) {
  const text = source.trimStart().replace(/\r\n/gu, '\n');
  const header = field === 'answer' ? /^\[出处\][ \t]*\n([\s\S]*?)\n\[答复\][ \t]*\n/u.exec(text)
    : /^\[答复\][ \t]*\n/u.exec(text);
  if (!header) return;
  let sourceIds;
  if (field === 'answer') {
    try { sourceIds = JSON.parse(header[1]).sourceIds; } catch { return; }
    if (!Array.isArray(sourceIds) || !sourceIds.every(id => typeof id === 'string')) return;
  }
  const content = text.slice(header[0].length);
  const footer = /^[ \t]*\[办理结果\][ \t]*(?:\n|$)/mu.exec(content);
  let body = footer ? content.slice(0, footer.index) : content;
  if (!footer) {
    const lineStart = body.lastIndexOf('\n') + 1;
    if ('[办理结果]'.startsWith(body.slice(lineStart).trimStart())) body = body.slice(0, lineStart);
  }
  body = redactSensitiveText(body.trim());
  const value = field === 'answer' ? { sourceIds, answer: body } : { summary: body.slice(0, 1200) };
  return { value, result: footer ? content.slice(footer.index + footer[0].length).trim() : undefined };
}

const revisionOriginal = (assistantId, input) =>
  (assistantId === 'quote-preparation' || assistantId === 'governance-review') && input?.原文;

export function streamedFields(assistantId, previewText, input) {
  if (previewText && assistantId !== 'requirement-analysis') return ['answer'];
  if (revisionOriginal(assistantId, input)) return [];
  if (assistantId === 'workbench') return ['message'];
  if (assistantId === 'daily-worklog') return ['progress', 'blockers'];
  return Object.hasOwn(narrativeFields, assistantId) ? [narrativeFields[assistantId]] : [];
}

function joinTextFields(value, fields) {
  for (const key of fields) {
    const parts = value?.[key];
    if (Array.isArray(parts) && parts.every(part => typeof part === 'string')) {
      value[key] = redactSensitiveText(parts.join(''));
    }
  }
}

export function restoreModelText(value, fields, assistantId) {
  if (assistantId === 'workbench' && Array.isArray(value?.message) && value.message.every(part => typeof part === 'string')) {
    // 模型有时把标题和列表项各放一片，却省略片首换行。普通句内切片仍连续拼接。
    const parts = value.message;
    const heading = /^(?:#{1,6}\s+\S.*|\*\*[^*\n]{2,30}\*\*)$/u;
    const item = /^(?:[-+*•]\s+|\d{1,3}[.)、]\s+)\S/u;
    value.message = parts.map((part, i) => i && !/^\s*\n/u.test(part) && !/\n\s*$/u.test(parts[i - 1])
      && (heading.test(part) || heading.test(parts[i - 1]) || item.test(part)) ? '\n' + part : part);
  }
  joinTextFields(value, fields);
  if (assistantId === 'test-design' && Array.isArray(value.cases)) {
    for (const item of value.cases) joinTextFields(item, ['steps', 'expected']);
  } else if (assistantId === 'analysis-learning') {
    joinTextFields(value.knowledge, ['body']);
    joinTextFields(value.skill, ['body']);
  }
  return value;
}

// 保存回执由业务服务生成，普通模型答复里的成功声明不能作为回执展示。
export function claimsPersonalMemory(text) {
  return typeof text === 'string' && /(?:^|[\n。！!])\s*(?:[【#*「\[]+\s*)?(?:(?:好的|好|可以)[，,。]\s*)?(?:我|系统)?(?:已经|已)(?:经)?(?:为你|帮你|将其|将这条(?:要求|偏好)?)?(?:记住|记为(?:你的)?长期偏好|(?:保存|存入|写入|记录)(?:到|为|了|至)?(?:你的|我的|个人|长期|这条)*(?:记忆|偏好))/u.test(text);
}

// 可预览的正文沿用各业务页面的字段，校验依赖出处或数值的回答由调用方决定何时展示。
function ordinaryText(assistantId, value, input) {
  if (assistantId === 'workbench') {
    return ['none', 'consult'].includes(value.reportIntent) && !claimsPersonalMemory(value.message) ? value.message : undefined;
  }
  if (assistantId === 'daily-worklog') {
    return [input?.progress && value.progress, input?.blockers && value.blockers].filter(v => typeof v === 'string' && v).join('\n\n');
  }
  const field = narrativeFields[assistantId];
  return field && Object.hasOwn(value, field) ? value[field] : undefined;
}

// 只展示完整的草稿文字。金额、时长等数量按数字和单位回查，允许经办人使用的自然改写。
function draftPreview(assistantId, value, input) {
  const parts = [];
  const list = items => Array.isArray(items) ? items : [];
  const quantities = text => (text.normalize('NFKC').match(/(?:-?\d[\d,]*(?:\.\d+)?|[零一二两三四五六七八九十百千万]+)\s*(?:个百分点|人时|人天|小时|分钟|万元|元|个月|[%天项台件次人])/gu) || [])
    .map(quantity => quantity.replace(/[\s,]/gu, ''));
  function append(text, sources) {
    if (typeof text !== 'string' || !text.trim()) return;
    const verified = new Set(sources.filter(source => typeof source === 'string').flatMap(quantities));
    for (const line of text.trim().split(/(?<=[。！？；\n])/u)) {
      if (/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|\bWF-[A-Za-z]\w*-\d+\b/iu.test(line)) continue;
      if (quantities(line).every(amount => verified.has(amount))) parts.push(line);
    }
  }
  if (assistantId === 'analysis-learning-review' || (assistantId === 'project-weekly-review' && input?.question)) {
    append(value.answer, [...list(input?.sources), ...list(input?.facts)].map(item => item?.text).concat(input?.draft || ''));
  } else if (assistantId === 'employee-work-report') {
    for (const item of list(value.rows).slice(0, 30)) {
      if (typeof item?.sourceQuote === 'string' && item.sourceQuote.trim() && input?.sourceText?.includes(item.sourceQuote)) {
        append(item.description, [item.sourceQuote]);
      }
    }
  } else if (assistantId === 'project-weekly-review') {
    const reported = new Set();
    for (const item of list(value.rows).slice(0, 30)) {
      const fact = Number.isInteger(item?.index) && input?.facts?.[item.index];
      if (fact && !reported.has(item.index) && typeof item.text === 'string' && item.text.length <= 500) {
        reported.add(item.index);
        append(item.text, [fact.text]);
      }
    }
  } else if (assistantId === 'test-design') {
    for (const item of list(value.cases).slice(0, 8)) {
      if (typeof item?.quote !== 'string' || !item.quote.trim() || item.quote.length > 160 || !input?.revision?.acceptanceCriteria?.includes(item.quote)) continue;
      for (const [text, limit] of [[item.title, 160], [item.steps, 2000], [item.expected, 2000]]) {
        if (typeof text === 'string' && text.length <= limit) append(text, [item.quote]);
      }
    }
  } else if (assistantId === 'inspection-rectification') {
    const sources = [input?.finding, ...list(input?.evidence)].map(item => item?.description);
    for (const text of [value.title, value.requirements, value.verification]) append(text, sources);
  } else {
    const verified = list(value.knowledge?.evidence).slice(0, 10).filter(item => typeof item?.quote === 'string'
      && item.quote.trim().length >= 3 && item.quote.length <= 500
      && list(input?.sources).some(source => source?.id === item.sourceId && source.text?.includes(item.quote)));
    if (verified.length) {
      for (const text of [value.knowledge.title, value.knowledge.body, value.knowledge.scope,
        value.skill?.name, value.skill?.description, value.skill?.body]) append(text, verified.map(item => item.quote));
    }
  }
  return parts.join('\n');
}

function draftStatus(assistantId, value) {
  const sections = assistantId === 'requirement-analysis' ? value.analysis : assistantId === 'project-planning' ? value.plan : value;
  for (const key of Object.hasOwn(progressLists, assistantId) ? progressLists[assistantId] : []) {
    if (Array.isArray(sections?.[key]) && sections[key].length) return `正在整理第 ${sections[key].length} 项${draftFields[key]}`;
  }
  if (assistantId === 'governance-review' && typeof value.note === 'string') return '正在起草核对说明';
  if (assistantId === 'inspection-rectification' && typeof value.verification === 'string') return '正在整理复验事项';
  if (['quote-preparation', 'application-follow-up'].includes(assistantId) && typeof value.description === 'string') return '正在起草办理说明';
  if (assistantId === 'analysis-learning' && (value.knowledge || value.skill)) return '正在整理知识与办理方法';
  return '';
}

export function subscribeModelStream(session, stream, { assistantId, input, previewText, tools = [], selectedSkills, reusedSkillCalls }, meter = stream) {
  const fields = streamedFields(assistantId, previewText, input);
  const markdownField = changeMarkdownField(assistantId);
  const original = revisionOriginal(assistantId, input);
  const selfReporting = new Set(tools.filter(tool => tool.reportsProgress).map(tool => tool.name));
  const skillCalls = new Map();
  const readingSkills = new Set();
  const internalResult = ['workbench-memory-intent', 'workbench-document-layout', 'test-design-coverage'].includes(assistantId);
  let source = '', sent = '', timer, lastFlush = 0, stage = '';
  let pendingRequest, shownAnswer = false, queried = false, started = false;
  function recordUsage(event) {
    if (!pendingRequest) return;
    const inputTokens = event?.inputTokens + (event?.cacheReadTokens ?? 0) + (event?.cacheWriteTokens ?? 0);
    const outputTokens = event?.outputTokens;
    // 适配器把未返回的计数也置零。单项无法区分是否漏报时，保留未知；输入包含两类缓存。
    const reported = count => Number.isSafeInteger(count) && count > 0 ? count : null;
    meter.usage?.({ model: pendingRequest.modelId, inputTokens: reported(inputTokens), outputTokens: reported(outputTokens) });
    pendingRequest = undefined;
  }
  function status(message) {
    if (message && stage !== message) meter?.status?.(message);
    stage = message;
  }
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    source = '';
    sent = '';
    lastFlush = 0;
    stage = '';
    stream?.reset();
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    lastFlush = performance.now();
    if (!source || stream.signal.aborted) return;
    let value = markdownField && changeMarkdownReply(source, markdownField)?.value;
    if (!value) {
      try {
        const json = source.trimStart().replace(/^\x60\x60\x60(?:json)?\s*/iu, '');
        // 引用型回答只接受已经闭合的数组，避免把编号的前半段当成有效出处。
        const partial = parsePartial(json);
        if (!partial || Object.getPrototypeOf(partial) !== Object.prototype) return;
        value = original || draftPreviews.has(assistantId) ? parsePartial(json, Allow.OBJ | Allow.ARR) : partial;
        // 自撰文稿的栏目只有标题和正文，随已生成的段落展示；需查证的其他回复继续等待引用数组闭合。
        if (previewText && !['workbench-compose', 'requirement-analysis'].includes(assistantId)) {
          value = parsePartial(json, Allow.OBJ | Allow.STR);
          if (Object.hasOwn(partial, 'answer')) value.answer = partial.answer;
        }
      } catch { return; }
    }
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return;
    value = mapJsonRefs(restoreModelText(value, fields, assistantId), fromModelRefText);
    let body;
    if (original && value.replacements?.length) {
      try {
        revisedText(original, value.replacements);
        body = value.replacements.map(item => item.replacement).filter(Boolean).join('\n\n');
      } catch { /* 候选修改尚未闭合或无法定位，等后续结果完成校验。 */ }
    } else if (previewText) body = previewText(value);
    else if (draftPreviews.has(assistantId)) body = draftPreview(assistantId, value, input);
    else body = ordinaryText(assistantId, value, input);
    if (typeof body === 'string' && body) {
      // 只阻止已经发现矛盾的预览。未写完的数字由下一次增量重新检查。
      if (arithmeticConflict(body)) return;
      // 段末的编号或凭据可能在下一段继续，待边界确定后再显示完整词。
      const next = redactSensitiveText(body.replace(/[\uD800-\uDBFF]$/u, '').replace(/[A-Za-z0-9_~+/=.:%@?-]+$/u, ''));
      if (!shownAnswer && !internalResult && next.trim()) {
        shownAnswer = true;
        status(queried ? '正在结合查询结果整理答复' : '正在整理答复内容');
      }
      if (!next.startsWith(sent)) stream.reset();
      if (next !== sent) stream.delta(next.startsWith(sent) ? next.slice(sent.length) : next);
      sent = next;
    } else if (sent) {
      stream.reset();
      sent = '';
    }
    const section = draftStatus(assistantId, value);
    if (section) status(section);
  }
  const stop = () => session.abort();
  stream?.signal.addEventListener('abort', stop, { once: true });
  const unsubscribe = session.onEvent(event => {
    if (event.type === 'provider_request') {
      recordUsage();
      pendingRequest = event;
    }
    if (event.type === 'turn_end') recordUsage(event);
    if (stream?.signal.aborted) return;
    if (event.type === 'tool_call') {
      reset();
      // 工作台和问策在获准执行时记录；其余工具由此记录每次调用，包括连续查询同一工具。
      if (!selfReporting.has(event.tool)) {
        const skill = selectedSkills?.get(event.args?.id);
        // 需求分析可能并发请求同一版本，只有首次读取开启进度。失败后重试可重新开启。
        const singleRead = assistantId === 'requirement-analysis' && event.tool === 'load_personal_skill' && skill;
        const progress = singleRead && readingSkills.has(skill) ? undefined : meter?.status?.(toolProgress(event.tool, event.args), true);
        if (singleRead) readingSkills.add(skill);
        if (event.tool === 'load_skill' || event.tool === 'load_personal_skill') skillCalls.set(event.callId, { started: progress, skill });
      }
    } else if (event.type === 'tool_result') {
      queried = true;
      const load = (event.tool === 'load_skill' || event.tool === 'load_personal_skill') && skillCalls.get(event.callId);
      if (load) {
        skillCalls.delete(event.callId);
        if (!event.isError && reusedSkillCalls?.has(event.callId)) return;
        if (event.isError && load.started) readingSkills.delete(load.skill);
        const received = !event.isError && load.skill;
        const details = { source: '本次业务可使用的已发布办理方法', action: '查找选定的版本并读取办理步骤。',
          result: received ? '已取得办理步骤，供本轮参考。' : '未取得可用的办理步骤。' };
        const name = received && load.skill.name;
        const version = received && /^v?\d+(\.\d+){0,3}$/iu.test(load.skill.version) ? '（版本 ' + load.skill.version + '）' : '';
        const source = typeof name === 'string' && !/[\r\n<>{}`]/u.test(name) && redactSensitiveText(name) === name
          ? '已发布的办理方法「' + name + '」' + version : details.source;
        meter?.recordStep?.(received ? '已读取适用的办理方法' : '未能读取选定的办理方法', { ...details, source }, load.started, details);
      } else if (event.isError) status('这次查询未能完成');
    } else if (event.type === 'text_delta') {
      if (!stream) return;
      source += event.delta;
      if (!lastFlush || performance.now() - lastFlush >= 48) flush();
      else if (!timer) timer = setTimeout(flush, 48 - (performance.now() - lastFlush));
    } else if (event.type === 'turn_end') {
      if (event.requestsAnotherTurn) reset();
      else if (stream) flush();
    }
  });
  return {
    parsed() {
      if (!shownAnswer && !internalResult) status('正在核对本轮办理结果');
    },
    start() {
      stream?.signal.throwIfAborted();
      reset();
      status(started ? '正在补全本轮答复' : modelProgress(assistantId));
      started = true;
    },
    close() {
      clearTimeout(timer);
      recordUsage();
      unsubscribe();
      stream?.signal.removeEventListener('abort', stop);
    },
  };
}
