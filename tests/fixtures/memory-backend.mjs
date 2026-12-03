import { createHindsightMemory } from '../../server/hindsight-memory.ts';

export function memoryTestBackend() {
  const live = createHindsightMemory();
  if (live) return live;
  const banks = new Map();
  return {
    bank: (kind, owner) => JSON.stringify([kind, owner]),
    async retain(bank, id, text, version) {
      if (!banks.has(bank)) banks.set(bank, new Map());
      banks.get(bank).set(id, { id, text, version });
    },
    async forget(bank, id) { banks.get(bank)?.delete(id); },
    async recall(bank, query, ids) {
      return [...(banks.get(bank)?.values() ?? [])].filter(hit => !ids || ids.includes(hit.id));
    },
  };
}
