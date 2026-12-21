type Turn = { id: string; role: string; content?: string; materialIds?: string[] };
type Source = { id: string; materialId?: string; sourceName: string; text: string };
type Citation = { sourceId: string; fields: string[]; sourceName: string; locator?: string; quote: string };
type Assessment = { id: string; acceptanceCriteria: string; title: string; capability: string; evidence: Citation[] };

const exclusive = /(?:仅|只)(?:能|允许)?(?:使用|按|采用|依据|参考|根据|以|用)[^。，；\n]{0,18}(?:新|本次|本轮|刚上传)[^。，；\n]{0,8}(?:手册|版本|资料|报告|附件|证据|文件)/u;
const withdraw = /(?:已失效|不再(?:使用|采用|引用|有效|适用)|停止使用|撤回|作废)/u;
const hypothetical = /(?:并未|尚未|没有|不要|不能只|是否|如果|假如|取消作废|[未不]作废|[吗？?])/u;
const versionTags = (text: string): string[] => text.toLowerCase().match(/v\d+(?:\.\d+)*/gu) || [];

// 作废只改变当前的能力取证范围。保留采购条款、旧评估和原附件供追溯。
export function capabilitySources(messages: Turn[], sources: Source[]) {
  const files = new Map<string, Source>();
  for (const s of sources) if (s.materialId && !files.has(s.materialId)) files.set(s.materialId, s);
  const seen = new Set<string>();
  const retired = new Set<string>();
  let only: Set<string> | undefined;
  for (const turn of messages) {
    if (turn.role !== 'user') continue;
    const uploads = turn.materialIds || [];
    only?.add(turn.id);
    for (const clause of (turn.content || '').split(/[，。；！\n]/u)) {
      if (hypothetical.test(clause)) continue;
      if (uploads.length && exclusive.test(clause)) only = new Set();
      if (!withdraw.test(clause)) continue;
      const previous = [...seen].filter(id => files.has(id));
      const named = previous.filter(id => clause.includes(files.get(id)!.sourceName));
      const versions = versionTags(clause);
      // 同一版本号可能对应多个产品，优先使用明确的文件名称。
      const obsolete = named.length ? named : previous.filter(id => {
        const file = files.get(id)!;
        const tags = versionTags(file.sourceName + ' ' + file.text.split('\n', 1)[0]);
        return versions.some(v => tags.includes(v));
      });
      for (const id of obsolete) retired.add(id);
    }
    for (const id of uploads) {
      seen.add(id);
      only?.add(id);
    }
  }
  return sources.filter(s => !retired.has(s.materialId || '') && (!only || only.has(s.materialId || s.id)));
}

const unknown = '？ 待核实。当前有效资料尚不能证实所需能力，请补充适用版本的功能说明或测试记录。';
// 只解析明确标为条件统计的比例，忽略日期、产品型号、服务时段等其他数字。
function supportCount(text: string) {
  for (const match of text.matchAll(/(\d+)\s*[/／]\s*(\d+)(?![\d/／])/gu)) {
    const before = text.slice(0, match.index).trimEnd();
    const after = text.slice(match.index + match[0].length).trimStart();
    const labeled = /(?:支持数|已证实|满足条件数|条件支持|条件满足|已满足)\s*[：:为]?$|满足\s*[（(]$/u.test(before);
    if (!labeled && !/^(?:项)?(?:匹配)?条件/u.test(after)) continue;
    const total = Number(match[2]);
    const missing = /^(?:项)?(?:匹配)?(?:条件)?\s*(未证实|无证据|未满足)/u.test(after);
    return { total, proven: missing ? total - Number(match[1]) : Number(match[1]) };
  }
}

function verifiedLevel(before: string, proof: Citation[], comparing: boolean) {
  const count = supportCount(before);
  const level = judgment(before);
  // 引用了新版其他功能的说明，只能表明本次查阅的范围。缺证不能充当反证。
  const missing = /未(?:包含|涉及|说明|列出|提及|覆盖)|(?:缺少|没有|无)[^，。；\n]{0,12}(?:证据|依据|表述|说明)|缺证/u.test(before);
  if (comparing && missing && count?.total && proof.length) {
    const contrary = proof.some(e => /不支持|不具备|不提供|禁止|不得|不能|无法|仅限|仅支持|只支持|上限|最多|不允许/u.test(e.quote));
    if (level === '明确不支持' && !count.proven && !contrary) {
      return '？ 待核实（已证实 0/' + count.total + ' 项）。当前资料未说明这些条件，请补充对应功能说明或测试记录。';
    }
    if (level === '待核实' && !contrary && count.proven > 0 && count.proven < count.total
      && !/冲突|矛盾|间接|适用范围不明/u.test(before)) {
      return before.replace(/^(?:[？?]\s*(?:待核实)?|待核实)/u, '△ 部分满足');
    }
  }
  if (!/^(?:[✓✔✗✘△×]|(?:完全|部分)?满足|明确不支持|已支持|不支持)/u.test(before)) return before;
  if (!proof.length) return unknown;
  if (/^(?:[✗✘×]|明确不支持|不支持)/u.test(before)) return before;
  if (!count) return before;
  const { total, proven } = count;
  if (!total || proven <= 0 || proven > total) return unknown;
  const partial = /^(△|部分满足)/u.test(before);
  if (partial && proven === total) return '？ 待核实。支持条件数与列出的缺口不一致，请核对验收条件和产品原文。';
  if (proven < total && !partial) {
    return '△ 部分满足（已证实 ' + proven + '/' + total + ' 项）。其余条件仍需补充证据。';
  }
  return before;
}


type Prior = Pick<Assessment, 'id' | 'capability' | 'acceptanceCriteria'>;

function stableCount(item: Assessment, previous?: Prior) {
  if (!previous?.acceptanceCriteria || !item.acceptanceCriteria
    || previous.acceptanceCriteria.replace(/\s/gu, '') !== item.acceptanceCriteria.replace(/\s/gu, '')) return;
  const prior = supportCount(previous.capability);
  const current = supportCount(item.capability);
  if (!prior?.total || prior.proven > prior.total || !current || prior.total === current.total) return;
  // 只带入旧清单的条件总数。新手册少核对一项，不能据此把部分证实改成全部满足。
  const { total } = prior;
  const { proven } = current;
  if (proven < 0 || proven >= total || proven > current.total) return unknown;
  const ratio = '（已证实 ' + proven + '/' + total + ' 项）。';
  const level = judgment(item.capability);
  if (level === '明确不支持') return '✗ 明确不支持' + ratio + '当前材料对必需条件有明确反证。';
  if (!proven || level === '待核实') return '？ 待核实' + ratio + '请逐项补充原验收条件对应的有效依据。';
  return '△ 部分满足' + ratio + '仍有 ' + (total - proven) + ' 项原验收条件需要核实。';
}

function judgment(value: string) {
  if (/^(?:[✓✔]|完全满足|满足)/u.test(value)) return '满足';
  if (/^(?:△|部分满足)/u.test(value)) return '部分满足';
  if (/^(?:[✗✘×]|明确不支持|不支持)/u.test(value)) return '明确不支持';
  if (/^(?:[？?]|待核实)/u.test(value)) return '待核实';
}

export function verifyCapabilities(items: Assessment[], allowed: Set<string>, previous?: Map<string, Prior>) {
  let changed = false;
  for (const item of items) {
    let expired = false;
    for (const e of item.evidence) {
      if (e.fields.includes('capability') && !allowed.has(e.sourceId)) {
        e.fields = e.fields.filter(f => f !== 'capability');
        expired = true;
      }
    }
    item.evidence = item.evidence.filter(e => e.fields.length);
    const before = item.capability;
    item.capability = expired ? unknown : verifiedLevel(before, item.evidence.filter(e => e.fields.includes('capability')), !!previous);
    if (!expired && previous && item.capability !== unknown) {
      item.capability = stableCount(item, previous.get(item.id)) ?? item.capability;
    }
    if (item.capability !== before) changed = true;
  }
  return changed;
}

const section = /第\s*[〇零一二三四五六七八九十百千万\d.]+\s*[章节]/gu;

// 一个摘录可能跨好几节。只采信原文标题，短引文在多处出现时不猜节号。
function headings(ref: Citation, sources: Map<string, Source>) {
  const text = sources.get(ref.sourceId)?.text || '';
  const position = text.indexOf(ref.quote);
  if (position < 0 || position !== text.lastIndexOf(ref.quote)) return [];
  const start = text.lastIndexOf('\n', position) + 1;
  return text.slice(start, position + ref.quote.length).split('\n').flatMap(line => {
    const lineText = line.trimStart().replace(/^#+\s*/u, '');
    const title = lineText.match(section)?.[0];
    return title && lineText.startsWith(title) ? [title] : [];
  });
}

export function verifiedLocations(items: Assessment[], sources: Map<string, Source>, prose: string) {
  const references = new Map<string, string[]>();
  let rebuild = Boolean(prose.match(section));
  if (!rebuild && !items.some(item => item.capability.match(section))) return references;
  for (const item of items) {
    const names = new Set<string>();
    const labels = new Set<string>();
    for (const ref of item.evidence.filter(e => e.fields.includes('capability'))) {
      const titles = headings(ref, sources);
      for (const title of titles) labels.add(title);
      names.add([ref.sourceName, titles.join('、') || ref.locator].filter(Boolean).join(' '));
    }
    if (!names.size) continue;
    references.set(item.id, [...names]);
    const compact = (s: string) => s.replace(/\s+/gu, '');
    item.capability = item.capability.replace(section, claim => {
      const actual = [...labels].find(label => compact(label) === compact(claim));
      if (actual) return actual;
      rebuild = true;
      return labels.size === 1 && names.size === 1 ? [...labels][0] : '原文';
    });
  }
  return rebuild ? references : undefined;
}

type Attachment = { item: { title: string }; parent: { title: string } };
// 交付物后的普通段落也可能是旧判断，不能随清单复制回来。
const deliveryBlock = /(?:^|\n|(?<=。)|\*\*)(?:#{1,4} )?(?:\*\*)?交付清单[\s\S]*?(?=\n(?:#{1,4} |\*\*|\s*(?![-*•|])[^。\n]{1,50}[：:]\s*\n)|$)/u;

export function locateDeliveries(reply: string, items: Assessment[], sources: Map<string, Source>) {
  const references = items.flatMap(item => item.evidence).filter(ref =>
    ref.fields.some(f => ['scope', 'description', 'acceptanceCriteria'].includes(f)));
  // 文本附件按物理行计数，标题也占一行。只校正有唯一原文位置的清单短引文。
  return reply.replace(deliveryBlock, block => block.replace(/第\s*\d+\s*行(\s*[“「"]([^”」"\n]{3,})[”」"])/gu,
    (original, quoted, phrase) => {
      const hits = new Map<string, number>();
      for (const ref of references) {
        if (!ref.quote.includes(phrase)) continue;
        const range = ref.locator?.match(/^第 (\d+)(?:–(\d+))? 行$/u);
        const source = sources.get(ref.sourceId);
        if (!range || !source?.materialId) return original;
        const lines = source.text.split('\n');
        const first = Number(range[1]);
        if (lines.length !== Number(range[2] || range[1]) - first + 1) return original;
        lines.forEach((line, i) => {
          if (line.includes(phrase)) hits.set(ref.sourceId + '/' + i, first + i);
        });
      }
      return hits.size === 1 ? '第 ' + [...hits.values()][0] + ' 行' + quoted : original;
    }));
}

function deliveryList(reply: string, attachments: Attachment[]) {
  const block = reply.match(deliveryBlock);
  let delivery = block?.[0].trim() || '';
  for (const { item, parent } of attachments) {
    const name = item.title.split(/[（(]/u)[0].trim();
    if (!delivery.includes(name)) {
      delivery = (delivery || '交付清单') + '\n- ' + name + '（随' + parent.title + '交付）';
      continue;
    }
    delivery = delivery.split('\n').map(line => line.includes(name)
      ? line.replace(/(关联|对应)\s*R-\d+/gu, (_, link) => link + parent.title) : line).join('\n');
  }
  return delivery;
}

// 模型原答复可能在正文和合计中重复失效的判断，统一按校验后的条目展示，保留独立交付清单。
type ReviewOptions = {
  previous?: Map<string, Prior>; locations?: Map<string, string[]>; attachments: Attachment[]; matching: boolean;
};
export function checkedReply(items: Assessment[], reply: string, { previous, locations, attachments, matching }: ReviewOptions) {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    const names = new Set(locations?.get(item.id) ?? item.evidence.filter(e => e.fields.includes('capability')).map(e => e.sourceName));
    const old = previous?.get(item.id);
    const from = old && judgment(old.capability);
    const to = judgment(item.capability);
    const title = !previous ? '' : !old ? '首次评估' : !from || !to ? '待逐项核对' : from === to ? '判断未变' : '判断变化';
    const lines = groups.get(title) || [];
    const change = from && to && from !== to ? from + ' → ' : '';
    const finding = matching ? (item.capability || '待核实') : item.acceptanceCriteria;
    lines.push('- ' + item.title + '：' + change + finding + (names.size ? '（依据：' + [...names].join('、') + '）' : ''));
    groups.set(title, lines);
  }
  const delivery = deliveryList(reply, attachments);
  const count = attachments.length ? '共 ' + items.length + ' 条独立需求。\n\n' : '';
  const summary = count + ['', '判断变化', '判断未变', '首次评估', '待逐项核对'].flatMap(title => {
    const lines = groups.get(title);
    if (!lines) return [];
    return (title ? '**' + title + '（' + lines.length + ' 项）**\n' : '') + lines.join('\n');
  }).join('\n\n');
  return { summary, reply: delivery ? summary + '\n\n' + delivery : summary };
}
