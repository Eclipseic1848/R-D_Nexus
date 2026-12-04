export type WeKnoraDocument = { id: string; status: string; message?: string };
export type WeKnoraHit = {
  id: string;
  documentId: string;
  content: string;
  locations: { label: string; page?: number; quote?: string }[];
};
export type WeKnoraClient = {
  upload(name: string, content: Uint8Array, metadata?: Record<string, string>): Promise<WeKnoraDocument>;
  document(id: string): Promise<WeKnoraDocument>;
  reparse(id: string): Promise<void>;
  search(query: string, ids: string[]): Promise<WeKnoraHit[]>;
  chunks?(id: string): Promise<{ text: string; location: string }[]>;
  remove(id: string): Promise<void>;
};

type SourceLocator = { page?: number; block?: number; quote?: string };
type SearchResult = { id: string; knowledge_id: string; content: string; source_locators?: SourceLocator[] };
type Chunk = { content: string; start_at?: number; end_at?: number; source_locators?: SourceLocator[] };
type Knowledge = { id: string; parse_status: string; error_message?: string };
type Envelope<T> = { success?: boolean; code?: string; data?: T };

export class WeKnoraError extends Error {
  status: number;

  constructor(status: number) {
    super(status ? `WeKnora 请求失败（${status}）` : 'WeKnora 服务暂不可用');
    this.status = status;
  }
}

function documentState(result: Knowledge): WeKnoraDocument {
  if (!result?.id || typeof result.parse_status !== 'string') throw new WeKnoraError(502);
  return { id: result.id, status: result.parse_status, message: result.error_message };
}

export function createWeKnoraClient(env = process.env): WeKnoraClient | undefined {
  const service = env.RD_NEXUS_WEKNORA_URL?.trim();
  if (!service) return;
  const base = URL.parse(service);
  const apiKey = env.RD_NEXUS_WEKNORA_API_KEY?.trim();
  const library = env.RD_NEXUS_WEKNORA_LIBRARY_ID?.trim();
  const rerankModel = env.RD_NEXUS_WEKNORA_RERANK_MODEL_ID?.trim();
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash
      || base.pathname !== '/' || !apiKey || !library) {
    throw new Error('请配置 WeKnora 服务地址、知识库 ID 和服务密钥');
  }
  const libraryPath = '/knowledge-bases/' + encodeURIComponent(library);
  const knowledgePath = (id: string) => '/knowledge/' + encodeURIComponent(id);
  const json = (input: object) => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });

  async function request<T>(path: string, init: RequestInit = {}, timeout = 8_000, allowDuplicate = false): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('X-API-Key', apiKey!);
    const response = await fetch(new URL('/api/v1' + path, base!), {
      ...init, headers, redirect: 'error', signal: AbortSignal.timeout(timeout),
    }).catch(() => { throw new WeKnoraError(0); });
    const result = await response.json().catch(() => ({})) as Envelope<T>;
    if (allowDuplicate && response.status === 409 && result?.code === 'duplicate_file' && result.data) return result.data;
    if (!response.ok || result?.success !== true) throw new WeKnoraError(response.ok ? 502 : response.status);
    return result.data as T;
  }

  return {
    async upload(name, content, metadata) {
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(content)]), name);
      if (metadata) form.set('metadata', JSON.stringify(metadata));
      return documentState(await request(libraryPath + '/knowledge/file', { method: 'POST', body: form }, 45_000, true));
    },
    async document(id) {
      return documentState(await request(knowledgePath(id)));
    },
    async reparse(id) {
      await request(knowledgePath(id) + '/reparse', { method: 'POST' });
    },
    async search(query, ids) {
      const allowed = new Set(ids);
      if (!query.trim() || !allowed.size) return [];
      const result = await request<SearchResult[]>(libraryPath + '/hybrid-search', {
        method: 'POST', ...json({ query_text: query, knowledge_ids: [...allowed], match_count: 12,
          ...(rerankModel && { rerank: { enabled: true, model_id: rerankModel } }) }),
      }, 25_000);
      if (!Array.isArray(result)) throw new WeKnoraError(502);
      return result.flatMap(hit => {
        if (!hit?.id || !allowed.has(hit.knowledge_id) || !hit.content?.trim()) return [];
        const locations = (hit.source_locators ?? []).flatMap(locator => {
          const page = locator.page && Number.isInteger(locator.page) && locator.page > 0 ? locator.page : undefined;
          const block = locator.block && Number.isInteger(locator.block) && locator.block > 0 ? locator.block : undefined;
          const label = page ? `第 ${page} 页` : block ? `正文第 ${block} 块` : '';
          return label ? [{ label, page, quote: locator.quote }] : [];
        });
        return [{ id: hit.id, documentId: hit.knowledge_id, content: hit.content, locations }];
      });
    },
    async chunks(id) {
      const parts = [];
      let end = 0, length = 0;
      for (let page = 1; length < 48_000; page++) {
        const chunks = await request<Chunk[]>('/chunks/' + encodeURIComponent(id) + '?' + new URLSearchParams({
          page: String(page), page_size: '50', chunk_type: 'text',
        }));
        if (!Array.isArray(chunks)) throw new WeKnoraError(502);
        for (const chunk of chunks) {
          if (!chunk.content?.trim()) continue;
          const start = Number.isInteger(chunk.start_at) ? chunk.start_at! : end;
          const overlap = Math.max(0, end - start);
          const text = Array.from(chunk.content).slice(overlap).join('').trim();
          const location = chunk.source_locators?.[0];
          end = Math.max(end, Number.isInteger(chunk.end_at) ? chunk.end_at! : start + Array.from(chunk.content).length);
          if (text) {
            parts.push({ text, location: location?.page ? `第 ${location.page} 页` : location?.block ? `正文第 ${location.block} 块` : '' });
            length += text.length;
          }
        }
        if (chunks.length < 50) break;
      }
      return parts;
    },
    async remove(id) {
      try {
        await request(knowledgePath(id), { method: 'DELETE' });
      } catch (error) {
        if (!(error instanceof WeKnoraError) || error.status !== 404) throw error;
      }
    },
  };
}
