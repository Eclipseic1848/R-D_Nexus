import { whitespace } from './evidence-location.ts';

// 同份附件里既有旧条款又有替代条款时，只在用户明确要求按有效版本办理时缩小范围。
// 只认段首独立版本标识和紧随其后的条款名，保留单段混排、同名歧义和跨文件对照。
const edition = /^(?:【|\[)?(已?(?:作废|废止|失效)|现行|生效|有效)(?:版本?)?(?:】|\])?[。；;：:\s]+([^：:\n。]{1,80})[：:]/u;
export function supersededSources(materials, question) {
  if (!/(?:仅|只)(?:按|看|用|采纳|依据|采用)(?:当前|已)?(?:生效|现行|有效)/u.test(question)
      || /对比|对照|比较|差异|不同|沿革|变更前|(?:不|别|勿|不要|不能|不可)(?:只|仅)/u.test(question)) return [];
  const entries = [], current = new Map();
  for (const source of materials) {
    if (!source.materialId) continue;
    const text = source.text.trim();
    const label = edition.exec(text);
    if (!label || /(?:废止|作废|失效|生效|现行|有效)(?:版|[。；;：:])/u.test(text.slice(label[0].length))) continue;
    const key = JSON.stringify([source.materialId, label[2].trim()]);
    if (/废止|作废|失效/u.test(label[1])) entries.push({ key, source });
    else current.set(key, (current.get(key) ?? 0) + 1);
  }
  return entries.filter(row => current.get(row.key) === 1).map(row => row.source);
}

// 识别材料自己列出的一级成果。数字单独占行是幻灯片文本框导出时的常见形式。
// 只提供有连续编号和数量声明双重依据的目录。原件、引用和其他页面仍全部交给模型核对。
export function deliveryOutline(materials) {
  if (materials.some(m => m.materialTruncated) || new Set(materials.map(m => m.materialId)).size !== 1) return;
  const found = [];
  for (const source of materials) {
    const raw = source.text.split(/\r?\n/u);
    const rows = raw.flatMap((line, index) => line.trim() ? [index] : []);
    const lines = rows.map(index => raw[index].trim());
    for (let i = 0; i < lines.length; i++) {
      const header = /^(?:(?:交付范围|交付清单|共计|共|合计)[：:\s]*)?(\d{1,2}|[二两三四五六七八九十])\s*[个套条项类种]?\s*(?:交付(?:成果|物|项)|产品线|独立需求|业务模块|服务包)/u.exec(lines[i]);
      if (!header) continue;
      const count = Number(header[1]) || '零一二三四五六七八九十'.indexOf(header[1].replace('两', '二'));
      const titles = [], positions = [];
      for (let j = i + 1; j < lines.length; j++) {
        const entry = /^(\d{1,2})(?:[、)）]\s*|[.．](?!\d)\s*|\s+|$)(.*)$/u.exec(lines[j]);
        if (!entry) continue;
        if (Number(entry[1]) !== titles.length + 1) { titles.length = 0; break; }
        const number = rows[j];
        const name = entry[2] || lines[++j];
        if (!name || name.length > 60 || /^\d+$/u.test(name)) break;
        titles.push(name);
        positions.push({ number, title: rows[j] });
      }
      if (count >= 2 && titles.length === count && new Set(titles).size === count) {
        found.push({ sourceId: source.id, titles, positions });
      }
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

// 目录定义的主项优先，再按原件位置排列。仅删除同处、同字段且完整包含的重复摘录。
export function orderOutlineEvidence(items, outline, sources) {
  const pages = new Map([...sources].map(([id, source], index) => [id, { index, text: whitespace(source.text) }]));
  for (const item of items) {
    if (!outline.titles.includes(item.title)) continue;
    const entries = item.evidence.map(ref => {
      const page = pages.get(ref.sourceId);
      const quote = whitespace(ref.quote);
      const start = page.text.indexOf(quote);
      const primary = ref.sourceId === outline.sourceId && quote.includes(item.title);
      return { ref, quote, primary, page, start, unique: start >= 0 && start === page.text.lastIndexOf(quote) };
    });
    item.evidence = entries.filter(entry => !entry.unique || !entries.some(other =>
      other.unique && other.page === entry.page && other.ref.locator === entry.ref.locator
      && other.quote.length > entry.quote.length && other.quote.includes(entry.quote)
      && entry.ref.fields.every(field => other.ref.fields.includes(field))))
      .sort((a, b) => Number(b.primary) - Number(a.primary) || a.page.index - b.page.index
        || a.start - b.start || b.quote.length - a.quote.length)
      .map(entry => entry.ref);
  }
}
