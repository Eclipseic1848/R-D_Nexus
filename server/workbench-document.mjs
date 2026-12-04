import { claimsPersonalMemory } from './model-stream.mjs';

function documentText(value, preview = false, documentTitle) {
  if (!value || (value.title != null && typeof value.title !== 'string')
    || (value.answer != null && typeof value.answer !== 'string')
    || (value.sections != null && !Array.isArray(value.sections))) return;
  const blocks = [];
  if (value.answer?.trim()) blocks.push(value.answer.trim());
  for (const section of value.sections || []) {
    const body = Array.isArray(section?.body) && section.body.every(part => typeof part === 'string')
      ? section.body.join('') : section?.body;
    if (typeof section?.heading !== 'string' || !section.heading.trim()
      || typeof body !== 'string' || !body.trim()) {
      if (preview) break;
      return;
    }
    blocks.push('## ' + section.heading.trim(), body.trim());
  }
  if (!blocks.length) return;
  const message = [documentTitle || value.title?.trim(), ...blocks].filter(Boolean).join('\n\n');
  if (!claimsPersonalMemory(message)) return message;
}

export async function composeWorkbenchDocument(request, { run, dataRoot, documentTitle = /** @type {string | undefined} */ (undefined) }) {
  const prompt = {
    assistantId: 'workbench-compose', input: documentTitle ? { ...request, 本轮指定的主标题: documentTitle } : request,
    previewText: value => documentText(value, true, documentTitle),
    systemPrompt: [
      '根据本人本轮给出的事实和本对话中已说明的材料，直接完成其要求的文稿。材料少就写短，只陈述有依据的内容；未指定的项目、日期、数量、结论与原因均不补造。',
      '起草前根据文种、本轮要求和适用的个人偏好规划文稿结构，区分整篇主标题、栏目或章节的小标题、正文写法。同一部位有冲突时本轮要求优先；本轮只指定主标题不会覆盖已约定的栏目名称。每个有指定名称的部位使用对应原文，保留原位置和顺序；其余部位按材料组织。不要解释排版选择。',
      '返回 JSON。title 是整篇主标题，无需主标题时为 null。无栏目时 answer 是整篇正文，sections 可省略。一句话或润色稿直接写在 answer。分栏目时 sections 依呈现顺序填写，每项含 heading（这个栏目的标题原文，不加 Markdown 标记）和 body（这个栏目实际要写的正文字符串，段落用换行分隔）。此时 answer 只放确有需要的导语，否则填 null。',
      '当使用者为某类文稿约定了栏目名字，应把该名称直接放入适合的 sections 项的 heading，再把本次提供的相关事实写在它的 body 中。只在对应部位写一次标题。各栏目内容应共同构成可直接使用的文稿。',
    ].join('\n'),
  };
  const { value } = await run(prompt, { dataRoot });
  let message = documentText(value, false, documentTitle);
  if (!message) {
    const corrected = await run({ ...prompt, systemPrompt: prompt.systemPrompt +
      '\n上次没有给出完整文稿。按本轮写作要求重新给出 title 和正文；有栏目时逐项补全 sections 的 heading 和 body。只交付文稿。' }, { dataRoot });
    message = documentText(corrected.value, false, documentTitle);
  }
  if (!message) throw Object.assign(new Error('本轮文稿未完成，请重试。'), { status: 502 });
  return { message, itemIds: [], items: [], links: [] };
}
