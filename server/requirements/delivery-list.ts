import { linesOf } from './evidence-location.ts';

type Source = { id: string; materialId?: string; sourceType?: string; sourceName: string; locator?: string; text: string };
type Reference = { sourceId: string; quote: string; fields: string[] };
type Item = { id: string; title: string; description?: string; acceptanceCriteria: string; evidence: Reference[] };

// 兼容已有回复中的编号、Markdown 标题和行内清单。下一节的判断不属于清单。
export const deliveryBlock = /(?:^|\n|(?<=。))[ \t]*(?:#{1,4}\s*)?(?:\*\*)?(?:[（(]?[一二三四五六七八九十\d]+[、.．)）]\s*)?(?:\*\*)?交付(?:物)?清单[\s\S]*?(?=\n[ \t]*(?:#{1,4} |\*\*|[一二三四五六七八九十]+、|(?![-*•|])[^。\n]{1,50}[：:]\s*\n)|$)/u;

const orderEvidence = (ref: Reference) => ref.fields.some(f => ['scope', 'description', 'acceptanceCriteria'].includes(f));

export function locateDeliveries(reply: string, items: Item[], sources: Map<string, Source>) {
  const references = items.flatMap(item => item.evidence).filter(orderEvidence);
  return reply.replace(deliveryBlock, block => block.replace(/第\s*\d+\s*行(\s*[“「"]([^”」"\n]{3,})[”」"])/gu,
    (original, quoted, phrase) => {
      const hits = new Map<string, number>();
      for (const ref of references) {
        if (!ref.quote.includes(phrase)) continue;
        const source = sources.get(ref.sourceId);
        const range = source && linesOf(source);
        if (!range) return original;
        range.lines.forEach((line, i) => {
          if (line.includes(phrase)) hits.set(ref.sourceId + '/' + i, range.first + i);
        });
      }
      return hits.size === 1 ? '第 ' + [...hits.values()][0] + ' 行' + quoted : original;
    }));
}

const listRequest = /交付(?:物|成果)?清单|交付物|交付明细/u;
const omitList = /(?:取消|不要|不再|不必|无需|不用|省略|不列|别列)[^，。；\n]{0,8}交付(?:物|成果)?清单/u;
const attached = /^(?:须|必须|应)?(?:随.{1,18}?(?:提交|提供|交付|附上)|并附|随附|附带)/u;
const numbered = /^[（(]?[一二三四五六七八九十\d]+(?:[、)）]|[.．](?!\d))\s*/u;
const pad = (n: number) => String(n).padStart(3, '0');

function clauses(item: Item, sources: Map<string, Source>) {
  let main = '';
  const documents = new Map<string, string>();
  for (const ref of item.evidence || []) {
    const source = sources.get(ref.sourceId);
    if (!orderEvidence(ref) || !source || source.sourceType || !source.text.includes(ref.quote)) continue;
    const range = linesOf(source);
    for (const part of ref.quote.split('\n')) {
      if (!part.trim()) continue;
      const hit = range?.lines.findIndex(line => line.includes(part)) ?? -1;
      const unique = range && hit >= 0 && !range.lines.slice(hit + 1).some(line => line.includes(part));
      const line = unique ? range.lines[hit] : part;
      const position = unique ? '第 ' + (range.first + hit) + ' 行' : source.locator;
      const purchase = /(?:分别采购|独立验收|单独采购)/u.test(source.text) && numbered.test(line.trim());
      for (const raw of line.split(/(?<=[。；])/u)) {
        const text = raw.trim().replace(numbered, '');
        if (!text || /(?:不再|无需|不用|不得|取消|不必|禁止).{0,6}(?:提交|采购|交付|提供|附)|不(?:交付|提供|提交)|[？?]/u.test(text)) continue;
        const extra = attached.test(text);
        const quoted = ref.quote.includes(text) || (part.trim().length >= 3 && raw.includes(part.trim()));
        if (!quoted && !(extra && item.acceptanceCriteria.includes(text.replace(/[。；]$/u, '')))) continue;
        const location = '（' + [source.sourceName, position].filter(Boolean).join(' ') + '）';
        if (extra) {
          documents.set(text, text + location);
        } else if (!main && (purchase || /(?:交付|提交|移交|采购).+|提供.{1,32}(?:软件|设备|工具|报告|清单|文档|数据集)/u.test(text))) {
          if (/交付(?:物)?清单|(?:分别采购|独立验收)[。；]?$|交付期限|交付节奏/u.test(text)) continue;
          main = item.title + '，验收按原文“' + text + '”' + location;
        }
      }
    }
  }
  return [main, ...documents.values()].filter(Boolean);
}

// 只核对产品换版时，交付项仍由采购依据决定。重新查验原引文，不复制旧回复中的判断或行号。
export function verifiedDeliveries(items: Item[], sources: Map<string, Source>, requests: string[], previous?: Item[]) {
  const question = requests.at(-1) || '';
  const request = (previous ? [...requests].reverse() : [question]).find(text => listRequest.test(text));
  if (!request || omitList.test(request)) return '';
  const rows: string[] = [];
  for (const [i, item] of items.entries()) {
    const old = previous?.find(p => p.id === item.id);
    let entries = clauses(item, sources);
    if (old?.acceptanceCriteria && old.acceptanceCriteria === item.acceptanceCriteria
      && !/取消|移除|替换|变更交付/u.test(question)) {
      const original = clauses(old, sources);
      if (original.length > entries.length) entries = original;
    }
    // 清单按实际交付顺序编号。描述不沿用模型草稿中的临时序号，采购原文中的编号保留。
    if (entries.length && item.description) {
      item.description = item.description.replace(/(列入交付(?:物)?清单)\s*(D-\d{3,})\b/gu, (match, label, number) =>
        [...sources.values()].some(s => s.text.includes(number)) ? match : label);
    }
    for (const entry of entries) rows.push('- D-' + pad(rows.length + 1) + '（关联 R-' + pad(i + 1) + '）' + entry);
  }
  return rows.length ? '**交付清单**\n' + rows.join('\n') : '';
}

export function withDeliveries(body: string, list: string) {
  if (!list) return body;
  // 正文长度受对话上限约束。优先保留完整清单，再用剩余篇幅展示逐项判断。
  const room = Math.max(0, 5000 - list.length - 2);
  const intro = body.length > room ? body.slice(0, Math.max(0, room - 1)).trimEnd() + '…' : body;
  return [intro, list].filter(Boolean).join('\n\n').slice(0, 5000);
}
