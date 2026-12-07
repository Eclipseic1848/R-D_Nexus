import { claimsPersonalMemory } from '../assistants/model-stream.mjs';

const layoutPrompt = [
  '你在为本轮实际要交付的文稿规划格式。本人偏好是 Hindsight 召回的候选，逐条判断是否适用于本轮的文种及场景。同一偏好可能同时规定栏目命名和分条，两者要各自落实。本轮明确要求优先；替换整篇主标题并不会取消原来的栏目或分条规则。',
  '输出 {"uses":[true,false],"title":null,"headings":[],"list":"none","listQuote":null}。uses 按候选顺序逐一填布尔值。尚未适用、已被本轮全面替代的为 false；部分仍适用则为 true。当前问题和适用偏好可作为排版依据，历史帮助消解指代。',
  'title 只填明确指定给整篇文稿的准确名字。headings 是各已约定的具体栏目标题，按实际呈现顺序；标题前需要一个自由命名的栏目可以在相应位置填 null。名字逐字摘自本轮话或适用偏好，只取名字本身，不带限定词、引号或 Markdown。没有约定名字就用 null 或 []，不臆造示例。',
  'list 是本次正文应采用的条目形式：bullets（分条）、numbered（顺序编号）或 none。要求列要点、每段拆开列等均表达格式意图。若使用条目，listQuote 逐字摘取本轮或已选偏好中支持该决定的短语，否则为 null。不要生成正文。',
].join('\n');

async function planLayout(request, preferences, run, dataRoot) {
  const prompt = { assistantId: 'workbench-document-layout', systemPrompt: layoutPrompt,
    input: { ...request, 本人偏好: preferences } };
  let prior;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { value } = await run(attempt ? { ...prompt, input: { ...prompt.input, 上次输出: prior },
      systemPrompt: layoutPrompt + '\n核对候选条数和逐字出处，重新给出完整排版计划。' } : prompt, { dataRoot });
    prior = value;
    if (!Array.isArray(value?.uses) || value.uses.length !== preferences.length
      || !value.uses.every(used => typeof used === 'boolean')) continue;
    const selected = preferences.filter((_, i) => value.uses[i]);
    const sources = [request.问题, ...selected];
    const quoted = name => typeof name === 'string' && !!name.trim() && !/[\r\n]/u.test(name) && sources.some(text => text.includes(name));
    const headings = value.headings ?? [];
    if ((value.title != null && !quoted(value.title)) || !Array.isArray(headings)
      || !headings.every(name => name === null || quoted(name))
      || !['none', 'bullets', 'numbered'].includes(value.list)
      || (value.list !== 'none' && !quoted(value.listQuote))) continue;
    return { preferences: selected, title: value.title, headings, list: value.list };
  }
  throw Object.assign(new Error('文稿格式未核对完整，请重试。'), { status: 502 });
}

function listBody(text, mode) {
  if (mode !== 'bullets' && mode !== 'numbered') return text;
  const lines = text.split(/\n+|(?<=[。！？；])(?=\S)/u)
    .map(line => line.trim().replace(/^(?:[-+*]\s+|•\s*|\d{1,3}(?:[.)]\s+|、\s*))/u, '')).filter(Boolean);
  return lines.map((line, i) => (mode === 'numbered' ? (i + 1) + '. ' : '- ') + line).join('\n');
}

function documentText(value, preview = false, documentTitle, layout) {
  if (!value || (value.title != null && typeof value.title !== 'string')
    || (value.answer != null && typeof value.answer !== 'string')
    || (value.sections != null && !Array.isArray(value.sections))) return;
  const headings = layout?.headings || [];
  let sections = value.sections || [];
  let lead = value.answer?.trim() || '';
  if (!sections.length && lead && headings.length === 1 && headings[0]) {
    // 单栏目有时以单段正文返回，保留正文并使用已核验的栏目名。
    sections = [{ body: lead }];
    lead = '';
  }
  if (!preview && sections.length < headings.length) return;
  const blocks = [];
  if (lead && !claimsPersonalMemory(lead)) blocks.push(listBody(lead, layout?.list));
  else if (lead) return;
  for (const [i, section] of sections.entries()) {
    const heading = headings[i] || section?.heading;
    const body = Array.isArray(section?.body) && section.body.every(part => typeof part === 'string')
      ? section.body.join('') : section?.body;
    if (typeof heading !== 'string' || !heading.trim() || typeof body !== 'string' || !body.trim()) {
      if (preview) break;
      return;
    }
    if (claimsPersonalMemory(body)) return;
    blocks.push('## ' + heading.trim(), listBody(body.trim(), layout?.list));
  }
  if (!blocks.length) return;
  const message = [documentTitle || layout?.title || value.title?.trim(), ...blocks].filter(Boolean).join('\n\n');
  if (!claimsPersonalMemory(message)) return message;
}

export async function composeWorkbenchDocument(request, { run, dataRoot, documentTitle = /** @type {string | undefined} */ (undefined), preferences = /** @type {string[]} */ ([]) }) {
  const layout = preferences.length ? await planLayout(request, preferences, run, dataRoot) : undefined;
  const input = documentTitle ? { ...request, 本轮指定的主标题: documentTitle } : request;
  const prompt = {
    assistantId: 'workbench-compose', input: layout?.preferences.length || layout?.title || layout?.headings.length || (layout && layout.list !== 'none')
      ? { ...input, 本轮写作排版: { 主标题: documentTitle || layout.title, 栏目顺序: layout.headings, 条目形式: layout.list }, 适用的个人偏好: layout.preferences } : input,
    previewText: value => documentText(value, true, documentTitle, layout),
    systemPrompt: [
      '根据本人本轮给出的事实和本对话中已说明的材料，直接完成其要求的文稿。材料少就写短，只陈述有依据的内容；未指定的项目、日期、数量、结论与原因均不补造。',
      '起草前根据文种、本轮要求和适用的个人偏好规划文稿结构，区分整篇主标题、栏目或章节的小标题、正文写法。同一部位有冲突时本轮要求优先；本轮只指定主标题不会覆盖已约定的栏目名称。每个有指定名称的部位使用对应原文，保留原位置和顺序；其余部位按材料组织。不要解释排版选择。',
      '返回 JSON。title 是整篇主标题，无需主标题时为 null。无栏目时 answer 是整篇正文，sections 可省略。一句话或润色稿直接写在 answer。分栏目时 sections 依呈现顺序填写，每项含 heading（这个栏目的标题原文，不加 Markdown 标记）和 body（这个栏目实际要写的正文字符串，段落用换行分隔）。此时 answer 只放确有需要的导语，否则填 null。',
      '如输入有本轮写作排版，按给定栏目顺序为每栏写真实正文。空的栏目名可自行拟定。需要条目时，每个要点独占一行。其他风格要求取自适用的个人偏好。',
      '当使用者为某类文稿约定了栏目名字，应把该名称直接放入适合的 sections 项的 heading，再把本次提供的相关事实写在它的 body 中。只在对应部位写一次标题。各栏目内容应共同构成可直接使用的文稿。',
    ].join('\n'),
  };
  const { value } = await run(prompt, { dataRoot });
  let message = documentText(value, false, documentTitle, layout);
  if (!message) {
    const corrected = await run({ ...prompt, systemPrompt: prompt.systemPrompt +
      '\n上次没有给出完整文稿。按本轮写作要求重新给出 title 和正文；有栏目时逐项补全 sections 的 heading 和 body。只交付文稿。' }, { dataRoot });
    message = documentText(corrected.value, false, documentTitle, layout);
  }
  if (!message) throw Object.assign(new Error('本轮文稿未完成，请重试。'), { status: 502 });
  return { message, itemIds: [], items: [], links: [] };
}
