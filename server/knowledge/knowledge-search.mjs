import { knowledgeBodyParts } from '../../shared/knowledge/knowledge-passages.mjs';

const normalize = value => String(value || '').normalize('NFKC').toLowerCase();
const stopTerms = new Set(['怎么', '如何', '什么', '为何', '哪里', '是否', '可以', '需要', '应该', '请问', '问题',
  '处理', '一下', '这个', '那个', '我们', '以及', '或者', '还是']);
const locationQuestion = /哪里|在哪|位置|路径|目录|网址|地址|存放|保存到|\b(?:where|path|location)\b/iu;
const containsPath = /[a-z]:[\\/]|https?:\/\/|\/[\w.-]+\/[\w.-]+/iu;
const locationWords = new Set(['在哪', '哪个', '地方', '位置', '路径', '目录', '网址', '地址', '存放', '保存', '文件', 'where', 'path', 'location']);
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

function termsOf(question) {
  const source = normalize(question);
  const latin = source.match(/[a-z0-9_]{2,}/g) || [];
  const cjk = source.match(/[\u4e00-\u9fff]+/g) || [];
  const grams = cjk.flatMap(sequence => sequence.length <= 2 ? [sequence]
    : Array.from({ length: sequence.length - 1 }, (_, index) => sequence.slice(index, index + 2)));
  return [...new Set([...latin, ...grams])].filter(term => !stopTerms.has(term));
}

const sourceFields = [
  ['answerText', '知识答案'], ['resolution', '解决方法'], ['description', '说明'], ['questionText', '知识问题'],
  ['symptom', '症状'], ['fileLocation', '资料位置'], ['nameZh', '名称'],
];
export function recordPassages(record) {
  if (record.knowledgeLibrary && typeof record.data.answerText === 'string') {
    return knowledgeBodyParts(record.data.answerText);
  }
  return sourceFields.flatMap(([field, location]) => typeof record.data[field] === 'string' && record.data[field].trim()
    ? [{ location, text: record.data[field].trim() }] : []);
}

export function distinctKnowledgeHits(hits) {
  const locationKey = hit => JSON.stringify([hit.item.id, hit.file?.id, hit.location]);
  const quotedLocations = new Set(hits.filter(hit => hit.quote).map(locationKey));
  const seen = new Set();
  return hits.filter(hit => {
    const location = locationKey(hit);
    if (!hit.quote && quotedLocations.has(location)) return false;
    const excerpt = hit.quote || (hit.location === '原文摘录' ? hit.snippet : '');
    const key = JSON.stringify([location, excerpt.replace(/\s+/gu, ' ').trim()]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function searchKnowledgePassages(question, records, attachments) {
  const location = locationQuestion.exec(normalize(question));
  const words = location ? [...segmenter.segment(normalize(question))].filter(({ isWordLike, segment }) =>
    isWordLike && segment.length > 1 && !stopTerms.has(segment) && !locationWords.has(segment)) : [];
  const terms = location ? [...new Set(words.map(word => word.segment))] : termsOf(question);
  // 问存放位置时，优先匹配提问所指的具体对象。
  const subject = location && (words.findLast(word => word.index < location.index) || words.at(-1))?.segment;
  const phrase = normalize(question).replace(/\s+/g, '');
  const score = text => {
    const body = normalize(text).replace(/\s+/g, '');
    return terms.filter(term => body.includes(term)).length + (subject && body.includes(subject) ? 3 : 0)
      + (phrase.length >= 4 && body.includes(phrase) ? 5 : 0);
  };
  const byId = new Map(records.map(item => [item.id, item]));
  const hits = [];
  for (const item of records) {
    const { nameZh, questionText, answerText, description, fileLocation, symptom, resolution } = item.data;
    if (item.knowledgeLibrary) {
      const titleScore = score(nameZh);
      const best = recordPassages(item).map(part => ({ ...part, rank: titleScore + score(part.text) }))
        .sort((left, right) => right.rank - left.rank)[0];
      if (best?.rank) hits.push({ item, rank: best.rank, location: best.location, snippet: best.text.slice(0, 500) });
      continue;
    }
    const rank = score([nameZh, questionText, answerText, description, fileLocation, symptom, resolution].filter(value => typeof value === 'string').join('\n'));
    const first = recordPassages(item)[0];
    if (rank && first) hits.push({ item, rank, location: first.location, snippet: first.text.slice(0, 500) });
  }
  let incomplete = false;
  for (const file of attachments) {
    const item = byId.get(file.recordId);
    if (!item) continue;
    incomplete ||= Boolean(file.unreadable || file.truncated);
    let best;
    const excerpts = file.excerpts || [];
    for (const [index, part] of excerpts.entries()) {
      const rank = score(part.text);
      const pathAnswer = location && containsPath.test(part.text);
      // 手册常把操作说明与实际路径分别写在相邻两段。
      const lead = pathAnswer && index > 0 ? excerpts[index - 1] : null;
      const leadRank = lead ? score(lead.text) : 0;
      if (!rank && !leadRank) continue;
      const weight = Math.max(rank, leadRank - 1) + (pathAnswer ? 3 : 0);
      if (best && weight <= best.rank) continue;
      const parts = leadRank > rank ? [lead, part] : [part];
      best = { item, file, rank: weight, location: parts.map(p => p.location).join('、'), snippet: parts.map(p => p.text).join('\n') };
    }
    if (best) hits.push(best);
  }
  const top = (terms.length ? hits : []).sort((left, right) => right.rank - left.rank
    || String(right.item.updatedAt || '').localeCompare(String(left.item.updatedAt || ''))
    || left.item.id.localeCompare(right.item.id) || (left.file?.id || '').localeCompare(right.file?.id || '')).slice(0, 5);
  return { top, incomplete };
}
