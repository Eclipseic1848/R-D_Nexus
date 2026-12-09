import { SkillHubError } from './skillhub.ts';

export type SkillHubRole = 'maintainer' | 'reviewer';
export type SkillHubSessionRequest = (role: SkillHubRole, path: string, method?: string, body?: object | FormData) => Promise<unknown>;

type Credentials = { username: string; password: string };
type SessionCookies = { SESSION?: string; 'XSRF-TOKEN'?: string };
const providersPath = '/api/v1/auth/providers';
const loginPath = '/api/v1/auth/local/login';
const apiPath = /^\/api\/(?:v1|web)\//u;
const reviewFile = /^\/api\/web\/reviews\/[1-9]\d*\/file$/u;

function receiveCookies(cookies: SessionCookies, headers: Headers) {
  for (const header of headers.getSetCookie()) {
    const match = /^(SESSION|XSRF-TOKEN)=([A-Za-z0-9._%+/=-]*)(?:;|$)/u.exec(header);
    if (!match) continue;
    const name = match[1] as keyof SessionCookies;
    if (!match[2] || /;\s*max-age=0\s*(?:;|$)/iu.test(header)) delete cookies[name];
    else cookies[name] = match[2];
  }
}

function requestHeaders(cookies: SessionCookies, method: string) {
  const headers = new Headers();
  const pairs = Object.entries(cookies).map(([name, value]) => `${name}=${value}`);
  if (pairs.length) headers.set('Cookie', pairs.join('; '));
  if (method !== 'GET' && method !== 'HEAD') {
    let token: string;
    try { token = decodeURIComponent(cookies['XSRF-TOKEN'] ?? ''); }
    catch { throw new SkillHubError(502); }
    if (!token || /[^\x21-\x7e]/u.test(token)) throw new SkillHubError(502);
    headers.set('X-XSRF-TOKEN', token);
  }
  return headers;
}

export function createSkillHubSession(baseUrl: string, accounts: Record<SkillHubRole, Credentials>, fetcher: typeof fetch = fetch): SkillHubSessionRequest {
  const base = URL.parse(baseUrl);
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new Error('请配置 SkillHub 服务地址');
  }
  const origin = base.origin;
  const sessions = new Map<SkillHubRole, Promise<SessionCookies>>();

  async function request(url: URL, method: string, cookies: SessionCookies, body?: object | FormData): Promise<unknown> {
    const headers = requestHeaders(cookies, method);
    const form = body instanceof FormData;
    if (body !== undefined && !form) headers.set('Content-Type', 'application/json');
    const response = await fetcher(url, { method, headers, body: form ? body : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => { throw new SkillHubError(503); });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new SkillHubError(response.status);
    }
    if (method === 'GET' && reviewFile.test(url.pathname) && url.search === '?path=SKILL.md') {
      if (response.headers.get('Content-Type')?.split(';')[0] !== 'application/octet-stream') {
        await response.body?.cancel().catch(() => {});
        throw new SkillHubError(502);
      }
      try {
        const bytes = await response.arrayBuffer();
        if (!bytes.byteLength || bytes.byteLength > 1024 * 1024) throw new SkillHubError(502);
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch { throw new SkillHubError(502); }
    }
    const result: unknown = await response.json().catch(() => { throw new SkillHubError(502); });
    if (!result || typeof result !== 'object' || !('code' in result) || result.code !== 0 || !('data' in result)) {
      throw new SkillHubError(502);
    }
    receiveCookies(cookies, response.headers);
    return result.data;
  }

  async function login({ username, password }: Credentials): Promise<SessionCookies> {
    const cookies: SessionCookies = {};
    await request(new URL(providersPath, origin), 'GET', cookies);
    const user = await request(new URL(loginPath, origin), 'POST', cookies, { username, password });
    if (!user || typeof user !== 'object' || !('userId' in user) || typeof user.userId !== 'string' || !user.userId || !cookies.SESSION) {
      throw new SkillHubError(502);
    }
    if (!cookies['XSRF-TOKEN']) await request(new URL(providersPath, origin), 'GET', cookies);
    if (!cookies.SESSION || !cookies['XSRF-TOKEN']) throw new SkillHubError(502);
    return cookies;
  }

  function sessionFor(role: SkillHubRole) {
    const cached = sessions.get(role);
    if (cached) return cached;
    const pending = login(accounts[role]).catch(error => {
      sessions.delete(role);
      throw error;
    });
    sessions.set(role, pending);
    return pending;
  }

  return async (role, path, method = 'GET', body) => {
    const url = URL.parse(path, origin);
    if (!apiPath.test(path) || url?.origin !== origin || !apiPath.test(url.pathname) || url.hash
        || url.pathname !== path.split('?')[0] || /%2f|%5c/iu.test(url.pathname)) throw new SkillHubError(400);
    const verb = method.toUpperCase();
    // 写入结果不明确时，由业务入口重新查询状态后再提交。
    for (let retry = verb === 'GET'; ; retry = false) {
      const pending = sessionFor(role);
      const cookies = await pending;
      try { return await request(url, verb, cookies, body); }
      catch (error) {
        if (!(error instanceof SkillHubError) || error.status !== 401) throw error;
        if (sessions.get(role) === pending) sessions.delete(role);
        if (!retry) throw error;
      }
    }
  };
}
