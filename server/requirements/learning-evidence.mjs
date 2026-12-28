const normalized = text => text.replace(/\s+/gu, ' ').trim();

// 同一原件可以留下多段摘录。模型引用原件编号时，只有引文唯一定位到本轮某一段才可采用。
export function learningSource(sources, sourceId, quote) {
  if (typeof sourceId !== 'string' || !sourceId.trim() || typeof quote !== 'string' || quote.trim().length < 3) return;
  const matches = source => typeof source?.text === 'string' && normalized(source.text).includes(normalized(quote));
  const exact = sources.find(source => source?.id === sourceId);
  if (exact) return matches(exact) ? exact : undefined;
  const candidates = sources.filter(source => source?.originalId === sourceId && matches(source));
  if (candidates.length === 1) return candidates[0];
}
