import type { DatabaseSync } from 'node:sqlite';
import type { MemoryBackend } from './hindsight-memory.ts';
import { ordinaryKnowledgeSources } from '../knowledge/knowledge-library.ts';
import { recordPassages } from '../knowledge/knowledge-search.mjs';

type Row = Parameters<typeof ordinaryKnowledgeSources>[0][number];
type Projection = { bank: string; id: string; version: string; state: number };

export function createSharedMemory(store: { db: DatabaseSync; records(): Row[] }, backend: MemoryBackend) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS shared_memory_projection (
    bank TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL, state INTEGER NOT NULL,
    PRIMARY KEY (bank,id)
  )`);
  const projections = store.db.prepare('SELECT bank,id,version,state FROM shared_memory_projection');
  const mark = store.db.prepare(`INSERT INTO shared_memory_projection VALUES (?,?,?,?)
    ON CONFLICT(bank,id) DO UPDATE SET version=excluded.version,state=excluded.state`);
  const active = (all: Row[]) => new Map(ordinaryKnowledgeSources(all)
    .filter(row => row.knowledgeLibrary).map(row => [row.id, row]));
  const bankOf = (row: Row) => {
    const publication = row.knowledgeLibrary!;
    return backend.bank('shared', publication.scope + ':' + publication.organizationId);
  };
  let queued = Promise.resolve<unknown>(undefined);
  function sync({ force = false } = {}) {
    const operation = queued.catch(() => {}).then(async () => {
      const all = store.records(), current = active(all);
      const known = new Map((projections.all() as Projection[]).map(row => [row.id, row]));
      if (force) for (const row of all) {
        const status = row.knowledgeLibrary?.status;
        if (!known.has(row.id) && (status === 'published' || status === 'withdrawn'))
          known.set(row.id, { bank: bankOf(row), id: row.id, version: String(row.version), state: 0 });
      }
      let changed = 0, pending = 0;
      for (const row of known.values()) {
        if (current.has(row.id) || (row.state === -1 && !force)) continue;
        mark.run(row.bank, row.id, row.version, 0);
        try {
          await backend.forget(row.bank, row.id);
          mark.run(row.bank, row.id, row.version, -1);
          changed++;
        } catch { pending++; }
      }
      for (const row of current.values()) {
        const bank = bankOf(row), version = String(row.version), previous = known.get(row.id);
        if (!force && previous?.state === 1 && previous.version === version) continue;
        const text = [row.data.nameZh, row.data.answerText].filter(value => typeof value === 'string').join('\n\n');
        mark.run(bank, row.id, version, 0);
        try {
          await backend.retain(bank, row.id, text, version);
          mark.run(bank, row.id, version, 1);
          changed++;
        } catch { pending++; }
      }
      return { changed, pending };
    });
    queued = operation;
    return operation;
  }
  function visible(currentSources: (records: Row[]) => Row[]) {
    const records = store.records(), latest = active(records);
    return new Map(currentSources(records).flatMap(row => {
      const current = latest.get(row.id);
      return current?.version === row.version ? [[row.id, current] as const] : [];
    }));
  }
  async function search(query: string, currentSources: (records: Row[]) => Row[], cache = new Map<string, ReturnType<MemoryBackend['recall']>>()) {
    if (!query.trim()) return [];
    const banks = new Map<string, string[]>();
    for (const row of visible(currentSources).values()) {
      const bank = bankOf(row);
      const ids = banks.get(bank) ?? [];
      ids.push(row.id);
      banks.set(bank, ids);
    }
    const recalled = await Promise.all([...banks].map(async ([bank, ids]) => {
      const key = JSON.stringify([bank, query, ids.sort()]);
      if (!cache.has(key)) cache.set(key, backend.recall(bank, query, ids).catch(() => []));
      return { ids: new Set(ids), hits: await cache.get(key)! };
    }));
    const latest = visible(currentSources), seen = new Set<string>();
    return recalled.flatMap(({ ids, hits }) => hits.flatMap(hit => {
      const item = ids.has(hit.id) && latest.get(hit.id);
      if (!item || hit.version !== String(item.version) || seen.has(hit.id)) return [];
      const parts = recordPassages(item);
      const part = parts.find(part => hit.text.includes(part.text)) || parts[0];
      if (!part) return [];
      seen.add(hit.id);
      return [{ item, location: part.location, snippet: part.text.slice(0, 500) }];
    })).slice(0, 5);
  }
  return { sync, search };
}
