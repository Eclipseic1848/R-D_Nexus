type Turn = { id: string; role: string; content?: string; materialIds?: string[] };
type Source = { id: string; materialId?: string; sourceName: string; text: string };
type Citation = { sourceId: string; fields: string[]; sourceName: string };
type Assessment = { title: string; capability: string; evidence: Citation[] };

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

function verifiedLevel(before: string, hasProof: boolean) {
  if (!/^(?:[✓✔✗✘△×]|(?:完全|部分)?满足|明确不支持|已支持|不支持)/u.test(before)) return before;
  if (!hasProof) return unknown;
  if (/^(?:[✗✘×]|明确不支持|不支持)/u.test(before)) return before;
  const count = supportCount(before);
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

export function verifyCapabilities(items: Assessment[], allowed: Set<string>) {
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
    item.capability = expired ? unknown : verifiedLevel(before, item.evidence.some(e => e.fields.includes('capability')));
    if (item.capability !== before) changed = true;
  }
  return changed;
}

// 模型原答复可能在正文和合计中重复失效的判断，统一按校验后的条目展示，保留独立交付清单。
export function checkedReply(items: Assessment[], reply: string) {
  const lines = items.map(item => {
    const names = new Set(item.evidence.filter(e => e.fields.includes('capability')).map(e => e.sourceName));
    return '- ' + item.title + '：' + (item.capability || '待核实') + (names.size ? '（依据：' + [...names].join('、') + '）' : '');
  });
  const delivery = reply.match(/(?:^|\n|\*\*)(?:#{1,4} )?(?:\*\*)?交付清单[\s\S]*?(?=\n(?:#{1,4} |\*\*)|$)/u)?.[0].trim();
  const summary = lines.join('\n');
  return { summary, reply: delivery ? summary + '\n\n' + delivery : summary };
}
