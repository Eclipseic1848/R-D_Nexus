import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';

export function groupSources(sources) {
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

export async function runWithBatches(run, request, options, groups) {
  if (groups.length < 2) return run(request, options);
  const common = request.input.sources.filter(s => !s.materialId);
  const meter = currentAssistantUsage();
  // 短行很多时，按批整理后一次交给模型。避免前一批寻找尚未提供的末段或重复改写原评估。
  const total = groups.flat().reduce((sum, s) => sum + s.text.length, 0);
  if (groups.length <= 2 && total <= 40000) {
    const batches = groups.map(group => ({ count: group.length, start: group[0].locator, end: group.at(-1).locator }));
    meter?.recordStep('已按批核对原文位置', {
      source: '本次分析的附件', action: '逐批清点资料，合并首尾段落及各自的页码、行号',
      result: batches.map((batch, i) => '第 ' + (i + 1) + ' 批 ' + batch.count + ' 段，截止' + batch.end).join('。'),
    });
    const result = await run(request, options);
    return { ...result, runtime: { ...result.runtime, batches } };
  }
  const bodies = new Map(), loads = new Map(), rows = new Map();
  const receipts = [], replies = [];
  let runtime, changed = false;
  for (const [index, group] of groups.entries()) {
    const label = '第 ' + (index + 1) + '/' + groups.length + ' 批';
    currentAssistantStream()?.signal.throwIfAborted();
    meter?.status('正在分析' + label + '资料');
    const result = await run({
      ...request, sessionId: request.sessionId && request.sessionId + '-' + index,
      skills: batchSkills(request.skills, bodies), previewText: () => undefined,
      systemPrompt: request.systemPrompt + '\n本轮分批核对材料。只报告当前批中有依据的需求和本批结论，相关内容与既有条目使用相同名称。平台最终合并各批。若当前批中没有用户要求的原文或末段，直接返回空数组，其余批次由平台接续核对。不要推断未读材料。',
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
      // 各批返回的 JSON 属性顺序不固定，按字段名比较，保留原值、条目编号和数组顺序。
      const key = JSON.stringify(Object.entries(fields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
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
