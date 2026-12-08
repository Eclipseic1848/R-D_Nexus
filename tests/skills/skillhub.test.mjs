import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createSkillHubClient, SkillHubError } from '../../server/skills/skillhub.ts';

const skill = {
  id: 18, namespace: 'delivery', slug: 'check', displayName: '核对验收条件', summary: '核对通过标准',
  status: 'ACTIVE', publishedVersion: { id: 30, version: '1.2.0', status: 'PUBLISHED' },
  headlineVersion: { id: 31, version: '2.0.0', status: 'PENDING_REVIEW' },
};
const method = {
  id: 18, namespace: 'delivery', slug: 'check', displayName: '核对验收条件', summary: '核对通过标准',
  version: '1.2.0', versionId: 30,
};
const markdown = '---\nname: check\ndescription: 核对通过标准\n---\n核对验收依据。';

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return 'http://127.0.0.1:' + server.address().port;
}

test('按当前员工搜索，只读取当前已发布的精确版本', async t => {
  const calls = [];
  const base = await listen(t, (req, res) => {
    calls.push([req.url, req.headers.authorization]);
    const send = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data }));
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/cli/v1/auth/whoami') return send({ handle: 'staff-007', displayName: '员工甲' });
    if (url.pathname === '/api/web/skills') {
      return send({ items: req.headers.authorization === 'Bearer member' ? [skill, { ...skill, publishedVersion: null }] : [] });
    }
    if (url.pathname === '/api/v1/skills/delivery/check') {
      if (req.headers.authorization !== 'Bearer member') return res.writeHead(403).end();
      return send({ ...skill, hidden: false });
    }
    if (url.pathname === '/api/v1/skills/delivery/check/versions/1.2.0/file') {
      return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(markdown);
    }
    if (url.pathname === '/api/v1/skills/delivery/hidden') return res.writeHead(400).end();
    return res.writeHead(404).end();
  });
  const client = createSkillHubClient(base);
  assert.deepEqual(await client.whoami('member'), { userId: 'staff-007', displayName: '员工甲' });
  assert.deepEqual(await client.search('送测 & 验收', 'member'), [method]);
  assert.deepEqual(await client.search('送测 & 验收', 'other'), []);
  assert.deepEqual(await client.loadPublished('delivery', 'check', 'member'), { ...method, markdown });
  assert.deepEqual(calls.at(-1), ['/api/v1/skills/delivery/check/versions/1.2.0/file?path=SKILL.md&skillId=18', 'Bearer member']);
  assert.equal(new URL(calls[1][0], base).searchParams.get('q'), '送测 & 验收');
  await assert.rejects(client.loadPublished('delivery', 'check', 'other'), { status: 403 });
  assert.equal(await client.get('delivery', 'missing', 'member'), null);
  assert.equal(await client.get('delivery', 'hidden', 'member'), null);
});

test('未发布、隐藏、归档和撤回的版本不读取正文', async t => {
  let detail;
  let calls = 0;
  const base = await listen(t, (_req, res) => {
    calls++;
    res.end(JSON.stringify({ code: 0, data: detail }));
  });
  const client = createSkillHubClient(base);
  for (const change of [{ publishedVersion: null }, { hidden: true }, { status: 'HIDDEN' }, { status: 'ARCHIVED' },
    { publishedVersion: { ...skill.publishedVersion, status: 'YANKED' } }]) {
    detail = { ...skill, hidden: false, ...change };
    assert.equal(await client.loadPublished('delivery', 'check', 'member'), null);
  }
  assert.equal(calls, 5);
});

test('区别权限、格式和上游故障，重定向时不发送员工凭据', async t => {
  let redirected = false;
  const other = await listen(t, (_req, res) => { redirected = true; res.end(); });
  const base = await listen(t, (req, res) => {
    if (req.url.endsWith('/redirect')) return res.writeHead(302, { Location: other }).end();
    if (req.url.endsWith('/restricted')) return res.writeHead(401).end('敏感服务端诊断');
    if (req.url.endsWith('/bad-json')) return res.end('{');
    if (req.url.endsWith('/bad-data')) return res.end(JSON.stringify({ code: 0, data: { ...skill } }));
    return res.end(JSON.stringify({ code: 500, data: { ...skill, hidden: false } }));
  });
  const client = createSkillHubClient(base);
  for (const [slug, status] of [['redirect', 503], ['restricted', 401], ['bad-json', 502], ['bad-data', 502], ['bad-code', 502]]) {
    await assert.rejects(client.get('delivery', slug, 'member'), error => {
      assert.ok(error instanceof SkillHubError);
      assert.equal(error.status, status);
      assert.doesNotMatch(error.message, /member|敏感服务端诊断/u);
      return true;
    });
  }
  await assert.rejects(client.get('delivery', 'check', ''), { status: 401 });
  assert.equal(redirected, false);
});
