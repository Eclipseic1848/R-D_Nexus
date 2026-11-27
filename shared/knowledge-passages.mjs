export const knowledgeSourceTypes = ['KnowledgeItem', 'ResearchPaper', 'LessonLearned', 'Document', 'DocumentVersion'];

/** @param {string} body */
export function knowledgeBodyParts(body) {
  return body.split(/\r?\n\s*\r?\n/u).filter(part => part.trim()).map((part, index) => ({
    location: '正文第 ' + (index + 1) + ' 段',
    text: part.trim(),
  }));
}

/** @param {string} body @param {string} query */
export function knowledgeMatch(body, query) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return;
  let section = '';
  for (const part of knowledgeBodyParts(body)) {
    const index = part.text.toLocaleLowerCase().indexOf(needle);
    const nextLine = index < 0 ? -1 : part.text.indexOf('\n', index + needle.length);
    const prefix = nextLine < 0 ? part.text : part.text.slice(0, nextLine);
    const heading = [...prefix.matchAll(/^(?:#{1,6}\s+|第[\d一二三四五六七八九十]+[章节]\s*|\d+(?:\.\d+)+\s+).{1,70}$/gmu)].at(-1);
    if (heading) section = heading[0].replace(/^#+\s*/u, '');
    if (index < 0) continue;
    const start = Math.max(0, index - 42), end = Math.min(part.text.length, index + needle.length + 62);
    return { location: part.location, section, before: (start ? '…' : '') + part.text.slice(start, index),
      match: part.text.slice(index, index + needle.length), after: part.text.slice(index + needle.length, end) + (end < part.text.length ? '…' : '') };
  }
}
