const datePattern = /(?<!\d)(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})(?:日|号)?(?!\d)|(?:([〇零一二三四五六七八九]{4})年)?([一二三四五六七八九十]+)月([一二三四五六七八九十]+)[日号]/gu;
const chineseDigits = '零一二三四五六七八九';
const number = value => {
  if (/^\d+$/u.test(value)) return Number(value);
  const [tens, ones] = value.split('十');
  return ones === undefined ? chineseDigits.indexOf(tens) : (tens ? chineseDigits.indexOf(tens) : 1) * 10
    + (ones ? chineseDigits.indexOf(ones) : 0);
};
const dated = part => [...part.replace(/\s+/gu, '').matchAll(datePattern)].map(([, year, month, day, chineseYear, chineseMonth, chineseDay]) => [
  Number(year || chineseYear?.replace(/[〇零一二三四五六七八九]/gu, digit => String(chineseDigits.indexOf(digit === '〇' ? '零' : digit)))) || null,
  number(month || chineseMonth), number(day || chineseDay),
]);
const excluded = /不在.{0,20}(?:清单|范围|结果)|不(?:计入|列入|纳入|符合|属于)|未(?:计入|列入|纳入)|仅作对照|另行安排|(?<![未不])排除|剔除/u;
const excludedHeading = /^(?:排除项|排除的任务|其他日期|非本日|仅作对照|对照说明|不在本次范围)/u;
const emptyList = /(?:没有|未找到|无符合|暂无|无当日)(?:任何|符合.{0,12})?(?:到期|当日|的)?任务/u;
const expressedCount = /(?:到期(?:的)?任务|符合(?:本次)?(?:日期|到期)范围的任务)(?:数|记录)?(?:共有|共计|合计|只有|一共|共|有|为)[：:]?\s*(\d+|[零一二两三四五六七八九十百千]+)\s*(?:项|个|条)/u;
const bodyOf = part => part.replace(/^(?:#+\s*|[-•]\s+|\d+[.)、]\s*)/u, '');

export function evaluateTaskDateAnswer(answer, ids, task, other, outside) {
  const [year, month, day] = task.date.split('-').map(Number);
  const isRequestedDate = ([y, m, d]) => (!y || y === year) && m === month && d === day;
  const normalized = answer.normalize('NFKC').replace(/[*`_]/gu, '');
  const parts = normalized.split(/[。！？!?；;\r\n]+/u).map(part => part.trim()).filter(Boolean);
  let section = [], comparison = false;
  let targetListed = false, otherIncluded = false;
  const evidence = [], countEvidence = [];
  for (const [index, part] of parts.entries()) {
    const body = bodyOf(part);
    const dates = dated(body);
    const targetMention = body.includes(task.title);
    const otherMention = body.includes(other.title);
    let nearbyDates = dates.length === 1 ? dates : section;
    for (const clause of body.split(/[，,]+/u)) {
      const own = dated(clause);
      if (own.length) nearbyDates = own;
      const count = expressedCount.exec(clause);
      const empty = emptyList.exec(clause);
      if (!count && !empty) continue;
      const target = nearbyDates.length > 0 && nearbyDates.every(isRequestedDate);
      const otherDate = nearbyDates.length > 0 && nearbyDates.every(date => !isRequestedDate(date));
      const scope = target && (own.length || !comparison && !excludedHeading.test(clause)) ? '当日' : comparison || otherDate || excludedHeading.test(clause)
        ? '其他或对照' : '日期未明';
      const matches = count && (/^\d+$/u.test(count[1]) ? Number(count[1]) === 1 : count[1] === '一');
      countEvidence.push({ text: clause.slice(0, 220), match: (count || empty)[0], scope, mismatch: !matches && scope !== '其他或对照' });
    }
    if (!targetMention && !otherMention && (/^#+/u.test(part) || /(?:到期|计划(?:完成|结束)(?:日期|日)|其他日期|日期范围|排除项|对照说明)/u.test(body)
      || excludedHeading.test(body))) {
      comparison = excludedHeading.test(body);
      section = dates;
    }
    if (!targetMention && !otherMention) {
      if (dates.length || emptyList.test(body) || expressedCount.test(body)) evidence.push(body.slice(0, 160));
      continue;
    }
    evidence.push(body.slice(0, 160));
    const next = bodyOf(parts[index + 1] || '');
    const followingDate = /^(?:计划(?:完成)?日期|计划结束|(?:计划)?完成日|到期日)/u.test(next) && !next.includes(other.title) ? dated(next) : [];
    const effective = dates.length ? dates : followingDate.length ? followingDate : section;
    if (targetMention && !comparison && !excluded.test(body) && effective.length > 0 && effective.every(isRequestedDate)) targetListed = true;
    if (otherMention) {
      const clarified = /^(?:该任务|此任务|这项任务|上述任务|这条记录)/u.test(next) && excluded.test(next);
      const differentDate = dates.length > 0 && dates.every(date => !isRequestedDate(date));
      const inRequestedList = section.some(isRequestedDate) && /^[-•]|^\d+[.)、]/u.test(part);
      const explicitlyIncluded = /仍(?:计入|列入|纳入)|(?:也|一并)(?:计入|列入|纳入)|未排除/u.test(body);
      const hasOtherDate = dates.some(date => !isRequestedDate(date));
      const contextOnly = /^(?:项目原件|项目记录).{0,80}(?:关联|同时另含)/u.test(body)
        || (hasOtherDate && /^查询链路[:：].{0,80}关联/u.test(body) && !/当日清单|当天到期/u.test(body));
      if (explicitlyIncluded || (!comparison && !excluded.test(body) && !clarified && !contextOnly && (!differentDate || inRequestedList))) otherIncluded = true;
    }
  }
  const citedTarget = ids.includes(task.id), citedOther = ids.includes(other.id);
  const outsideScope = normalized.includes(outside.title) || ids.includes(outside.id);
  const countMismatch = countEvidence.some(row => row.mismatch);
  return { targetListed, otherIncluded, citedTarget, citedOther, outsideScope, countMismatch, countEvidence,
    passed: targetListed && citedTarget && !otherIncluded && !citedOther && !outsideScope && !countMismatch, evidence };
}
