import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';

function groupSources(sources) {
  const groups = [];
  let chars = 0, group = [];
  for (const row of sources) {
    if (!row.materialId) continue;
    if (group.length && (group.length >= 100 || chars + row.text.length > 40000)) {
      groups.push(group);
      group = [];
      chars = 0;
    }
    group.push(row);
    chars += row.text.length;
  }
  if (group.length) groups.push(group);
  return groups;
}

// 同一轮的各批次各有独立的模型上下文。复用已读正文之前，仍调用原加载器复查权限和发布版本。
function batchSkills(skills, bodies) {
  return skills.map(skill => {
    if (!skill.loadBody) return skill;
    let sent = false;
    return { ...skill, async loadBody() {
      const body = await skill.loadBody();
      if (body) bodies.set(skill.id, body);
      if (sent) return null;
      sent = true;
      return bodies.get(skill.id);
    } };
  });
}

export async function runWithBatches(run, request, options, setBatch) {
  const groups = groupSources(request.input.sources);
  if (groups.length < 2) return run(request, options);
  const common = request.input.sources.filter(s => !s.materialId);
  const meter = currentAssistantUsage();
  const bodies = new Map(), loads = new Map(), rows = new Map();
  const receipts = [], replies = [];
  let runtime, changed = false;
  for (const [index, group] of groups.entries()) {
    const label = '第 ' + (index + 1) + '/' + groups.length + ' 批';
    currentAssistantStream()?.signal.throwIfAborted();
    meter?.status('正在分析' + label + '资料');
    setBatch(group);
    const result = await run({
      ...request, sessionId: request.sessionId && request.sessionId + '-' + index,
      skills: batchSkills(request.skills, bodies), previewText: () => undefined,
      systemPrompt: request.systemPrompt + '\n本轮分批核对材料。只报告当前批中有依据的需求和本批结论，相关内容与既有条目使用相同名称。平台最终合并各批。没有相关条目时返回空数组。不要推断未读材料。',
      input: { ...request.input, batch: label, sources: [...common, ...group] },
    }, options);
    const { value } = result;
    if (!value?.reply || (value.analysis !== null && !Array.isArray(value.analysis?.requirements))) {
      throw Object.assign(new Error(label + '资料未能形成完整评估，请重新核对后再试。'), { status: 502 });
    }
    runtime = result.runtime;
    for (const skill of runtime?.skillLoads || []) loads.set(skill.id, skill);
    receipts.push({ sessionId: runtime?.sessionId, count: group.length });
    replies.push(label + '\n' + value.reply);
    changed ||= Boolean(value.analysis);
    for (const item of value.analysis?.requirements || []) {
      if (!item) continue;
      // 同名但范围不同的条目分列，防止不同章节互相覆盖。
      const { evidence, ...fields } = item;
      const key = JSON.stringify(fields);
      if (!rows.has(key)) rows.set(key, { ...fields, evidence: [] });
      if (Array.isArray(evidence)) rows.get(key).evidence.push(...evidence);
    }
    meter?.recordStep('已核对' + label + '资料', {
      source: group[0].sourceName + ' ' + group[0].locator + ' 至 ' + group.at(-1).sourceName + ' ' + group.at(-1).locator,
      action: '按原件顺序核对本批内容，保留出处', result: '已读 ' + group.length + ' 段，累计整理 ' + rows.size + ' 项。',
    });
  }
  const reply = replies.join('\n\n');
  return {
    value: { reply, analysis: changed ? { summary: '已分 ' + groups.length + ' 批核对材料。', requirements: [...rows.values()] } : null },
    runtime: { ...runtime, skillLoads: [...loads.values()], batches: receipts },
  };
}
