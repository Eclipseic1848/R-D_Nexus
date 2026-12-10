import { runCoreMindJson } from '../assistants/coremind-runtime.mjs';

export async function chooseTurnSkills(candidates, { message, history = [], materials = [] }, { run = runCoreMindJson, ...options } = {}) {
  if (!candidates.length) return { ids: [] };
  const { value, runtime } = await run({
    assistantId: 'requirement-skill-selection',
    systemPrompt: '根据本轮业务目标，从已收藏的候选方法中选出确实能帮助交付本轮结果的项，可以全部不选。'
      + '区分要求处理、明确排除和仅用作对比的事项。目标尚不清楚时，适用的需求澄清方法可以帮助推进。'
      + '优先看本轮原话与材料，上文用于理解指代。多项方法能共同完成已明确的任务时可以同时选。'
      + '只有当方法对应不同交付物且上下文无法判定目标时，全部不选，并填写一句能区分两个目标的业务问题。'
      + '返回 JSON {"uses":[true,false],"question":""}，按输入顺序每项一个布尔值。',
    input: { question: message, history: history.filter(item => typeof item.content === 'string').slice(-4)
      .map(({ role, content }) => ({ role, content: content.slice(0, 800) })),
      materials: materials.map(({ name, excerpts }) => ({ name, text: excerpts.map(item => item.text).join('\n').slice(0, 800) })),
      candidates: candidates.map(({ name, description }) => ({ name: name.slice(0, 200), description: description.slice(0, 1000) })) },
    previewText: () => undefined,
  }, options);
  if (!Array.isArray(value?.uses) || value.uses.length !== candidates.length || !value.uses.every(flag => typeof flag === 'boolean')) {
    throw Object.assign(new Error('暂时无法判断办理方法的适用范围，请重试'), { status: 502 });
  }
  const ids = candidates.filter((_, index) => value.uses[index]).map(skill => skill.id);
  const question = !ids.length && candidates.length >= 2 && typeof value.question === 'string'
    ? value.question.trim().match(/^[^？?]+[？?]?/u)?.[0] : '';
  return { ids, ...(question && { question, runtime }) };
}
