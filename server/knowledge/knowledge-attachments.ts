import type { DatabaseSync } from 'node:sqlite';
import { parseAnalysisMaterial, supportsMaterialText } from '../requirements/analysis-materials.mjs';

type SourceFile = { id: string; recordId: string; name: string };
type FileText = { excerpts: { location: string; text: string }[]; truncated?: boolean; unreadable?: boolean };

export function knowledgeAttachmentReader(db: DatabaseSync) {
  // 附件原件不可修改，解析结果只在本次服务运行期间复用。
  db.exec('CREATE TEMP TABLE knowledge_file_text(id TEXT PRIMARY KEY, parsed TEXT NOT NULL)');
  const files = db.prepare('SELECT id, recordId, name FROM files WHERE recordId IN (SELECT value FROM json_each(?)) ORDER BY rowid');
  const content = db.prepare('SELECT content FROM files WHERE id=?');
  const cached = db.prepare('SELECT parsed FROM knowledge_file_text WHERE id=?');
  const save = db.prepare('INSERT OR REPLACE INTO knowledge_file_text VALUES(?,?)');
  const pending = new Map<string, Promise<FileText>>();

  async function read(file: SourceFile): Promise<FileText> {
    const existing = cached.get(file.id);
    if (existing) return JSON.parse(String(existing.parsed)) as FileText;
    const reading = pending.get(file.id);
    if (reading) return reading;
    const bytes = content.get(file.id)?.content;
    if (!(bytes instanceof Uint8Array)) return { excerpts: [], unreadable: true };
    const parse: Promise<FileText> = parseAnalysisMaterial({ name: file.name, content: Buffer.from(bytes) })
      .then(({ excerpts, truncated }) => {
        const result = { excerpts, truncated };
        save.run(file.id, JSON.stringify(result));
        return result;
      }, () => ({ excerpts: [], unreadable: true }))
      .finally(() => pending.delete(file.id));
    pending.set(file.id, parse);
    return parse;
  }

  return async (recordIds: string[]) => {
    const documents = [];
    for (const file of files.all(JSON.stringify(recordIds)) as SourceFile[]) {
      if (!supportsMaterialText(file.name)) continue;
      documents.push({ ...file, ...await read(file) });
    }
    return documents;
  };
}
