const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function textRevision(input) {
  if (input == null) return null;
  if (typeof input.current !== 'string' || !input.current.trim() || input.current.length > 6000 ||
      typeof input.instruction !== 'string' || !input.instruction.trim() || input.instruction.length > 6000) {
    fail(422, '请填写要修改的原文和修改意见。');
  }
  return { 原文: input.current, 修改意见: input.instruction.trim() };
}

export const revisionPrompt = '\n根据本轮业务依据和修改意见，只改原文中指定的内容。返回 JSON {"replacements":[{"original":"从原文逐字复制的待修改片段","replacement":"该片段的新文字"}],"composerPrediction":"这次修改的范围可以从哪里核对？"}。每处修改单独换行，先写原文，再写新文字。片段应能在原文唯一定位，修改不得互相重叠。composerPrediction 根据实际修改填写下一句可核对的追问，不照抄示例。';

export function revisedText(original, replacements) {
  const invalid = () => fail(502, '未能定位要修改的原文，请指出具体段落后重试。');
  if (!Array.isArray(replacements) || !replacements.length) invalid();
  const edits = replacements.map(item => {
    if (!item || typeof item.original !== 'string' || !item.original || typeof item.replacement !== 'string') invalid();
    const start = original.indexOf(item.original);
    if (start < 0 || start !== original.lastIndexOf(item.original)) invalid();
    return { start, end: start + item.original.length, replacement: item.replacement };
  }).sort((a, b) => a.start - b.start);
  let end = 0, result = '';
  for (const edit of edits) {
    if (edit.start < end) invalid();
    result += original.slice(end, edit.start) + edit.replacement;
    end = edit.end;
  }
  return result + original.slice(end);
}
