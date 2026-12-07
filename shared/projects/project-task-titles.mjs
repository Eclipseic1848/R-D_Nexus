export function projectTaskTitles(text) {
  // 数字之间的点属于版本号或小数，不能作为列表编号剥离。
  const marker = /^(?:[-*•]\s+|\d+(?:[)、]|\.(?!\p{Decimal_Number}))\s*)/u;
  return text.split(/\r?\n/u).map(line => line.trim().replace(marker, '')).filter(Boolean);
}
