import { quoteLocation, whitespace } from './evidence-location.ts';
import { assessmentLabels } from '../../shared/assistants/planning-reply-text.mjs';

// 只放宽中文标点两侧的空白。返回实际原文，数字和型号中间的空白不能被拼接。
export function originalQuote(text, value) {
  const source = whitespace(text);
  const quote = whitespace(value);
  if (source.includes(quote)) return value;
  const compact = s => s.replace(/ (?=[：；，。！？、])|(?<=[：；，。！？、]) /gu, '');
  const target = compact(quote);
  const start = compact(source).indexOf(target);
  if (start < 0) return '';
  let index = 0, from = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === ' ' && /[：；，。！？、]/u.test(source[i - 1] + source[i + 1])) continue;
    if (index === start) from = i;
    if (++index === start + target.length) return source.slice(from, i + 1);
  }
  return '';
}

const budget = /预算|经费上限|费用上限|最高限价|控制价|资金上限|建设费|建设专项|专项(?:经费|资金)|共同投入|投入上限/u;
const intention = /意向(?:合作|签约|采购)?(?:规模|金额|合同额)|(?:合作|签约|采购)意向(?:规模|金额)?/u;
const money = /(?:[0-9一二三四五六七八九十百千万]+(?:\.[0-9]+)?\s*(?:万|亿|元|美元|人民币)|[￥¥]\s*\d)/u;
const fee = /单价|时薪|日薪|费率|确认报价|实际成本|成本为|元\s*[/／每]\s*人/u;
const clauses = text => text.split(/[，,；;。！？\n]/u).map(s => s.trim()).filter(Boolean);

export function excludedFunding(quote, source) {
  // 摘录仅有金额时仍回看同一分句，不能以同额的合作意向或整体资金证明单项成本。
  const contexts = [quote, ...clauses(source).filter(s => s.includes(quote))];
  for (const text of contexts) {
    if (fee.test(text)) continue;
    if (intention.test(text)) return '意向规模';
    if (budget.test(text)) return '预算或专项资金';
  }
}

// 独立列示的经费额度归入材料预算，不能仅据此推断某项功能缺什么或能否交付。
export function fundingAmountOnly(quote) {
  return budget.test(quote) && money.test(quote) && !fee.test(quote) && clauses(quote).length === 1
    && /(?:预算|上限|最高限价|控制价|建设费|专项资金)\s*(?:为|是|约|[:：])?\s*[￥¥]?\s*[\d.]+\s*(?:万|亿)?\s*(?:元|美元|人民币)\s*[。；;]?$/u.test(quote);
}

function materialBudgets(sources) {
  const rows = [];
  for (const source of sources.values()) {
    if (source.sourceType) continue;
    for (const quote of clauses(source.text)) {
      if (!budget.test(quote) || intention.test(quote) || !money.test(quote) || fee.test(quote)) continue;
      rows.push(source.sourceName + ' · ' + quoteLocation(source, quote) + '　' + quote);
    }
  }
  return [...new Set(rows)];
}

const amount = /(\d+(?:\.\d+)?)\s*(人时|人天|人日|小时|人周|人月|万元|美元|人民币元|元|人|台|套|家|张|份|件|个|条|次|页|天|月|年)(?![均工才员])/gu;
function discrepancies(item, notes) {
  for (const field of ['scope', 'acceptanceCriteria', 'people', 'hours', 'cost']) {
    const value = item[field];
    if (!value || /[×÷*＝=]|每|合计|按.+计算/u.test(value)) continue;
    const facts = item.evidence.filter(ref => ref.fields.includes(field)).map(ref => ref.quote);
    const actual = [...value.matchAll(amount)];
    const basis = [...new Set(facts.join(' ').match(amount))];
    if (actual.length !== 1 || basis.length !== 1 || /[×÷*＝=]|每|[/／]/u.test(facts.join(' '))) continue;
    const normalize = text => text.replace(/\s+/gu, '').replace('人民币元', '元');
    if (normalize(actual[0][0]) !== normalize(basis[0])) {
      notes.push(item.title + ' · ' + assessmentLabels[field] + '写作“' + actual[0][0] + '”，引文为“' + basis[0] + '”，请核对数量和单位。');
    }
  }
}

// 关联条数包含同一段原文对不同需求的支持。去重时保留出处编号，不能将跨页的同一句话当作同一处。
export function checkReport(result, raw, sources, notes) {
  const items = result.analysis.requirements;
  const refs = items.flatMap(item => item.evidence);
  const rawEvidence = raw.reduce((n, item) => n + (Array.isArray(item?.evidence) ? item.evidence.length : 0), 0);
  for (const item of items) discrepancies(item, notes);
  const summary = '共 ' + items.length + ' 项需求，' + refs.length + ' 条引用。';
  const mismatch = text => [...text.matchAll(/(?:共计?|合计|总计|拆分(?:出|为))\s*(\d+)\s*(项需求|条需求|个需求|条引用|处引用)/gu)]
    .some(([, n, label]) => Number(n) !== (label.endsWith('引用') ? refs.length : items.length));
  const table = result.reply.split('\n').filter(line => /^\s*\|.+\|\s*$/u.test(line));
  const missing = table.length && /需求(?:名称|标题|清单)/u.test(table[0])
    && items.some(item => !table.some(row => row.includes(item.title)));
  if (missing || mismatch(result.reply) || mismatch(result.analysis.summary)) {
    notes.push('原答复的条数或表格与评估不一致，已按核对后的条目重新列出。');
    result.reply = [summary, ...items.map((item, i) => (i + 1) + '. ' + item.title + '　' + item.scope)].join('\n\n');
    if (mismatch(result.analysis.summary)) result.analysis.summary = summary;
  }
  return refreshCounts({ rawItems: raw.length, rawEvidence,
    budgets: materialBudgets(sources), notes: [...new Set(notes)] }, items);
}

export function refreshCounts(review, items) {
  if (!review) return;
  const refs = items.flatMap(item => item.evidence || []);
  return { ...review, items: items.length, evidence: refs.length,
    unique: new Set(refs.map(ref => ref.sourceId + '\0' + whitespace(ref.quote))).size,
    locations: new Set(refs.map(ref => ref.sourceId)).size };
}

export function reviewText(review, items) {
  if (!review) return '';
  const inputs = items.filter(item => item.estimateBasis).map(item => item.title);
  return [
    '核对结果　' + items.length + ' 项需求，' + review.evidence + ' 条引用，去重后 ' + review.unique + ' 段原文。'
      + '初稿 ' + review.rawItems + ' 项，' + review.rawEvidence + ' 条候选引用。',
    ...review.budgets.map(value => '材料预算　' + value),
    '有人工估算依据的需求　' + (inputs.join('、') || '暂无'),
    '已列预计成本 ' + items.filter(item => item.cost).length + ' 项，其余成本待确认。',
    ...review.notes.map(note => '初稿核对　' + note),
  ].join('\n');
}
