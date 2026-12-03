import { createHash } from 'node:crypto';
import { HindsightClient, HindsightError } from '@vectorize-io/hindsight-client';

export type MemoryHit = { id: string; version: string; text: string };
export type MemoryBackend = {
  bank(kind: string, scope: string): string;
  retain(bank: string, id: string, text: string, version: string): Promise<void>;
  forget(bank: string, id: string): Promise<void>;
  recall(bank: string, query: string, documentIds?: string[]): Promise<MemoryHit[]>;
};

export function createHindsightMemory(env = process.env): MemoryBackend | undefined {
  const baseUrl = env.RD_NEXUS_HINDSIGHT_URL?.trim();
  if (!baseUrl) return;
  const namespace = env.RD_NEXUS_HINDSIGHT_NAMESPACE?.trim();
  if (!namespace) throw new Error('请配置研枢 Hindsight 记忆库命名空间');
  const apiKey = env.RD_NEXUS_HINDSIGHT_API_KEY?.trim();
  const client = new HindsightClient({ baseUrl, apiKey, maxAttempts: 1 });
  const banks = new Map<string, Promise<unknown>>();
  const tag = (id: string) => 'rd-document:' + id;
  const missing = (error: unknown) => error instanceof HindsightError && error.statusCode === 404;
  return {
    bank: (kind, scope) => 'rd-nexus-' + kind + '-' +
      createHash('sha256').update(JSON.stringify([namespace, scope]), 'utf8').digest('hex').slice(0, 32),
    async retain(bank, id, text, version) {
      if (!banks.has(bank)) banks.set(bank, client.createBank(bank, {
        retainExtractionMode: 'chunks', enableObservations: false, signal: AbortSignal.timeout(10_000),
      }).catch(error => { banks.delete(bank); throw error; }));
      await banks.get(bank);
      const result = await client.retain(bank, text, { documentId: id, metadata: { version },
        tags: [tag(id)], async: false, signal: AbortSignal.timeout(20_000) });
      if (!result.success || result.async || result.items_count < 1) throw new Error('Hindsight 未确认写入记忆');
    },
    async forget(bank, id) {
      try {
        await client.deleteDocument(bank, id, { signal: AbortSignal.timeout(10_000) });
      } catch (error) {
        if (await client.getDocument(bank, id, { signal: AbortSignal.timeout(5000) })) throw error;
      }
    },
    async recall(bank, query, documentIds) {
      if (documentIds?.length === 0) return [];
      try {
        const { results } = await client.recall(bank, query, {
          types: ['world', 'experience'], maxTokens: 700, budget: 'low',
          ...(documentIds && { tags: documentIds.map(tag), tagsMatch: 'any_strict' }),
          signal: AbortSignal.timeout(3000),
        });
        return results.flatMap(result => result.document_id && result.metadata?.version
          ? [{ id: result.document_id, version: result.metadata.version, text: result.text }] : []);
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
  };
}
