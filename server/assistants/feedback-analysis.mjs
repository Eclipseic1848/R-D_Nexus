import { randomUUID } from 'node:crypto';
import { parseAnalysisMaterial, MAX_ANALYSIS_MATERIAL_BYTES } from '../requirements/analysis-materials.mjs';

function reject(status, message) { throw Object.assign(new Error(message), { status }); }

export function feedbackSources(ids, getRecord, checkEditable) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string')) reject(400, '请选择客户反馈');
  return [...new Set(ids)].map(id => {
    const record = getRecord(id);
    if (record.type !== 'Feedback') reject(422, '所选来源须为客户反馈');
    checkEditable(record);
    return record;
  });
}

export function attachFeedback(records, sources, requirementId) {
  const changed = new Set(sources.filter(row => !row.data.convertedToRequirement?.includes(requirementId)).map(row => row.id));
  return { ids: [...changed], records: records.map(row => changed.has(row.id)
    ? { ...row, data: { ...row.data, convertedToRequirement: [...(row.data.convertedToRequirement || []), requirementId] } } : row) };
}

export async function prepareFeedbackThread(store, sources) {
  const feedbackIds = sources.map(row => row.id);
  const timestamp = new Date().toISOString();
  const materials = [], messages = [];
  const files = store.db.prepare('SELECT id,name,size FROM files WHERE recordId=? ORDER BY rowid');
  const readFile = store.db.prepare('SELECT content FROM files WHERE id=?');
  for (const row of sources) {
    const materialIds = [];
    for (const file of files.all(row.id)) {
      let excerpts = [], truncated = false;
      if (/\.(docx|pptx|xlsx|pdf|md|txt|csv)$/iu.test(file.name) && file.size <= MAX_ANALYSIS_MATERIAL_BYTES) {
        try {
          const parsed = await parseAnalysisMaterial({ name: file.name, content: Buffer.from(readFile.get(file.id).content) });
          excerpts = parsed.excerpts.map(piece => ({ ...piece, id: randomUUID() }));
          truncated = parsed.truncated;
        } catch {
          // 无法提取文字的原件仍可从反馈打开。
        }
      }
      materials.push({ id: file.id, feedbackId: row.id, name: file.name, excerpts, truncated, originalOnly: !excerpts.length });
      materialIds.push(file.id);
    }
    messages.push({ id: randomUUID(), role: 'user', content: [row.data.nameZh, row.data.description].filter(Boolean).join('\n'), feedbackId: row.id, materialIds, createdAt: timestamp });
  }
  return { id: randomUUID(), kind: 'requirement-analysis', title: sources[0].data.nameZh, messages, materials, feedbackIds, createdAt: timestamp, updatedAt: timestamp };
}
