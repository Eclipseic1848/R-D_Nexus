type Passage = { materialId?: string; locator?: string; text: string; possibleWrap?: boolean };

export function lineLocation(start: number, end: number) {
  return start === end ? '第 ' + start + ' 行' : '第 ' + start + '–' + end + ' 行';
}

// 交付清单与评估卡片只在文本片段能逐行对应原件时换算行号。
export function linesOf(source: Passage) {
  const range = source.locator?.match(/^第 (\d+)(?:–(\d+))? 行$/u);
  if (!source.materialId || !range || source.possibleWrap) return;
  const lines = source.text.split('\n');
  const first = Number(range[1]);
  if (lines.length === Number(range[2] || range[1]) - first + 1) return { lines, first };
}

export const whitespace = (value: string) => value.replace(/\s+/gu, ' ').trim();

export function quoteLocation(source: Passage, quote: string) {
  const range = linesOf(source);
  if (!range || range.lines.length === 1) return source.locator;
  // 和引文校验采用相同的空白规则。每行保留原序号，空行不占归一化文本的位置。
  const text = whitespace(source.text);
  const phrase = whitespace(quote);
  const start = text.indexOf(phrase);
  if (!phrase || start < 0 || start !== text.lastIndexOf(phrase)) return source.locator;
  let offset = 0;
  let first: number | undefined;
  for (const [i, raw] of range.lines.entries()) {
    const line = whitespace(raw);
    if (!line) continue;
    const last = range.first + i;
    offset += line.length;
    if (first === undefined && start < offset) first = last;
    if (first !== undefined && offset >= start + phrase.length) return lineLocation(first, last);
    offset += 1;
  }
  return source.locator;
}
