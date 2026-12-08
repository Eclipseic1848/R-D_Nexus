import { createHash } from 'node:crypto';
import { currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import type { DatabaseSync } from 'node:sqlite';
import type { MemoryBackend } from './hindsight-memory.ts';

type Entry = { id: string; username: string; text: string; updatedAt: string };
type Receipt = { version: string | null; synced: number };
const versionOf = (row: Entry) => createHash('sha256')
  .update(JSON.stringify([row.id, row.updatedAt, row.text]), 'utf8').digest('hex');

export function personalMemoryIndex(db: DatabaseSync, backend?: MemoryBackend) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_memory_hindsight (
    id TEXT PRIMARY KEY, username TEXT NOT NULL, version TEXT, synced INTEGER NOT NULL
  )`);
  const rowById = db.prepare('SELECT id,username,text,updatedAt FROM personal_memories WHERE username=? AND id=?');
  const receipt = db.prepare('SELECT version,synced FROM personal_memory_hindsight WHERE username=? AND id=?');
  const mark = db.prepare(`INSERT INTO personal_memory_hindsight (id,username,version,synced) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version,synced=excluded.synced`);
  const all = db.prepare(`SELECT username,id FROM personal_memories UNION SELECT username,id FROM personal_memory_hindsight`);
  const byOwner = db.prepare(`SELECT m.id FROM personal_memories m JOIN personal_memory_hindsight h ON h.id=m.id
    WHERE m.username=? AND h.synced=1 AND h.version IS NOT NULL`);
  const operations = new Map<string, Promise<unknown>>();
  function inOrder<T>(owner: string, action: () => Promise<T>) {
    const before = operations.get(owner) ?? Promise.resolve();
    const next = before.then(action, action);
    operations.set(owner, next);
    return next.finally(() => { if (operations.get(owner) === next) operations.delete(owner); });
  }
  function requireBackend() {
    if (!backend) throw Object.assign(new Error('记忆服务暂不可用，请稍后重试。'), { status: 503 });
    return backend;
  }
  async function write(owner: string, id: string, force = false) {
    const memory = requireBackend();
    const row = rowById.get(owner, id) as Entry | undefined;
    const previous = receipt.get(owner, id) as Receipt | undefined;
    const version = row ? versionOf(row) : null;
    if (!force && previous?.version === version && previous.synced) return false;
    mark.run(id, owner, version, 0);
    try {
      const bank = memory.bank('personal', owner);
      if (row && version) await memory.retain(bank, id, row.text, version);
      else await memory.forget(bank, id);
    } catch (cause) {
      throw Object.assign(new Error('记忆同步暂未完成，请稍后重试。', { cause }), { status: 503 });
    }
    mark.run(id, owner, version, 1);
    return true;
  }
  async function sync({ force = false } = {}) {
    requireBackend();
    let changed = 0;
    for (const row of all.all() as {username: string; id: string}[]) {
      if (await inOrder(row.username, () => write(row.username, row.id, force))) changed++;
    }
    return changed;
  }
  async function select(owner: string, query: string) {
    if (!backend || !query) return [];
    const ids = (byOwner.all(owner) as {id: string}[]).map(row => row.id);
    if (!ids.length) return [];
    const progress = currentAssistantUsage()?.status('正在查找和这次问题有关的个人偏好', true);
    const hits = await backend.recall(backend.bank('personal', owner), query, ids).catch(() => null);
    if (!hits) {
      currentAssistantUsage()?.recordStep('个人偏好暂未取回', { source: '你的个人记忆', action: '按本轮问题查找已同步的偏好', result: '未收到检索结果，本次未带入个人偏好。' }, progress);
      return [];
    }
    const selected = new Map<string, Entry>();
    for (const hit of hits) {
      const row = rowById.get(owner, hit.id) as Entry | undefined;
      const state = receipt.get(owner, hit.id) as Receipt | undefined;
      if (row && state?.synced && state.version === hit.version && versionOf(row) === hit.version)
        selected.set(row.id, row);
    }
    const matches = [...selected.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
    currentAssistantUsage()?.recordStep('已核对本轮可用的个人偏好', { source: '你的个人记忆',
      action: '按本轮问题检索，再与已保存的版本核对，优先选取最近更新的偏好。',
      result: matches.length ? `选出 ${matches.length} 条仍然有效的偏好，供本轮使用。` : '未找到与本轮问题相符且仍有效的偏好。' }, progress);
    return matches;
  }
  const state = (owner: string, id: string) => receipt.get(owner, id) as Receipt | undefined;
  return { inOrder, requireBackend, write, sync, select, state };
}
