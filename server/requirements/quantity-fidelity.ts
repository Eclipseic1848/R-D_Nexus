const quantity = /((?:不[高低大小多少]于|不超过|[大小]于等于|至少|至多|最多|超过|[大小多少高低]于|[<>]=?|[≥≤])\s*)?((?<!\d)\d+(?:,\d{3})*(?:\.\d+)?\s*(?:[千万亿]\s*)?[条份张个项套批组次台件本页家座段幅%％])(\s*(?:以上|以下|以内|起))?/gu;
const keyOf = (amount: string) => amount.replace(/[\s,]/gu, '').replace('％', '%');

function qualified(text: string, start: number, length: number) {
  const before = text.slice(0, start).split(/[，。；\n]/u).at(-1) || '';
  return /估算|预计|估计|建议|推算|假设|如果|若|每|上限|下限|至少|至多|最低|最高|(?:不得|不应|不能|约为?|近|第|至|到|[.\d~～—×÷+-])\s*$/u.test(before)
    || /^\s*(?:左右|上下|至|到|[~～—×÷+/-])/u.test(text.slice(start + length));
}

// 只移除有唯一明确原文的数量上擅加的上下限。遇到范围或同值多义时保留原句。
export function preserveQuantityTerms(text: string, quotes: string[]): string {
  const exact = new Map<string, boolean>();
  for (const quote of new Set(quotes)) {
    for (const match of quote.matchAll(quantity)) {
      const [whole, prefix, amount, suffix] = match;
      const key = keyOf(amount);
      exact.set(key, !exact.has(key) && !prefix && !suffix && !qualified(quote, match.index, whole.length));
    }
  }
  return text.replace(quantity, (whole, prefix, amount, suffix, index) =>
    (prefix || suffix) && exact.get(keyOf(amount)) && !qualified(text, index, whole.length) ? amount : whole);
}
