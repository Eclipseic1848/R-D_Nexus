import { claimsPersonalMemory } from './model-stream.mjs';

function documentText(value) {
  if (!value || typeof value.answer !== 'string' || !value.answer.trim()
    || (value.title != null && typeof value.title !== 'string')) return;
  const message = [value.title?.trim(), value.answer.trim()].filter(Boolean).join('\n\n');
  if (!claimsPersonalMemory(message)) return message;
}

export async function composeWorkbenchDocument(request, { run, dataRoot }) {
  const prompt = {
    assistantId: 'workbench-compose', input: request, previewText: documentText,
    systemPrompt: [
      '根据本人本轮给出的事实和本对话中已说明的材料，直接完成其要求的文稿。材料少就写短，只陈述有依据的内容；未指定的项目、日期、数量、结论与原因均不补造。',
      '返回 JSON，依次填写 title 和 answer。title 是开篇标题，answer 是从标题下一行开始可直接使用的正文。为一句话、润色或不需要标题的文稿时 title 为 null。',
      '本人本轮指定的格式优先，其次沿用适用于这份文稿的个人偏好。本人指定首个标题或小标题时，把指定的标题原文字词单独填进 title。正文直接写内容，同一标题只出现一次。无需说明你采用了哪种格式。',
    ].join('\n'),
  };
  const { value } = await run(prompt, { dataRoot });
  let message = documentText(value);
  if (!message) {
    const corrected = await run({ ...prompt, systemPrompt: prompt.systemPrompt +
      '\n上次未返回可直接使用的正文。按 title 和 answer 字段重新起草；只交付文稿，不回复记忆办理情况。' }, { dataRoot });
    message = documentText(corrected.value);
  }
  if (!message) throw Object.assign(new Error('本轮文稿未完成，请重试。'), { status: 502 });
  return { message, itemIds: [], items: [], links: [] };
}
