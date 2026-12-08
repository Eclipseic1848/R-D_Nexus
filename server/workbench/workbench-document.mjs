import { claimsPersonalMemory } from '../assistants/model-stream.mjs';
import { currentAssistantUsage } from '../assistants/assistant-stream.mjs';

const layoutPrompt = [
  '你在为本轮实际要交付的文稿规划格式。本人偏好是 Hindsight 召回的候选，逐条判断是否适用于本轮的文种及场景。同一偏好可能同时规定栏目命名和分条，两者要各自落实。本轮明确要求优先；替换整篇主标题并不会取消原来的栏目或分条规则。',
  '输出 {"uses":[true,false],"title":null,"headings":[],"replacements":[],"list":"none","listQuote":null}。先从本轮原话定位材料的文种或用途，对照每条偏好写明的适用对象，按候选顺序把是否适用填到 uses。文种和用途相关为 true，不相关为 false。即使本轮临时改标题、栏目或条目写法，仍按文种和用途判断 uses。再用 title、headings、replacements 和 list 记录实际排版。历史只帮助消解指代。',
  '本轮为已约定的同一栏目重新命名时，replacements 填 [{"from":"从本人偏好摘取的原栏目名","to":"从本轮要求摘取的新栏目名"}]，headings 只列生效的新名。整篇主标题和新增栏目各自独立，不属于替换。无栏目改名时 replacements 填 []。',
  'title 只填明确指定给整篇文稿的准确名字。headings 是各已约定的具体栏目标题，按实际呈现顺序；标题前需要一个自由命名的栏目可以在相应位置填 null。名字逐字摘自本轮话或适用偏好，只取名字本身，不带限定词、引号或 Markdown。没有约定名字就用 null 或 []，不臆造示例。',
  'list 是本次正文应采用的条目形式：bullets（分条）、numbered（顺序编号）或 none。要求列要点、每段拆开列等均表达格式意图。若使用条目，listQuote 逐字摘取本轮或已选偏好中支持该决定的短语，否则为 null。不要生成正文。',
].join('\n');

async function planLayout(request, preferences, run, dataRoot) {
  const systemPrompt = request.本轮指定的主标题 ? layoutPrompt
    + '\n已从本轮原话核对「本轮指定的主标题」。此主标题只命名整篇文稿。另按文种核对本人偏好，逐项保留适用的栏目名、顺序和分条要求；仅在本轮明确修改对应栏目时替换。' : layoutPrompt;
  const prompt = { assistantId: 'workbench-document-layout', systemPrompt,
    input: { ...request, 本人偏好: preferences } };
  let prior;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { value } = await run(attempt ? { ...prompt, input: { ...prompt.input, 上次输出: prior },
      systemPrompt: systemPrompt + '\n核对候选条数和逐字出处，重新给出完整排版计划。' } : prompt, { dataRoot });
    prior = value;
    if (!Array.isArray(value?.uses) || value.uses.length !== preferences.length
      || !value.uses.every(used => typeof used === 'boolean')) continue;
    const selected = preferences.filter((_, i) => value.uses[i]);
    const sources = [request.问题, ...selected];
    const quoted = (name, texts = sources) => typeof name === 'string' && !!name.trim() && !/[\r\n]/u.test(name) && texts.some(text => text.includes(name));
    const headings = value.headings ?? [];
    const replacements = value.replacements ?? [];
    if ((value.title != null && !quoted(value.title)) || !Array.isArray(headings)
      || !Array.isArray(replacements) || !replacements.every(pair => pair && pair.from !== pair.to
        && quoted(pair.from, selected) && quoted(pair.to, [request.问题]))
      || !headings.every(name => name === null || quoted(name))
      || !['none', 'bullets', 'numbered'].includes(value.list)
      || (value.list !== 'none' && !quoted(value.listQuote))) continue;
    const renamed = new Map(replacements.map(pair => [pair.from, pair.to]));
    const finalHeadings = headings.map(heading => renamed.get(heading) ?? heading);
    for (const { to } of replacements) if (!finalHeadings.includes(to)) finalHeadings.push(to);
    return { preferences: selected, title: value.title, list: value.list, replacements,
      headings: finalHeadings.filter((heading, i) => !replacements.some(pair => pair.to === heading) || finalHeadings.indexOf(heading) === i) };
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
  const groups = [];
  for (const [i, section] of sections.entries()) {
    const proposedHeading = typeof section?.heading === 'string' ? section.heading.trim() : undefined;
    const renamed = layout?.replacements.find(pair => pair.from === proposedHeading);
    const heading = renamed?.to || headings[i] || section?.heading;
    const body = Array.isArray(section?.body) && section.body.every(part => typeof part === 'string')
      ? section.body.join('') : section?.body;
    if (typeof heading !== 'string' || !heading.trim() || typeof body !== 'string' || !body.trim()) {
      if (preview) break;
      return;
    }
    if (claimsPersonalMemory(body)) return;
    // 同一栏目改名后仍可有多段事实，合并正文并保留第一次出现的位置。
    const group = layout?.replacements.some(pair => pair.to === heading) && groups.find(item => item.heading === heading);
    if (group) group.bodies.push(body.trim());
    else groups.push({ heading, bodies: [body.trim()] });
  }
  for (const group of groups) blocks.push('## ' + group.heading.trim(), listBody(group.bodies.join('\n'), layout?.list));
  if (!blocks.length) return;
  const message = [documentTitle || layout?.title || value.title?.trim(), ...blocks].filter(Boolean).join('\n\n');
  if (!claimsPersonalMemory(message)) return message;
}

export async function composeWorkbenchDocument(request, { run, dataRoot, documentTitle = /** @type {string | undefined} */ (undefined), preferences = /** @type {string[]} */ ([]) }) {
  const input = documentTitle ? { ...request, 本轮指定的主标题: documentTitle } : request;
  const layout = preferences.length ? await planLayout(input, preferences, run, dataRoot) : undefined;
  if (layout) currentAssistantUsage()?.recordStep('已核对本轮文稿的排版要求', { source: '本轮写作要求和召回的个人偏好',
    action: '按文稿用途筛选偏好，核对指定的主标题、栏目和分条方式。',
    result: `本轮采用 ${layout.preferences.length} 条偏好，排版计划中有 ${layout.headings.length} 个栏目。` });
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
  currentAssistantUsage()?.recordStep('已整理出本轮文稿', { source: '本轮提供的材料和对话上文',
    action: '根据写作要求组织正文，核对文稿是否完整。', result: '已生成可供本人核对和复制的文稿。' });
  return { message, itemIds: [], items: [], links: [] };
}
