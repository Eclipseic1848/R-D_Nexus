import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { WeKnoraError } from './weknora.ts';
import type { WeKnoraClient, WeKnoraDocument, WeKnoraHit } from './weknora.ts';

type Source = { fileId?: string; recordId: string; name: string };
export type WeKnoraAttachment = Required<Source> & { documentId?: string; status: string; message?: string };
export type WeKnoraAttachmentHit = Source & WeKnoraHit;
type Projection = { documentId: string | null; status: string | null; message: string | null };
type IndexedSource = Source & Projection;
type IndexedFile = Required<Source> & Projection;
type StoredProjection = Projection & { sourceId: string; textRecordId: string | null; recordId: string | null; sha256: string };
type TextIndex = StoredProjection & { textRecordId: string };

function isDocument(name: string) {
  return /\.(?:pdf|docx?)$/iu.test(name);
}

function displayStatus(status: string | null): string {
  if (status === 'completed') return 'ready';
  if (status === 'failed' || status === 'cancelled' || status === 'deleting') return 'failed';
  if (status === 'processing' || status === 'finalizing') return 'processing';
  return 'pending';
}

const textHash = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex');

export function createWeKnoraLibrary(
  db: DatabaseSync, client: WeKnoraClient, currentTexts: (recordIds: readonly string[]) => ReadonlyMap<string, string> = () => new Map(),
) {
  db.exec(`CREATE TABLE IF NOT EXISTS weknora_document_index (
    sourceId TEXT PRIMARY KEY, textRecordId TEXT, sha256 TEXT NOT NULL, documentId TEXT, status TEXT NOT NULL, message TEXT
  );
  CREATE INDEX IF NOT EXISTS weknora_document_id ON weknora_document_index(documentId);
  CREATE INDEX IF NOT EXISTS weknora_document_text ON weknora_document_index(textRecordId);`);
  const files = db.prepare(`SELECT f.id AS fileId,f.recordId,f.name,w.documentId,w.status,w.message
    FROM files f LEFT JOIN weknora_document_index w ON w.sourceId=f.id
    WHERE f.recordId IN (SELECT value FROM json_each(?)) ORDER BY f.rowid`);
  const texts = db.prepare(`SELECT * FROM weknora_document_index WHERE textRecordId IN (SELECT value FROM json_each(?))`);
  const readContent = db.prepare('SELECT content,sha256 FROM files WHERE id=?');
  const readIndex = db.prepare('SELECT documentId,status FROM weknora_document_index WHERE sourceId=?');
  const save = db.prepare(`INSERT INTO weknora_document_index (sourceId,textRecordId,sha256,documentId,status,message) VALUES (?,?,?,?,?,?)
    ON CONFLICT (sourceId) DO UPDATE SET sha256=excluded.sha256,documentId=excluded.documentId,status=excluded.status,message=excluded.message`);
  const saveStatus = db.prepare('UPDATE weknora_document_index SET status=?,message=? WHERE documentId=?');
  const projections = db.prepare(`SELECT w.*,f.recordId AS recordId
    FROM weknora_document_index w LEFT JOIN files f ON f.id=w.sourceId`);
  const duplicateFiles = db.prepare('SELECT recordId,name FROM files WHERE sha256=?');
  const forget = db.prepare('DELETE FROM weknora_document_index WHERE sourceId=?');

  let pending = Promise.resolve();
  function enqueue<T>(action: () => Promise<T>) {
    const operation = pending.then(action);
    pending = operation.then(() => {}, () => {});
    return operation;
  }

  function attachments(recordIds: string[]) {
    return (files.all(JSON.stringify(recordIds)) as IndexedFile[]).filter(file => isDocument(file.name));
  }

  async function upload(sourceId: string, textRecordId: string | null, sha256: string, name: string, bytes: Uint8Array) {
    const result = await client.upload(name, bytes).catch((error: unknown) => {
      const message = error instanceof WeKnoraError ? error.message : '文件提交失败，请重试';
      save.run(sourceId, textRecordId, sha256, null, 'failed', message);
      return undefined;
    });
    if (!result) return;
    save.run(sourceId, textRecordId, sha256, result.id, result.status, result.message ?? null);
    saveStatus.run(result.status, result.message ?? null, result.id);
  }

  async function uploadFile(file: Required<Source>) {
    const original = readContent.get(file.fileId);
    if (original?.content instanceof Uint8Array && typeof original.sha256 === 'string') {
      await upload(file.fileId, null, original.sha256, file.name, original.content);
    }
  }

  function textSource(recordId: string, source = currentTexts([recordId])) {
    const text = source.get(recordId);
    if (!text) return;
    const sha256 = textHash(text);
    return { text, sha256, sourceId: `正文:${recordId}:${sha256}` };
  }

  async function syncText(recordId: string, shouldUpload: (index?: Projection) => Promise<boolean>) {
    const original = textSource(recordId);
    if (!original) return;
    const index = readIndex.get(original.sourceId) as Projection | undefined;
    if (!await shouldUpload(index)) return;
    await upload(original.sourceId, recordId, original.sha256, `${recordId}.txt`, Buffer.from(original.text, 'utf8'));
  }

  async function refresh(id: string): Promise<WeKnoraDocument & { missing?: boolean }> {
    try {
      const result = await client.document(id);
      if (result.id !== id) throw new WeKnoraError(502);
      saveStatus.run(result.status, result.message ?? null, id);
      return result;
    } catch (error) {
      if (!(error instanceof WeKnoraError) || error.status !== 404) throw error;
      saveStatus.run('failed', '文件索引已丢失，请重试', id);
      return { id, status: 'failed', message: '文件索引已丢失，请重试', missing: true };
    }
  }

  async function checkExistingDocument(id: string) {
    const result = await refresh(id);
    if (result.missing) return false;
    if (result.status !== 'failed' && result.status !== 'cancelled') return true;
    try {
      await client.reparse(id);
      saveStatus.run('pending', null, id);
      return true;
    } catch (error) {
      if (!(error instanceof WeKnoraError) || error.status !== 404) throw error;
      return false;
    }
  }

  return {
    sync(recordIds: string[], { verify = false } = {}) {
      if (!recordIds.length) return Promise.resolve();
      return enqueue(async () => {
        const checked = new Map<string, boolean>();
        async function shouldUpload(index?: Projection) {
          if (!index?.documentId) return verify || index?.status !== 'failed';
          if (!verify) return false;
          if (!checked.has(index.documentId)) checked.set(index.documentId, !await checkExistingDocument(index.documentId));
          return checked.get(index.documentId) === true;
        }
        for (const file of attachments(recordIds)) if (await shouldUpload(file)) await uploadFile(file);
        for (const recordId of new Set(recordIds)) await syncText(recordId, shouldUpload);
      });
    },

    async status(recordIds: string[]) {
      await pending;
      const indexed: (Projection | undefined)[] = attachments(recordIds);
      const source = recordIds.length ? currentTexts(recordIds) : new Map<string, string>();
      for (const recordId of new Set(recordIds)) {
        const text = textSource(recordId, source);
        if (text) indexed.push(readIndex.get(text.sourceId) as Projection | undefined);
      }
      const ids = [...new Set(indexed.flatMap(item => item?.documentId ? [item.documentId] : []))];
      const latest = new Map<string, string>();
      for (let i = 0; i < ids.length; i += 6) {
        await Promise.all(ids.slice(i, i + 6).map(async id => {
          const state = await refresh(id).catch(() => undefined);
          if (state) latest.set(id, state.status);
        }));
      }
      const totals = { failed: 0, pending: 0, ready: 0 };
      for (const entry of indexed) {
        const state = entry?.documentId ? latest.get(entry.documentId) ?? entry.status : entry?.status;
        const status = displayStatus(state ?? null);
        if (status === 'failed') totals.failed++;
        else if (status === 'ready') totals.ready++;
        else totals.pending++;
      }
      return totals;
    },

    async list(recordId: string): Promise<WeKnoraAttachment[]> {
      const results = await Promise.all(attachments([recordId]).map(async file => {
        const state = file.documentId ? await refresh(file.documentId).catch(() => undefined) : undefined;
        return {
          fileId: file.fileId, recordId, name: file.name, documentId: file.documentId ?? undefined,
          status: displayStatus(state?.status ?? file.status), message: state ? state.message : file.message ?? undefined,
        };
      }));
      const present = new Set(attachments([recordId]).map(file => file.fileId));
      return results.filter(file => present.has(file.fileId));
    },

    retry(recordId: string, fileId: string): Promise<boolean> {
      return enqueue(async () => {
        const file = attachments([recordId]).find(item => item.fileId === fileId);
        if (!file) return false;
        if (!file.documentId || !await checkExistingDocument(file.documentId)) await uploadFile(file);
        return true;
      });
    },

    async search(query: string, currentRecordIds: () => string[]): Promise<WeKnoraAttachmentHit[]> {
      if (!query.trim()) return [];
      const findVisible = () => {
        const visible = new Map<string, IndexedSource>();
        const recordIds = currentRecordIds();
        for (const file of attachments(recordIds)) {
          if (file.documentId && !visible.has(file.documentId)) visible.set(file.documentId, file);
        }
        const selectedTexts = texts.all(JSON.stringify(recordIds)) as TextIndex[];
        const source = selectedTexts.length ? currentTexts(selectedTexts.map(item => item.textRecordId)) : new Map<string, string>();
        for (const item of selectedTexts) {
          if (!item.documentId || visible.has(item.documentId)) continue;
          const text = source.get(item.textRecordId);
          if (text && textHash(text) === item.sha256) {
            visible.set(item.documentId, { ...item, recordId: item.textRecordId, name: '正文' });
          }
        }
        return visible;
      };
      const before = findVisible();
      if (!before.size) return [];
      const hits = await client.search(query, [...before.keys()]);
      const completed = new Set<string>();
      const hitsByDocument = new Set(hits.map(hit => hit.documentId));
      const after = findVisible();
      await Promise.all([...hitsByDocument].map(async id => {
        const original = before.get(id);
        if (!original || !after.has(id)) return;
        if (original.status === 'completed' || (await refresh(id)).status === 'completed') completed.add(id);
      }));
      const current = findVisible();
      const seen = new Set<string>();
      return hits.flatMap(hit => {
        const source = current.get(hit.documentId);
        if (!source || source.status !== 'completed' || !completed.has(hit.documentId) || seen.has(hit.id)) return [];
        seen.add(hit.id);
        return [{ ...hit, fileId: source.fileId, recordId: source.recordId, name: source.name }];
      });
    },

    prune(retiredRecordIds: () => string[] = () => []) {
      return enqueue(async () => {
        const retired = new Set(retiredRecordIds());
        const retained = new Set<string>();
        const unused: StoredProjection[] = [];
        const entries = projections.all() as StoredProjection[];
        const textIds = entries.flatMap(entry => entry.textRecordId && !retired.has(entry.textRecordId) ? [entry.textRecordId] : []);
        const source = textIds.length ? currentTexts(textIds) : new Map<string, string>();
        for (const entry of entries) {
          const recordId = entry.textRecordId ?? entry.recordId;
          const current = recordId && !retired.has(recordId)
            && (!entry.textRecordId || textSource(recordId, source)?.sha256 === entry.sha256);
          if (current) {
            if (entry.documentId) retained.add(entry.documentId);
          } else {
            unused.push(entry);
          }
        }
        const removed = new Set<string>();
        for (const entry of unused) {
          const id = entry.documentId;
          if (id && !retained.has(id) && !removed.has(id)) {
            // 修订刚复制的附件可能尚未同步，按原件摘要保留共用的索引。
            const filesWithHash = duplicateFiles.all(entry.sha256) as { recordId: string; name: string }[];
            if (filesWithHash.some(file => !retired.has(file.recordId) && isDocument(file.name))) continue;
            await client.remove(id);
            removed.add(id);
          }
          forget.run(entry.sourceId);
        }
      });
    },
  };
}
