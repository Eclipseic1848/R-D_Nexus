import { deliveryBlock, withDeliveries } from './delivery-list.ts';

type Turn = { id: string; role: string; content?: string; materialIds?: string[] };
type Source = { id: string; materialId?: string; sourceName: string; text: string };
type Citation = { sourceId: string; fields: string[]; sourceName: string; locator?: string; quote: string };
type Assessment = { id: string; acceptanceCriteria: string; title: string; scope?: string; feasibility?: string; missingInformation?: string; capability: string; evidence: Citation[] };

const exclusive = /(?:仅|只)(?:能|允许)?(?:使用|按|采用|依据|参考|根据|以|用)[^。，；\n]{0,18}(?:新|本次|本轮|刚上传)[^。，；\n]{0,8}(?:手册|版本|资料|报告|附件|证据|文件)/u;
const withdraw = /(?:失效|不再(?:使用|采用|引用|有效|适用|(?:作为|用作)(?:能力)?(?:判断|匹配|评估|核对|证明)?(?:的)?(?:依据|证据))|停止使用|撤回|作废|废止|(?:已)?被[^。；，]{1,32}(?:替代|取代|替换))/u;
const hypothetical = /(?:并未|尚未|没有|不要|未失效|未被|未废止|别废止|不能废止|不能作废|不能只|是否|如果|假如|取消作废|[未不]作废|[吗？?])/u;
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
      const replaced = /(?:替代|取代|替换)(?:掉|了)?([^。；，]+)/u.exec(clause);
      if (!withdraw.test(clause) && !replaced) continue;
      const previous = [...seen].filter(id => files.has(id));
      const subject = (clause.includes('被') ? clause.split(/(?:已)?被/u, 1)[0] : replaced?.[1] || clause).toLowerCase();
      const named = previous.filter(id => {
        const name = files.get(id)!.sourceName.toLowerCase().replace(/\.[a-z][a-z0-9]*$/u, '');
        return name && subject.includes(name);
      });
      const versions = versionTags(subject);
      // 同一版本号可能对应多个产品，优先使用明确的文件名称。
      const obsolete = named.length ? named : previous.filter(id => {
        const file = files.get(id)!;
        const tags = versionTags(file.sourceName + ' ' + file.text.split('\n', 1)[0]);
        return versions.some(v => tags.includes(v));
      });
      // “旧版作废”只在同一产品有明确的新旧文件对应时处理，不连带撤销其他产品。
      if (!obsolete.length && /(?:旧版|旧手册|原版本|上一版)/u.test(subject)) {
        const family = (name: string) => name.toLowerCase().replace(/v\d+(?:\.\d+)*|\s+|\.[a-z]+$/gu, '');
        const incoming = uploads.map(id => family(files.get(id)?.sourceName || '')).filter(Boolean);
        obsolete.push(...previous.filter(id => incoming.includes(family(files.get(id)!.sourceName))));
      }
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


type Prior = Pick<Assessment, 'id' | 'capability' | 'acceptanceCriteria' | 'title'>;

function unchangedCount(item: Assessment, previous?: Prior) {
  if (!previous?.acceptanceCriteria || !item.acceptanceCriteria
    || previous.acceptanceCriteria.replace(/\s/gu, '') !== item.acceptanceCriteria.replace(/\s/gu, '')) return;
  return supportCount(previous.capability);
}

const compact = (s: string) => s.replace(/\s+/gu, '');
const subjectOf = (title: string) => compact(title).split(/[（(]/u)[0];

// 独立验收的说明和采购对象标注不增加功能条件。版本、范围等实际限定仍保留。
function requiredTerms(criteria: string) {
  const acceptanceNote = /^(?:[一二两三四五六七八九十\d]+项条件|按(?:采购书|采购文件|采购需求)第[一二两三四五六七八九十\d]+项)?(?:独立|分别)验收$/u;
  return criteria.split(/[；;。\n]/u).map(s => s.trim()).filter(s => s && !acceptanceNote.test(compact(s))).map(s =>
    s.replace(/^\d+[.、)）]\s*/u, '')
      .replace(/^(?:该)?(?:工具|软件|系统|平台|模块)?(?:须|应|必须)?(?:支持|具备|提供)\s*/u, '')
      .replace(/[（(](?:该项|本项)?(?:为|是)?采购(?:对象|标的)(?:本身)?[）)]$/u, '').trim());
}

function fullStatement(ref: Citation, allowed: Map<string, Source>) {
  const source = allowed.get(ref.sourceId);
  if (!source?.materialId) return;
  // 检查整行，避免截掉计划、否定或适用条件后，把局部引文当成无条件支持。
  const lines = source.text.split('\n').filter(line => line.includes(ref.quote));
  if (lines.length !== 1) return;
  const statement = compact(lines[0]).replace(/^第[〇零一二三四五六七八九十百千万\d.]+[章节]/u, '').replace(/。$/u, '');
  if (!compact(ref.quote).includes(statement)) return;
  return statement;
}

// 反方向的操作只能证明该方向可用。要求对象、格式和原文完整对应，不覆盖“仅支持”等明确限制。
function oppositeDirection(item: Assessment, proof: Citation[], allowed: Map<string, Source>) {
  if (proof.length !== 1 || supportCount(item.capability)?.total !== 1
    || !['满足', '明确不支持'].includes(judgment(item.capability) || '')) return;
  const match = item.acceptanceCriteria.match(/^(?:须|应|必须)?(?:能|支持)?(导入|导出)\s*([^，。；、（）()\n]+?)(?:[（(]\1方向[）)])?。?$/u);
  if (!match) return;
  const [, direction, format] = match;
  const statement = fullStatement(proof[0], allowed);
  const subject = subjectOf(item.title);
  if (!subject || !statement?.startsWith(subject)) return;
  const action = statement.slice(subject.length);
  const opposite = direction === '导入' ? '导出' : '导入';
  if (!/^(?:支持|可|能够|具备)/u.test(action) || /仅|只|限|未|不|否|禁止|无法|计划|拟/u.test(action)
    || action.includes(direction) || !action.endsWith(opposite + compact(format))) return;
  return '？ 待核实（已证实 0/1 项）。原文说明可' + opposite + ' ' + format + '，请补充' + direction + ' ' + format + '的功能说明或测试记录。';
}

// 只重算明确分列、且有当前原文逐项对应的条件。工具名里的功能不是支持声明。
function checkedSupport(item: Assessment, previous: Prior | undefined, proof: Citation[], allowed: Map<string, Source>) {
  if (!item.acceptanceCriteria || !software.test(item.title) || !proof.length
    || /冲突|矛盾|间接|适用范围不明/u.test(item.capability)) return;
  const direction = oppositeDirection(item, proof, allowed);
  if (direction) return direction;
  const negative = judgment(item.capability) === '明确不支持';
  if (previous ? item.title !== previous.title : !negative) return;
  const count = previous ? unchangedCount(item, previous) : supportCount(item.capability);
  if (!count || count.total < 2 || count.proven > count.total) return;
  const terms = requiredTerms(item.acceptanceCriteria);
  const required = new Set(terms.map(compact));
  if (terms.length !== count.total || required.size !== count.total || required.has('')) return;
  // 若括号只是在标题中重复已列出的验收项，可以用原文中的工具名匹配主语。
  const title = compact(item.title);
  const inclusion = title.match(/^(.+(?:工具|软件|系统|平台|模块))[（(]含([^（）()]+)[）)]$/u);
  const subject = inclusion && required.has(inclusion[2]) ? inclusion[1] : title;
  const proven = new Set<string>();
  for (const ref of proof) {
    const statement = fullStatement(ref, allowed);
    if (!statement) return;
    // 只有明确反证，且唯一支持的功能不在验收条件中，不能把反证计为已证实。
    if (proof.length === 1 && negative) {
      const restriction = statement.match(/^[^，。；,]*(?:工具|软件|系统|平台|模块)仅支持([^，。；,、]+)[，,](?:明确)?不支持(.+)$/u);
      if (restriction && required.has(restriction[2]) && ![...required].some(t => restriction[1].includes(t) || t.includes(restriction[1]))) {
        return item.capability.replace(/(已证实\s*)\d+(?=\s*[/／])/u, (_, label) => label + '0');
      }
    }
    if (!previous || !statement.startsWith(subject)) return;
    const claim = statement.slice(subject.length).match(/^(?:已)?(?:支持|具备|提供)(.+)$/u)?.[1];
    if (!claim || !required.has(claim)) return;
    proven.add(claim);
  }
  if (proven.size === required.size) return;
  const supported = terms.filter(t => proven.has(compact(t)));
  const missing = terms.filter(t => !proven.has(compact(t))).map(t => t.replace(/^(?:须|应|必须)为/u, ''));
  return '△ 部分满足（已证实 ' + proven.size + '/' + required.size + ' 项）。已证实支持' + (/^[A-Za-z]/u.test(supported[0]) ? ' ' : '') + supported.join('、')
    + '。' + missing.join('、') + '仍需补充依据。';
}

function stableCount(item: Assessment, previous?: Prior) {
  const prior = unchangedCount(item, previous);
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

// 交付数据和采购数据处理工具是不同的验收对象。
const software = /工具|软件|系统|平台|模块|功能|接口|算法/u;
function isDataDelivery(item: Assessment) {
  if (software.test(item.title) || !/数据|语料|样本/u.test(item.title)) return false;
  return /交付|供应|供货|移交|提交/u.test([item.title, item.scope, item.acceptanceCriteria].join('\n'));
}

// 同一本手册可能同时描述软件和供货服务。按引文本身判断，保留直接承诺、限制和质检事实。
function toolDescription(quote: string) {
  const operation = /导入|导出|支持(?:批量|自动|在线|离线)|(?:自动|支持|可)(?:录入|生成|统计|计算|查询|编辑)/u;
  if (!operation.test(quote) && !(software.test(quote) && /支持|具备|用于|功能|查询|统计|编辑/u.test(quote))) return false;
  const supply = /交付|供应(?!商)|供货|承接|移交|随附|产能|拒供/u;
  const obligation = /(?:提供|提交|生产|出具|不含|不承担)[^，。；\n]{0,24}(?:数据集|语料|样本|标注服务|质检报告|数据(?!导出|导入|处理|查询))/u;
  const quality = /(?:质检记录|抽检结果|质检报告|合格率)[^。；\n]{0,10}(?:显示|载明|达到|不低于|\d+\s*%)/u;
  return !supply.test(quote) && !obligation.test(quote) && !quality.test(quote);
}

export function verifyCapabilities(items: Assessment[], allowed: Map<string, Source>, previous?: Map<string, Prior>) {
  // 同一工具说明被同时引用时，无证据的另一项不能借用它作判断依据。
  const statements = new Set(items.filter(i => judgment(i.capability) === '满足' && software.test(i.title))
    .flatMap(i => i.evidence.filter(e => e.fields.includes('capability') && allowed.has(e.sourceId)
      && subjectOf(i.title) && compact(e.quote).includes(subjectOf(i.title))).map(e => e.sourceId + '\n' + e.quote)));
  let changed = false;
  for (const item of items) {
    let expired = false;
    const delivery = isDataDelivery(item);
    let removedTool = false;
    const subject = subjectOf(item.title);
    const missing = software.test(subject) && judgment(item.capability) === '待核实' && supportCount(item.capability)?.proven === 0;
    for (const e of item.evidence) {
      if (!e.fields.includes('capability')) continue;
      if (!allowed.has(e.sourceId)) expired = true;
      else if (delivery && toolDescription(e.quote)) removedTool = true;
      else if (missing && statements.has(e.sourceId + '\n' + e.quote) && !compact(e.quote).includes(subject)
        && toolDescription(e.quote) && !/不支持|不提供|仅支持|只支持|限制|不含/u.test(e.quote)) changed = true;
      else continue;
      e.fields = e.fields.filter(f => f !== 'capability');
    }
    item.evidence = item.evidence.filter(e => e.fields.length);
    const before = item.capability;
    const proof = item.evidence.filter(e => e.fields.includes('capability'));
    const prior = previous?.get(item.id);
    const checked = checkedSupport(item, prior, proof, allowed);
    if (checked) {
      item.capability = checked;
      if (judgment(before) === '满足' && judgment(checked) !== '满足') {
        // 清除同一结论在可行性与待确认事项中的重复承诺，保留独立的交付条件。
        if (item.feasibility) item.feasibility = item.feasibility.replace(
          /^[^。；，\n]*能力已被手册证实(?:，可以此产品对接)?/u, '产品能力仍需逐项核实');
        if (item.missingInformation) item.missingInformation = item.missingInformation.replace(/^手册已证实能力[，,]/u, '');
      }
    } else if (removedTool && !proof.length) {
      const total = supportCount(before)?.total;
      item.capability = '？ 待核实' + (total ? '（已证实 0/' + total + ' 项）' : '') + '。请补充数据交付承诺、数据样例或质检记录。';
    } else {
      item.capability = expired ? unknown : verifiedLevel(before, proof, !!previous);
    }
    if (!expired && previous && item.capability !== unknown) {
      item.capability = stableCount(item, prior) ?? item.capability;
    }
    if (expired || removedTool || item.capability !== before) changed = true;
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
  previous?: Map<string, Prior>; locations?: Map<string, string[]>; attachments: Attachment[]; matching: boolean; delivery?: string;
};
export function checkedReply(items: Assessment[], reply: string, { previous, locations, attachments, matching, delivery }: ReviewOptions) {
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
  const count = attachments.length ? '共 ' + items.length + ' 条独立需求。\n\n' : '';
  const summary = count + ['', '判断变化', '判断未变', '首次评估', '待逐项核对'].flatMap(title => {
    const lines = groups.get(title);
    if (!lines) return [];
    return (title ? '**' + title + '（' + lines.length + ' 项）**\n' : '') + lines.join('\n');
  }).join('\n\n');
  return { summary, reply: withDeliveries(summary, delivery || deliveryList(reply, attachments)) };
}
