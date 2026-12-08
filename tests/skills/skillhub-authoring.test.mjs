import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createSkillHubAuthoring } from '../../server/skills/skillhub-authoring.ts';

const input = {
  userId: 'staff-7', namespace: 'delivery', source: '需求单 103／验收细则',
  markdown: '---\nname: check\ndescription: 检查验收条件\n---\n先核对原文。', displayName: '验收检查', license: '内部使用',
};
const session = { cookie: 'rd_session=secret; SESSION=example=; other=private; XSRF-TOKEN=csrf%2Dtest', csrfToken: 'csrf-test' };
const digest = s => createHash('sha256').update(s, 'utf8').digest('hex');

function registry() {
  const drafts = new Map(), calls = [];
  const options = { createResponseLost: false, saveResponseLost: false, sessionUserId: 'staff-7', changeDuringRead: false, stars: [] };
  const ok = data => Response.json({ code: 0, data });
  const fetcher = async (target, init) => {
    const url = new URL(target), path = url.pathname.replace('/registry/api/v1', '');
    assert.equal(url.origin, 'https://registry.example');
    assert.equal(init.redirect, 'error');
    if (init.headers['X-XSRF-TOKEN'] !== undefined) {
      assert.equal(init.headers.Cookie, 'SESSION=example=; XSRF-TOKEN=csrf%2Dtest');
      assert.equal(init.headers['X-XSRF-TOKEN'], 'csrf-test');
    } else {
      assert.equal(init.method, 'GET');
      assert.equal(init.headers.Cookie, 'SESSION=example=');
    }
    assert.equal(init.headers.Authorization, undefined);
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push([init.method, path, body]);
    if (path === '/auth/me') return ok({ userId: options.sessionUserId });
    if (path === '/me/stars') {
      const page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('size'));
      assert.equal(init.method, 'GET');
      assert.equal(size, 100);
      return ok({ items: options.stars.slice(page * size, (page + 1) * size), total: options.stars.length, page, size });
    }
    if (path === '/namespaces/delivery') return ok({ id: 20, slug: 'delivery' });
    if (path === '/authoring/drafts' && init.method === 'GET') {
      return ok([...drafts.values()].filter(row => row.owner === options.sessionUserId).map(row => row.draft));
    }
    if (path === '/authoring/drafts' && init.method === 'POST') {
      if ([...drafts.values()].some(row => row.draft.name === body.name)) return new Response('', { status: 409 });
      const draft = { id: drafts.size + 1, name: body.name, requirement: body.requirement, namespaceId: 20, revision: 1 };
      drafts.set(draft.id, { draft, owner: options.sessionUserId, content: '创作模板' });
      if (options.createResponseLost) throw new Error('创建成功后连接断开');
      return ok(draft);
    }
    const parts = path.split('/'), row = drafts.get(Number(parts[3]));
    if (!row) return new Response('', { status: 404 });
    if (parts.length === 4) return ok(row.draft);
    if (parts[4] !== 'files') return new Response('', { status: 404 });
    if (parts[5] === 'content' && url.searchParams.get('path') === 'SKILL.md') {
      if (options.changeDuringRead) row.draft.revision++;
      return ok({ path: 'SKILL.md', sha256: digest(row.content), content: row.content, encoding: 'text' });
    }
    assert.equal(init.method, 'PUT');
    assert.equal(body.path, 'SKILL.md');
    assert.equal(body.encoding, 'text');
    if (body.expectedRevision !== row.draft.revision) return new Response('', { status: 409 });
    const revisionAdvanced = row.content !== body.content;
    if (revisionAdvanced) row.draft.revision++;
    row.content = body.content;
    if (options.saveResponseLost) throw new Error('原件保存后连接断开');
    return ok({ draft: row.draft, file: { path: 'SKILL.md', sha256: digest(row.content) }, revisionAdvanced });
  };
  return { client: createSkillHubAuthoring('https://registry.example/registry', fetcher), options, calls, drafts };
}

test('同源重试沿用原生草稿和修订，中文原文原样保存，同名异源独立', async () => {
  const { client, options, calls, drafts } = registry();
  const first = await client.save(input, session);
  assert.equal(first.revision, 2);
  assert.equal(first.changed, true);
  assert.equal(drafts.get(first.id).content, input.markdown);
  const origin = JSON.parse(drafts.get(first.id).draft.requirement);
  assert.equal(origin.source, input.source);
  assert.equal(origin.license, '内部使用');
  assert.equal(origin.displayName, '验收检查');
  assert.deepEqual(await client.save(input, session), { ...first, changed: false });
  await assert.rejects(client.save({ ...input, license: '新的许可范围' }, session), { status: 409 });
  const edited = { ...input, markdown: input.markdown + '\n再核对负责人。' };
  const updated = await client.save(edited, session);
  assert.equal(updated.id, first.id);
  assert.equal(updated.revision, 3);
  await assert.rejects(client.save({ ...input, expectedRevision: 2 }, session), { status: 409 });
  assert.equal(drafts.get(first.id).content, edited.markdown);
  assert.deepEqual(await client.save({ ...edited, expectedRevision: 2 }, session), { ...updated, changed: false });
  options.createResponseLost = true;
  options.saveResponseLost = true;
  const other = await client.save({ ...input, source: '另一条需求' }, session);
  assert.notEqual(other.id, first.id);
  assert.equal(other.revision, 2);
  assert.equal(drafts.size, 2);
  assert.ok(calls.every(([, path]) => !/publish|review/u.test(path)));
});

test('只有本人会话和匹配的 CSRF 才能提交，上游同名无关草稿不能认领', async () => {
  const { client, options, drafts, calls } = registry();
  for (const missing of [{}, { cookie: 'rd_session=only', csrfToken: 'csrf-test' },
    { cookie: session.cookie, csrfToken: 'wrong' }, { cookie: session.cookie + '; SESSION=duplicate', csrfToken: 'csrf-test' }]) {
    await assert.rejects(client.save(input, missing), e => e.status === 401 || e.status === 403);
  }
  assert.equal(calls.length, 0);
  options.sessionUserId = 'someone-else';
  await assert.rejects(client.save(input, session), { status: 403 });
  assert.deepEqual(calls.map(c => c[1]), ['/auth/me']);
  options.sessionUserId = input.userId;
  const first = await client.save(input, session);
  drafts.get(first.id).draft.requirement = '另一项目的手工草稿';
  const writes = calls.filter(c => c[0] === 'PUT').length;
  await assert.rejects(client.save(input, session), { status: 409 });
  assert.equal(calls.filter(c => c[0] === 'PUT').length, writes);
});

test('仅列出本人在当前原生空间的研枢草稿，按修订重新打开并编辑', async () => {
  const { client, drafts, calls } = registry();
  const readSession = { cookie: 'rd_session=private; SESSION=example=' };
  const { userId, namespace, source, license, displayName, markdown } = input;
  const scope = { userId, namespace };
  const saved = await client.save(input, session);
  const row = drafts.get(saved.id);
  drafts.set(2, { ...row, draft: { ...row.draft, id: 2, namespaceId: 99 } });
  drafts.set(3, { ...row, owner: 'other-staff', draft: { ...row.draft, id: 3 } });
  drafts.set(4, { ...row, draft: { ...row.draft, id: 4, requirement: JSON.stringify({ from: 'other' }) } });
  drafts.set(5, { ...row, draft: { ...row.draft, id: 5, name: '手建草稿' } });
  const summary = { id: saved.id, revision: saved.revision, namespace, source, skillName: 'check', displayName, license };
  calls.length = 0;
  assert.deepEqual(await client.list(scope, readSession), [summary]);
  for (const id of [2, 3, 4, 5]) await assert.rejects(client.read({ ...scope, id }, readSession), { status: 404 });
  assert.ok(calls.every(([method, path]) => method === 'GET' && !path.startsWith('/authoring/drafts/')));
  const opened = await client.read({ ...scope, id: saved.id }, readSession);
  assert.deepEqual(opened, { ...summary, markdown });
  assert.ok(calls.every(([method]) => method === 'GET'));
  const updated = await client.save({ ...opened, userId, markdown: markdown + '\n已核对。', expectedRevision: opened.revision }, session);
  assert.equal(updated.id, opened.id);
  assert.equal(updated.revision, opened.revision + 1);
  const anonymous = await client.save({ ...input, source: '原表', displayName: undefined, license: undefined }, session);
  const fallback = await client.read({ ...scope, id: anonymous.id }, readSession);
  assert.equal(fallback.displayName, 'check');
  assert.equal(fallback.license, '');
  assert.equal((await client.save({ ...fallback, userId, expectedRevision: fallback.revision }, session)).changed, false);
});

test('草稿读取核对账号、会话和文件修订', async () => {
  const { client, options, calls } = registry();
  const { id } = await client.save(input, session);
  calls.length = 0;
  await assert.rejects(client.list(input, { cookie: 'rd_session=private' }), { status: 401 });
  assert.equal(calls.length, 0);
  await assert.rejects(client.read({ ...input, userId: 'another-user', id }, session), { status: 403 });
  assert.deepEqual(calls.map(c => c[1]), ['/auth/me']);
  options.changeDuringRead = true;
  await assert.rejects(client.read({ ...input, id }, session), { status: 409 });
});

test('本人收藏跨页读全并按空间返回，零收藏和身份不符分别处理', async () => {
  const { client, options, calls } = registry();
  const { userId, namespace } = input, scope = { userId, namespace };
  const cookies = { cookie: 'rd_session=private; SESSION=example=' };
  assert.deepEqual(await client.listStarred(scope, cookies), []);
  options.stars = Array.from({ length: 204 }, (_, i) => ({
    id: i + 1, namespace: i % 2 ? 'other' : namespace, slug: 'skill-' + i, displayName: '技能' + i,
  }));
  calls.length = 0;
  const rows = await client.listStarred(scope, cookies);
  assert.deepEqual(rows, options.stars.filter(row => row.namespace === namespace).map(({ id, slug }) => ({ id, namespace, slug })));
  assert.deepEqual(calls.map(call => call[1]), ['/auth/me', '/me/stars', '/me/stars', '/me/stars']);
  calls.length = 0;
  await assert.rejects(client.listStarred({ ...scope, userId: 'other-staff' }, cookies), { status: 403 });
  assert.deepEqual(calls.map(call => call[1]), ['/auth/me']);
  await assert.rejects(client.listStarred(scope, {}), { status: 401 });
});
