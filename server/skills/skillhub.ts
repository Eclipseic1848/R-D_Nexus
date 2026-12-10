export type SkillHubSkill = {
  id: number;
  namespace: string;
  slug: string;
  displayName: string;
  summary: string;
  version: string;
  versionId: number;
  canManageLifecycle?: boolean;
  visibility?: string;
  ownerDisplayName?: string;
};

export class SkillHubError extends Error {
  status: number;

  constructor(status: number) {
    super(`SkillHub 请求失败（${status}）`);
    this.status = status;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function segment(value: string) {
  if (!value || value === '.' || value === '..' || /[/\\]/u.test(value)) throw new SkillHubError(400);
  return encodeURIComponent(value);
}

function published(value: unknown, detail: boolean): SkillHubSkill | null {
  if (!record(value) || typeof value.status !== 'string' || (detail && typeof value.hidden !== 'boolean')) {
    throw new SkillHubError(502);
  }
  const version = value.publishedVersion;
  if (value.status !== 'ACTIVE' || value.hidden === true || version == null) return null;
  if (!record(version) || typeof version.status !== 'string') throw new SkillHubError(502);
  if (version.status !== 'PUBLISHED') return null;
  if (typeof version.version !== 'string' || !version.version || !validId(version.id) || !validId(value.id)
      || typeof value.slug !== 'string' || !value.slug
      || typeof value.namespace !== 'string' || !value.namespace || typeof value.displayName !== 'string'
      || (value.summary != null && typeof value.summary !== 'string')) throw new SkillHubError(502);
  return {
    id: value.id, namespace: value.namespace, slug: value.slug, displayName: value.displayName,
    summary: value.summary ?? '', version: version.version, versionId: version.id,
    ...(detail && typeof value.canManageLifecycle === 'boolean' && { canManageLifecycle: value.canManageLifecycle }),
    ...(typeof value.visibility === 'string' && { visibility: value.visibility }),
    ...(typeof value.ownerDisplayName === 'string' && { ownerDisplayName: value.ownerDisplayName }),
  };
}

export function createSkillHubClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  const base = URL.parse(baseUrl);
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('请配置 SkillHub 服务地址');
  }
  const root = base.href.replace(/\/$/u, '');

  async function request(path: string, token: string, method = 'GET') {
    if (!token?.trim() || /[\r\n]/u.test(token)) throw new SkillHubError(401);
    const response = await fetcher(root + path, {
      method, headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(8_000),
    }).catch(() => { throw new SkillHubError(503); });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SkillHubError(response.status);
    }
    return response;
  }

  async function json(path: string, token: string, method?: string): Promise<unknown> {
    const response = await request(path, token, method);
    const result: unknown = await response.json().catch(() => { throw new SkillHubError(502); });
    if (!record(result) || result.code !== 0 || !('data' in result)) throw new SkillHubError(502);
    return result.data;
  }

  function skillPath(namespace: string, slug: string) {
    return '/api/v1/skills/' + segment(namespace) + '/' + segment(slug);
  }

  async function get(namespace: string, slug: string, token: string, skillId?: number) {
    try {
      const path = skillPath(namespace, slug) + (skillId === undefined ? '' : `?skillId=${skillId}`);
      const skill = published(await json(path, token), true);
      return skill && (skillId === undefined || skill.id === skillId) ? skill : null;
    } catch (error) {
      // 上游 v0.2.30 对普通员工隐藏技能时，详情与不存在的技能一样返回 400。
      if (error instanceof SkillHubError && [400, 404].includes(error.status)) return null;
      throw error;
    }
  }

  async function searchPage(query: string, token: string, namespace?: string, size = 20, page = 0) {
    const data = await json('/api/web/skills?' + new URLSearchParams({ q: query, size: String(size), page: String(page),
      ...(namespace && { namespace }) }), token);
    if (!record(data) || !Array.isArray(data.items)) throw new SkillHubError(502);
    return { skills: data.items.map(item => published(item, false)).filter(item => item !== null),
      more: typeof data.total === 'number' && data.total > (page + 1) * size };
  }

  return {
    async whoami(token: string) {
      const user = await json('/api/cli/v1/auth/whoami', token);
      if (!record(user) || typeof user.handle !== 'string' || !user.handle || typeof user.displayName !== 'string') {
        throw new SkillHubError(502);
      }
      return { userId: user.handle, displayName: user.displayName,
        ...(Array.isArray(user.capabilities) && { canImport: user.capabilities.includes('skill:submit') }) };
    },
    async manages(namespace: string, token: string) {
      const rows = await json('/api/v1/me/namespaces', token);
      return Array.isArray(rows) && rows.some(row => record(row) && row.slug === namespace && row.status === 'ACTIVE'
        && ['OWNER', 'ADMIN'].includes(String(row.currentUserRole)));
    },
    async star(id: number, token: string, method: 'GET' | 'PUT' | 'DELETE' = 'GET') {
      if (!validId(id)) throw new SkillHubError(400);
      const data = await json('/api/v1/skills/' + id + '/star', token, method);
      if (typeof data !== 'boolean') throw new SkillHubError(502);
      return data;
    },
    async search(query: string, token: string, namespace?: string, size = 20): Promise<SkillHubSkill[]> {
      return (await searchPage(query, token, namespace, size)).skills;
    },
    searchPage,
    get,
    async loadPublished(namespace: string, slug: string, token: string, skillId?: number, mayRead?: (skill: SkillHubSkill) => boolean) {
      const skill = await get(namespace, slug, token, skillId);
      if (!skill || (mayRead && !mayRead(skill))) return null;
      const path = skillPath(namespace, slug) + '/versions/' + segment(skill.version) + '/file?'
        + new URLSearchParams({ path: 'SKILL.md', skillId: String(skill.id) });
      try {
        const response = await request(path, token);
        if (response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') {
          await response.body?.cancel();
          throw new SkillHubError(502);
        }
        const markdown = await response.text().catch(() => { throw new SkillHubError(502); });
        if (!markdown.trim()) throw new SkillHubError(502);
        return { ...skill, markdown };
      } catch (error) {
        if (error instanceof SkillHubError && error.status === 404) return null;
        throw error;
      }
    },
  };
}
