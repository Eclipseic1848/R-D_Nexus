import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillHubSession } from '../../server/skills/skillhub-session.ts';

const origin = 'http://skillhub.test';
const accounts = { maintainer: { username: 'maintenance-fixture', password: 'maintenance-fixture-password' },
  reviewer: { username: 'review-fixture', password: 'review-fixture-password' } };

function response(data, cookies = []) {
  const headers = new Headers();
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return Response.json({ code: 0, data }, { headers });
}

function skillhub(business, { expiresCsrf = false } = {}) {
  const logins = [], requests = [];
  const request = createSkillHubSession(origin, accounts, async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, origin);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    const cookie = init.headers.get('Cookie') ?? '';
    if (url.pathname === '/api/v1/auth/providers') {
      return response([], [cookie.includes('SESSION=') ? 'XSRF-TOKEN=after-login; Path=/' : 'XSRF-TOKEN=before%3Dlogin; Path=/']);
    }
    if (url.pathname === '/api/v1/auth/local/login') {
      const credentials = JSON.parse(init.body);
      assert.deepEqual(credentials, Object.values(accounts).find(value => value.username === credentials.username));
      assert.equal(init.headers.get('Content-Type'), 'application/json');
      assert.equal(cookie, 'XSRF-TOKEN=before%3Dlogin');
      assert.equal(init.headers.get('X-XSRF-TOKEN'), 'before=login');
      logins.push(credentials.username);
      return response({ userId: credentials.username }, [`SESSION=${credentials.username}-${logins.length}; HttpOnly; Path=/`,
        expiresCsrf ? 'XSRF-TOKEN=; Max-Age=0; Path=/' : 'XSRF-TOKEN=after-login; Path=/', 'IGNORED=foreign-cookie; Path=/']);
    }
    const entry = { url, cookie, ...init };
    requests.push(entry);
    return business(entry);
  });
  return { request, logins, requests };
}

test('按维护与审核账号缓存独立会话并合并并发登录，发送 JSON 和 multipart', async () => {
  const { request, logins, requests } = skillhub(({ cookie }) => response(cookie), { expiresCsrf: true });
  const form = new FormData();
  form.set('file', new Blob(['# 方法'], { type: 'text/markdown' }), 'SKILL.md');
  const [list, saved, uploaded] = await Promise.all([
    request('maintainer', '/api/v1/authoring/drafts?page=1'),
    request('maintainer', '/api/v1/authoring/drafts', 'POST', { name: '正式方法' }),
    request('reviewer', '/api/web/multipart', 'POST', form),
  ]);
  assert.deepEqual(logins.sort(), Object.values(accounts).map(value => value.username).sort());
  assert.equal(list, saved);
  assert.match(list, /SESSION=maintenance-fixture-\d; XSRF-TOKEN=after-login/u);
  assert.match(uploaded, /SESSION=review-fixture-\d; XSRF-TOKEN=after-login/u);
  assert.ok(!uploaded.includes('IGNORED'));
  const get = requests.find(item => item.method === 'GET');
  assert.equal(get.url.search, '?page=1');
  assert.equal(get.headers.get('X-XSRF-TOKEN'), null);
  const save = requests.find(item => item.method === 'POST' && item.url.pathname === '/api/v1/authoring/drafts');
  assert.deepEqual(JSON.parse(save.body), { name: '正式方法' });
  assert.equal(save.headers.get('X-XSRF-TOKEN'), 'after-login');
  const multipart = requests.find(item => item.url.pathname === '/api/web/multipart');
  assert.equal(multipart.headers.get('Content-Type'), null);
  assert.equal(multipart.body.get('file').name, 'SKILL.md');
});

test('只在明确的 HTTP 401 恢复会话，失败的写入不会重放', async () => {
  const { request, logins, requests } = skillhub(({ method, url, cookie }) => {
    const session = cookie.split('; ').find(value => value.startsWith('SESSION='));
    if (url.pathname.endsWith('/expired') && session === 'SESSION=maintenance-fixture-1') return new Response(null, { status: 401 });
    if (url.pathname.endsWith('/denied')) return new Response(null, { status: 403 });
    if (url.pathname.endsWith('/timeout')) throw new Error('连接中断');
    if (method === 'POST' && url.pathname.endsWith('/write') && session === 'SESSION=maintenance-fixture-2') return new Response(null, { status: 401 });
    return response(null);
  });
  await request('maintainer', '/api/v1/first');
  await Promise.all([request('maintainer', '/api/v1/expired'), request('maintainer', '/api/v1/expired')]);
  assert.equal(logins.length, 2);
  await assert.rejects(request('maintainer', '/api/v1/denied', 'POST', {}), { status: 403 });
  await assert.rejects(request('maintainer', '/api/v1/timeout', 'POST', {}), { status: 503 });
  await assert.rejects(request('maintainer', '/api/v1/write', 'POST', {}), { status: 401 });
  assert.equal(logins.length, 2);
  assert.equal(requests.filter(entry => entry.method === 'POST').length, 3);
  await request('maintainer', '/api/v1/write', 'POST', {});
  assert.equal(logins.length, 3);
});

test('只在审核版本的原件入口读取未经截断的 UTF-8 正文', async () => {
  const markdown = '\uFEFF# 核对方法\r\n\r\n' + '正文'.repeat(135_000);
  const { request } = skillhub(() => new Response(markdown, { headers: { 'Content-Type': 'application/octet-stream' } }));
  assert.equal(await request('reviewer', '/api/web/reviews/123/file?path=SKILL.md'), markdown);
  await assert.rejects(request('reviewer', '/api/web/reviews/123/file?path=README.md'), { status: 502 });
  await assert.rejects(request('reviewer', '/api/web/anything'), { status: 502 });
});

test('拒绝跳出 SkillHub 接口范围及非成功的响应结构', async () => {
  const { request, logins, requests } = skillhub(() => Response.json({ code: 1, data: '服务内部内容' }));
  for (const path of ['https://other.test/api/v1/x', '//other.test/api/v1/x', '/management/x',
    '/api/v1/../../management/x', '/api/web/%2e%2e/%2e%2e/x', '/api/v1/encoded%2fpath', '/api/v1/x#fragment']) {
    await assert.rejects(request('maintainer', path), { status: 400 });
  }
  assert.equal(logins.length, 0);
  assert.equal(requests.length, 0);
  await assert.rejects(request('maintainer', '/api/web/x'), { status: 502, message: 'SkillHub 请求失败（502）' });
});
