import { parse as parsePartial, Allow } from 'partial-json';
import { redactSensitiveText } from 'coremind-ai/internal';

const narrativeFields = {
  wence: 'message', 'requirement-analysis': 'reply', 'project-planning': 'reply',
  'product-version-planning': 'reply', 'project-execution': 'answer', 'requirement-change-impact': 'summary',
  'quote-preparation': 'description', 'application-follow-up': 'description', 'governance-review': 'note',
};
const toolSubjects = {
  read_my_inbox: '待办事项', read_my_work_report: '本人日报', read_person_week: '本周投入',
  read_staffing_match: '团队排期', read_center_staffing: '中心人员与排期', read_center_finance: '成本与收入',
  read_individual_compensation: '薪酬明细', read_resource_schedule: '资源排期', read_equipment_window: '设备预约',
  read_customer_evidence: '客户与合同', search_center_knowledge: '知识原文', search_knowledge: '知识原文',
  read_knowledge_source: '引用段落', read_business_check: '业务明细', read_indicator_period: '期间读数',
  read_indicator_source: '指标原始记录', find_indicator_periods: '统计期间', read_project_progress: '项目进展',
  read_requirement_sources: '需求材料', read_requirement_source: '需求材料', read_project_source: '项目资料',
  read_version_evidence: '版本依据', read_learning_source: '需求原文', read_project_weekly_facts: '本周项目记录',
  find_business_entry: '业务入口', load_skill: '办理方法',
};
const draftFields = {
  cases: '测试用例', rows: '工作条目', items: '版本范围', changes: '修改项', requirements: '需求条目',
  tasks: '计划任务', milestones: '里程碑',
};

export function streamedFields(assistantId, previewText) {
  if (previewText) return ['answer'];
  if (assistantId === 'workbench') return ['message'];
  if (assistantId === 'daily-worklog') return ['progress', 'blockers'];
  return Object.hasOwn(narrativeFields, assistantId) ? [narrativeFields[assistantId]] : [];
}

export function restoreModelText(value, fields) {
  for (const key of fields) {
    const parts = value[key];
    if (Array.isArray(parts) && parts.every(part => typeof part === 'string')) {
      value[key] = redactSensitiveText(parts.join(''));
    }
  }
  return value;
}

// 可预览的正文沿用各业务页面的字段，校验依赖出处或数值的回答由调用方决定何时展示。
function ordinaryText(assistantId, value, input) {
  if (assistantId === 'workbench') {
    return ['none', 'consult'].includes(value.reportIntent) ? value.message : undefined;
  }
  if (assistantId === 'daily-worklog') {
    return [input?.progress && value.progress, input?.blockers && value.blockers].filter(v => typeof v === 'string' && v).join('\n\n');
  }
  const field = narrativeFields[assistantId];
  return field && Object.hasOwn(value, field) ? value[field] : undefined;
}

function draftStatus(value) {
  const sections = { ...value.analysis, ...value.plan, ...value };
  for (const key of Object.keys(draftFields).reverse()) {
    if (Array.isArray(sections[key]) && sections[key].length) return `正在整理${draftFields[key]} · 第 ${sections[key].length} 项`;
  }
  if (typeof value.note === 'string') return '正在起草核对说明';
  if (typeof value.verification === 'string') return '正在整理复验事项';
  if (typeof value.description === 'string') return '正在起草办理说明';
  if (value.knowledge || value.skill) return '正在整理知识与办理方法';
  return '';
}

export function subscribeModelStream(session, stream, { assistantId, input, previewText }, meter = stream) {
  const fields = streamedFields(assistantId, previewText);
  let source = '', sent = '', timer, lastFlush = 0, stage = '';
  let pendingRequest;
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
    if (message && stage !== message) stream.status(message);
    stage = message;
  }
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    source = '';
    sent = '';
    lastFlush = 0;
    stage = '';
    stream.reset();
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    lastFlush = performance.now();
    if (!source || stream.signal.aborted) return;
    let value;
    try {
      const json = source.trimStart().replace(/^\x60\x60\x60(?:json)?\s*/iu, '');
      // 引用型回答只接受已经闭合的数组，避免把编号的前半段当成有效出处。
      const partial = parsePartial(json);
      if (!partial || Object.getPrototypeOf(partial) !== Object.prototype) return;
      value = partial;
      if (previewText) {
        value = parsePartial(json, Allow.OBJ | Allow.STR);
        if (Object.hasOwn(partial, 'answer')) value.answer = partial.answer;
      }
    } catch { return; }
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return;
    restoreModelText(value, fields);
    const body = previewText ? previewText(value) : ordinaryText(assistantId, value, input);
    if (typeof body === 'string' && body) {
      // 段末的编号或凭据可能在下一段继续，待边界确定后再显示完整词。
      const next = redactSensitiveText(body.replace(/[\uD800-\uDBFF]$/u, '').replace(/[A-Za-z0-9_~+/=.:%@?-]+$/u, ''));
      if (!next.startsWith(sent)) stream.reset();
      if (next !== sent) stream.delta(next.startsWith(sent) ? next.slice(sent.length) : next);
      sent = next;
    } else if (sent) {
      stream.reset();
      sent = '';
    }
    const section = draftStatus(value);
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
    if (!stream || stream.signal.aborted) return;
    if (event.type === 'tool_call') {
      reset();
      status('正在核对' + (toolSubjects[event.tool] || '业务记录'));
    } else if (event.type === 'text_delta') {
      if (!source) status('正在整理答复');
      source += event.delta;
      if (!lastFlush || performance.now() - lastFlush >= 48) flush();
      else if (!timer) timer = setTimeout(flush, 48 - (performance.now() - lastFlush));
    } else if (event.type === 'turn_end') {
      if (event.requestsAnotherTurn) reset();
      else flush();
    }
  });
  return {
    start() {
      if (!stream) return;
      stream.signal.throwIfAborted();
      reset();
      status('正在分析问题');
    },
    close() {
      clearTimeout(timer);
      recordUsage();
      unsubscribe();
      stream?.signal.removeEventListener('abort', stop);
    },
  };
}
