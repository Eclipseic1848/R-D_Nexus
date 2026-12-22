import { currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { runCoreMindJson } from '../assistants/coremind-runtime.mjs';

function selectionFlags(value, methods, analysis) {
  if (analysis && value?.selected !== undefined) {
    const refs = new Set(methods.map(item => item.ref));
    if (value.uses !== undefined || !Array.isArray(value.selected) || !value.selected.every(ref => refs.has(ref))) return;
    const chosen = new Set(value.selected);
    return methods.map(item => chosen.has(item.ref));
  }
  // 旧格式仅在每个候选恰好对应一个布尔值时有效，缺项时无法推断漏掉了哪一项。
  if (Array.isArray(value?.uses) && value.uses.length === methods.length
    && value.uses.every(flag => typeof flag === 'boolean')) return value.uses;
}

export async function chooseTurnSkills(candidates, { assistantKey = 'analysis', message, history = [], materials = [], onInvalid },
  { run = runCoreMindJson, ...options } = {}) {
  if (!candidates.length) return { ids: [] };
  const analysis = assistantKey === 'analysis';
  const methods = candidates.map(({ name, description }, i) => ({
    ...(analysis && { ref: 'M' + (i + 1) }), name: name.slice(0, 200), description: description.slice(0, 1000),
  }));
  const request = {
    assistantId: 'requirement-skill-selection',
    systemPrompt: '根据本轮业务目标，从' + (analysis ? '可用' : '已收藏') + '的候选方法中选出确实能帮助交付本轮结果的项，可以全部不选。'
      + '区分要求处理、明确排除和仅用作对比的事项。目标尚不清楚时，适用的需求澄清方法可以帮助推进。'
      + '优先看本轮原话与材料，上文用于理解指代。多项方法能共同完成已明确的任务时可以同时选。'
      + '只有当方法对应不同交付物且上下文无法判定目标时，全部不选，并填写一句能区分两个目标的业务问题。'
      + (analysis ? '返回 JSON {"selected":[],"question":""}。selected 只填写选中方法的 ref 字符串，直接从本轮 candidates 复制。明确排除的方法不选，全部不选时返回空数组。'
        : '返回 JSON {"uses":[true,false],"question":""}，按输入顺序每项一个布尔值。'),
    input: { question: message, history: history.filter(item => typeof item.content === 'string').slice(-4)
      .map(({ role, content }) => ({ role, content: content.slice(0, 800) })),
      materials: materials.map(({ name, excerpts }) => ({ name, text: excerpts.map(item => item.text).join('\n').slice(0, 800) })),
      candidates: methods },
    previewText: () => undefined,
  };
  let result;
  try {
    result = await run(request, options);
  } catch (error) {
    if (!analysis || error.code !== 'invalid_model_result') throw error;
  }
  const { value, runtime } = result ?? {};
  const flags = selectionFlags(value, methods, analysis);
  if (!flags) {
    onInvalid?.();
    if (!analysis) throw Object.assign(new Error('暂时无法判断办理方法的适用范围，请重试'), { status: 502 });
    currentAssistantUsage()?.recordStep('已核对候选办理方法', {
      source: `本轮可用的 ${methods.length} 项候选方法`, action: '将自动选用结果与候选名单核对',
      result: '推荐结果无法核实，本次推荐未选用办理方法，继续按需求原文和资料分析。',
    });
    return { ids: [] };
  }
  const ids = candidates.filter((_, index) => flags[index]).map(skill => skill.id);
  const question = !ids.length && candidates.length >= 2 && typeof value.question === 'string'
    ? value.question.trim().match(/^[^？?]+[？?]?/u)?.[0] : '';
  return { ids, ...(question && { question, runtime }) };
}
