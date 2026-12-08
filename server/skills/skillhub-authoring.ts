import { createHash } from 'node:crypto';
import { prepareSkillHubPackage } from './skillhub-import.ts';
import { SkillHubError } from './skillhub.ts';

type DraftInput = {
  userId: string; namespace: string; markdown: string; source: string;
  license?: string; displayName?: string; expectedRevision?: number;
};
type SessionCookies = { cookie?: string; csrfToken?: string };
type Draft = { id: number; revision: number; name: string; requirement: string };
type Scope = { userId: string; namespace: string };
type Request = (path: string, method?: string, body?: object) => Promise<unknown>;
const draftsPath = '/authoring/drafts';

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function draftOf(value: unknown, name: string): Draft {
  if (!record(value) || !validId(value.id) || !validId(value.revision) || value.name !== name
      || typeof value.requirement !== 'string') throw new SkillHubError(502);
  return { id: value.id, revision: value.revision, name, requirement: value.requirement };
}

function draftName(namespace: string, source: string) {
  return 'rd-import-' + createHash('sha256').update(JSON.stringify([namespace, source]), 'utf8').digest('hex');
}

function parseOrigin(requirement: string) {
  let origin: unknown;
  try { origin = JSON.parse(requirement); } catch { return null; }
  return record(origin) ? origin : null;
}

function sessionHeaders({ cookie, csrfToken }: SessionCookies, writing: boolean): Record<string, string> {
  const allowed = new Map<string, string>();
  for (const field of (cookie ?? '').split(';')) {
    const match = /^(SESSION|XSRF-TOKEN)=([A-Za-z0-9._%+/=-]+)$/u.exec(field.trim());
    if (match) {
      if (allowed.has(match[1])) fail(401, '请重新登录 SkillHub');
      allowed.set(match[1], match[2]);
    }
  }
  const session = allowed.get('SESSION'), csrf = allowed.get('XSRF-TOKEN');
  if (!session) fail(401, '请先在此浏览器登录 SkillHub');
  if (!writing) return { Cookie: `SESSION=${session}` };
  if (!csrf) fail(401, '请先在此浏览器登录 SkillHub 后保存草稿');
  let decoded: string;
  try { decoded = decodeURIComponent(csrf); }
  catch { fail(403, '请刷新 SkillHub 登录页面后再保存草稿'); }
  if (!csrfToken || csrfToken !== decoded || /[^\x21-\x7e]/u.test(csrfToken)) {
    fail(403, '请刷新页面后再保存 SkillHub 草稿');
  }
  return { Cookie: `SESSION=${session}; XSRF-TOKEN=${csrf}`, 'X-XSRF-TOKEN': csrfToken };
}

export function createSkillHubAuthoring(baseUrl: string, fetcher: typeof fetch = fetch) {
  const base = URL.parse(baseUrl);
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('请配置 SkillHub 服务地址');
  }
  const root = base.href.replace(/\/$/u, '') + '/api/v1';
  async function openSession(userId: string, cookies: SessionCookies, writing: boolean): Promise<Request> {
    const headers = sessionHeaders(cookies, writing);
    async function request(path: string, method = 'GET', body?: object): Promise<unknown> {
      const response = await fetcher(root + path, {
        method, headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
        body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(10_000),
      }).catch(() => { throw new SkillHubError(503); });
      if (!response.ok) {
        await response.body?.cancel();
        throw new SkillHubError(response.status);
      }
      const result: unknown = await response.json().catch(() => { throw new SkillHubError(502); });
      if (!record(result) || result.code !== 0 || !('data' in result)) throw new SkillHubError(502);
      return result.data;
    }
    const me = await request('/auth/me');
    if (!record(me) || typeof me.userId !== 'string') throw new SkillHubError(502);
    if (me.userId !== userId) fail(403, '请使用已关联的 SkillHub 账号登录');
    return request;
  }

  async function namespaceId(request: Request, namespace: string) {
    if (typeof namespace !== 'string' || !namespace.trim() || namespace === '.' || namespace === '..') fail(400, '请填写技能空间');
    const space = await request('/namespaces/' + encodeURIComponent(namespace));
    if (!record(space) || space.slug !== namespace || !validId(space.id)) throw new SkillHubError(502);
    return space.id;
  }

  async function ownedDrafts(request: Request, namespace: string) {
    const spaceId = await namespaceId(request, namespace);
    const rows = await request(draftsPath);
    if (!Array.isArray(rows)) throw new SkillHubError(502);
    return rows.flatMap(row => {
      if (!record(row) || row.namespaceId !== spaceId || typeof row.requirement !== 'string') return [];
      const origin = parseOrigin(row.requirement);
      if (!origin || origin.from !== 'rd-nexus' || origin.namespace !== namespace
          || typeof origin.source !== 'string' || !origin.source.trim() || typeof origin.skillName !== 'string'
          || !origin.skillName.trim() || row.name !== draftName(namespace, origin.source)) return [];
      const { id, revision } = draftOf(row, row.name);
      return [{ id, revision, namespace, source: origin.source, skillName: origin.skillName,
        displayName: typeof origin.displayName === 'string' && origin.displayName ? origin.displayName : origin.skillName,
        license: typeof origin.license === 'string' ? origin.license : '' }];
    });
  }

  return {
    async listStarred({ userId, namespace }: Scope, cookies: SessionCookies) {
      if (!namespace?.trim()) fail(400, '请填写技能空间');
      const request = await openSession(userId, cookies, false);
      const stars = new Map<number, { id: number; namespace: string; slug: string }>();
      for (let page = 0; ; page++) {
        const data = await request(`/me/stars?page=${page}&size=100`);
        if (!record(data) || !Array.isArray(data.items) || data.page !== page || !validId(data.size)
            || typeof data.total !== 'number' || !Number.isSafeInteger(data.total) || data.total < 0) throw new SkillHubError(502);
        for (const item of data.items) {
          if (!record(item) || !validId(item.id) || typeof item.namespace !== 'string'
              || typeof item.slug !== 'string' || !item.slug) throw new SkillHubError(502);
          if (item.namespace === namespace) stars.set(item.id, { id: item.id, namespace, slug: item.slug });
        }
        if ((page + 1) * data.size >= data.total) return [...stars.values()];
      }
    },
    async list({ userId, namespace }: Scope, cookies: SessionCookies) {
      return ownedDrafts(await openSession(userId, cookies, false), namespace);
    },
    async read({ userId, namespace, id }: Scope & { id: number }, cookies: SessionCookies) {
      if (!validId(id)) fail(400, '草稿编号无效');
      const request = await openSession(userId, cookies, false);
      const draft = (await ownedDrafts(request, namespace)).find(row => row.id === id);
      if (!draft) fail(404, '当前空间找不到此草稿');
      const path = draftsPath + '/' + id;
      const file = await request(path + '/files/content?path=SKILL.md');
      if (!record(file) || file.path !== 'SKILL.md' || file.encoding !== 'text' || typeof file.content !== 'string'
          || file.sha256 !== createHash('sha256').update(file.content, 'utf8').digest('hex')) throw new SkillHubError(502);
      const latest = draftOf(await request(path), draftName(namespace, draft.source));
      if (latest.id !== id || latest.revision !== draft.revision) fail(409, '草稿已被修改，请重新打开');
      return { ...draft, markdown: file.content };
    },
    async save(input: DraftInput, cookies: SessionCookies) {
      const namespace = typeof input.namespace === 'string' ? input.namespace.trim() : '';
      const source = typeof input.source === 'string' ? input.source.trim() : '';
      if (!input.userId || !namespace || !source) fail(400, '请填写技能空间和原始来源');
      if (typeof input.markdown !== 'string') fail(400, '请填写 SKILL.md 正文');
      if ((input.license !== undefined && typeof input.license !== 'string')
          || (input.displayName !== undefined && typeof input.displayName !== 'string')) fail(400, '中文名和许可须为文本');
      if (input.expectedRevision !== undefined && !validId(input.expectedRevision)) fail(400, '草稿修订号无效');
      const { name: skillName } = prepareSkillHubPackage(input.markdown);
      const name = draftName(namespace, source);
      const identity = { from: 'rd-nexus', namespace, source };
      const requirement = JSON.stringify({ ...identity, skillName, displayName: input.displayName, license: input.license });
      if (requirement.length > 8000) fail(400, '来源、中文名及许可说明合计超过 SkillHub 草稿的长度限制');

      const request = await openSession(input.userId, cookies, true);
      const spaceId = await namespaceId(request, namespace);
      async function findDraft() {
        const list = await request(draftsPath);
        if (!Array.isArray(list)) throw new SkillHubError(502);
        const found = list.find(item => record(item) && item.namespaceId === spaceId && item.name === name);
        return found ? draftOf(found, name) : null;
      }
      let draft = await findDraft();
      if (!draft) {
        if (input.expectedRevision !== undefined) fail(409, '此草稿已删除，请重新导入');
        try {
          draft = draftOf(await request(draftsPath, 'POST', { namespaceSlug: namespace, name, requirement }), name);
        } catch (error) {
          if (!(error instanceof SkillHubError) || ![409, 503].includes(error.status)) throw error;
          draft = await findDraft();
          if (!draft) throw error;
        }
      }
      const origin = parseOrigin(draft.requirement);
      if (!origin || origin.from !== identity.from || origin.namespace !== namespace || origin.source !== source) {
        fail(409, '该草稿已存在，原始来源与此次导入不一致');
      }
      if ((input.license !== undefined && input.license !== (origin.license ?? ''))
          || (input.displayName !== undefined && input.displayName !== origin.displayName
            && (origin.displayName || input.displayName !== origin.skillName))) {
        fail(409, 'SkillHub 已保存此来源的草稿，中文名和许可沿用建稿记录。本次正文尚未保存');
      }
      const filePath = draftsPath + '/' + draft.id + '/files';
      const hash = createHash('sha256').update(input.markdown, 'utf8').digest('hex');
      try {
        const result = await request(filePath, 'PUT', {
          path: 'SKILL.md', content: input.markdown, contentType: 'text/markdown', encoding: 'text',
          expectedRevision: input.expectedRevision ?? draft.revision,
        });
        if (!record(result) || typeof result.revisionAdvanced !== 'boolean') throw new SkillHubError(502);
        const saved = draftOf(result.draft, name);
        if (saved.id !== draft.id || !record(result.file) || result.file.path !== 'SKILL.md'
            || result.file.sha256 !== hash) throw new SkillHubError(502);
        return { id: saved.id, revision: saved.revision, name, changed: result.revisionAdvanced };
      } catch (error) {
        if (!(error instanceof SkillHubError) || ![409, 503].includes(error.status)) throw error;
        const latest = draftOf(await request(draftsPath + '/' + draft.id), name);
        const file = await request(filePath + '/content?path=SKILL.md');
        if (latest.id === draft.id && record(file) && file.path === 'SKILL.md' && file.sha256 === hash) {
          const verified = draftOf(await request(draftsPath + '/' + draft.id), name);
          if (verified.id === latest.id && verified.revision === latest.revision) {
            return { id: draft.id, revision: latest.revision, name, changed: false };
          }
          fail(409, '草稿已被修改，请重新打开后核对本次内容');
        }
        if (error.status === 409) fail(409, '草稿已被修改，请重新打开后核对本次内容');
        throw error;
      }
    },
  };
}
