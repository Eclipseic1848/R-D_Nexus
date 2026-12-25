import BigNumber from 'bignumber.js';

const Decimal = BigNumber.clone({ DECIMAL_PLACES: 28 });
const number = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u;

function standard(text: string) {
  return text.replace(/[０-９＋－＊／（）％＝]/gu, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replaceAll('−', '-').replaceAll('×', '*').replaceAll('÷', '/');
}

// 只接受十进制数字、百分数、括号和四则运算。逐个消费符号，不执行模型给出的代码。
export function calculate(expression: string): string | undefined {
  if (typeof expression !== 'string' || expression.length > 512) return;
  const parts = standard(expression).match(/\d[\d,]*(?:\.\d+)?|\S/gu) ?? [];
  let offset = 0;
  function atom(): BigNumber {
    const sign = parts[offset];
    if (sign === '-' || sign === '+') offset++;
    const item = parts[offset++];
    let value: BigNumber;
    if (item === '(') {
      value = sum();
      if (parts[offset++] !== ')') return new Decimal(NaN);
    } else if (number.test(item)) {
      value = new Decimal(item.replaceAll(',', ''));
    } else return new Decimal(NaN);
    if (parts[offset] === '%') {
      value = value.shiftedBy(-2);
      offset++;
    }
    return sign === '-' ? value.negated() : value;
  }
  function product() {
    let result = atom();
    while (parts[offset] === '*' || parts[offset] === '/') {
      const op = parts[offset++];
      const rhs = atom();
      if (op === '/' && (rhs.isZero() || !rhs.isFinite())) return new Decimal(NaN);
      result = op === '*' ? result.times(rhs) : result.div(rhs);
    }
    return result;
  }
  function sum(): BigNumber {
    let result = product();
    while (parts[offset] === '+' || parts[offset] === '-') {
      const op = parts[offset++];
      result = op === '+' ? result.plus(product()) : result.minus(product());
    }
    return result;
  }
  const result = sum();
  if (offset === parts.length && result.isFinite()) return result.toFixed();
}

const isFormula = (text: string) => /[\d)%]\s*[-+*/]/u.test(text);
const scalar = /^[+-]?\d[\d,]*(?:\.\d+)?\s*%?$/u;

function mismatch(expression: string, claim: string) {
  if (!isFormula(expression) || !(scalar.test(claim) || isFormula(claim))) return;
  if ([expression, claim].some(side => /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/u.test(side))) return;
  const actual = calculate(expression);
  const stated = calculate(claim);
  if (actual === undefined || stated === undefined) return;
  const percent = scalar.test(claim) && claim.endsWith('%');
  const value = new Decimal(actual).shiftedBy(percent ? 2 : 0);
  const decimals = scalar.test(claim) ? claim.match(/\.(\d+)/u)?.[1].length ?? 0 : 0;
  const expected = new Decimal(stated).shiftedBy(percent ? 2 : 0);
  // 保留展示精度，如 1/3 = 33.33%。连续除乘有末位误差，但不把半个单位算成一个。
  if (value.eq(expected) || (decimals && value.decimalPlaces(decimals).eq(expected)) ||
      (expression.includes('/') && value.minus(expected).abs().lt('1e-24'))) return;
  return expression.replace(/\s+/gu, ' ') + ' = ' + value.toFixed() + (percent ? '%' : '');
}

// 有些回复会先报一个结果，再用箭头引出推导。只对照同一行、同一单位的明确结论。
function leadingResult(text: string, start: number, end: number, last: string) {
  const prefix = text.slice(Math.max(0, start - 96), start);
  const match = /[：:][ \t]*([+-]?\d[\d,]*(?:\.\d+)?)[ \t]*(\p{Script=Han}{1,8}|%)[ \t]*[→⇒]$/u.exec(prefix);
  if (!match || !scalar.test(last)) return;
  if (last.endsWith('%')) return match[2] === '%' ? match[1] + '%' : undefined;
  const unit = /^\p{Script=Han}{1,8}(?=$|[\s，。；、,.;)])/u.exec(text.slice(end, end + 10))?.[0];
  if (unit === match[2]) return match[1];
}

// 只校验独立的数字等式和“结果（算式）”。不从编号、日期、范围或混合单位中截取算式。
export function arithmeticConflict(text: string) {
  if (!/[=＝(（]/u.test(text)) return;
  const prose = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|“[^”\n]*”|「[^」\n]*」/gu, '。')
    .replace(/^[ \t]*(?:>|原文[：:]|引用[：:]).*$/gmu, '').replaceAll('**', '')
    .replace(/^[ \t]*(?:[-+*•]|\d{1,3}[.)、])[ \t]+/gmu, '');
  const plain = standard(prose);
  for (const match of plain.matchAll(/[\d.,%()+*/= \t-]+/gu)) {
    if (!match[0].includes('=') || match[0].length > 1024) continue;
    const before = plain[match.index! - 1] ?? '';
    const after = plain[match.index! + match[0].length] ?? '';
    if (/[\w.%<>!]/u.test(before) || /[<>]/u.test(after)) continue;
    let chunk = match[0].trim().replace(/[.,]$/u, '').trim();
    // “3小时 + 4 + 5 = 12” 等带单位的式子不能只截后半段。
    if (/^[+*/-]/u.test(chunk) && /\p{Script=Han}/u.test(before)) continue;
    if (chunk.startsWith('(') && chunk.endsWith(')')) chunk = chunk.slice(1, -1);
    const sides = chunk.split('=').map(item => item.trim());
    const expression = sides.find(isFormula);
    if (!expression || sides.some(side => !side)) continue;
    const leading = leadingResult(plain, match.index!, match.index! + match[0].length, sides[sides.length - 1]);
    if (leading) sides.push(leading);
    for (const side of sides) {
      if (side === expression) continue;
      const correction = mismatch(expression, side);
      if (correction) return correction;
    }
  }
  // 括号内的 1-3、1/2 也可能是范围或页码。只按本处明确的运算符判定。
  for (const match of prose.matchAll(/(?<![\w.,])([+-]?\d[\d,]{0,64}(?:\.\d{1,28})?%?)[ \t]{0,8}(\p{Script=Han}{0,4})[ \t]{0,8}[(（]([\d.,%+*/×÷−＋ \t-]{1,512})[)）]/gu)) {
    if (!/[+*×÷−＋]/u.test(match[3]) || /[年月日页第]/u.test(match[2])) continue;
    const correction = mismatch(standard(match[3].trim()), match[1]);
    if (correction) return correction;
  }
}

// 引用、原文、业务字段、审批及保存动作仍由各业务模块校验。这里只检查新生成的说明文字。
export function replyConflict(value: Record<string, unknown> | undefined) {
  if (!value) return;
  const texts = [value.message, value.reply, value.answer, value.summary, value.description,
    value.note, value.progress, value.blockers];
  if (value.analysis && typeof value.analysis === 'object' && 'summary' in value.analysis) texts.push(value.analysis.summary);
  if (Array.isArray(value.sections)) for (const section of value.sections) texts.push(section?.body);
  if (Array.isArray(value.rows)) for (const row of value.rows) {
    texts.push(row?.text);
    if (row?.description !== row?.sourceQuote) texts.push(row?.description);
  }
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    const correction = arithmeticConflict(text);
    if (correction) return correction;
  }
}
