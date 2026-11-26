/** @param {string} body */
export function knowledgeBodyParts(body) {
  return body.split(/\r?\n\s*\r?\n/u).filter(part => part.trim()).map((part, index) => ({
    location: '正文第 ' + (index + 1) + ' 段',
    text: part.trim(),
  }));
}
