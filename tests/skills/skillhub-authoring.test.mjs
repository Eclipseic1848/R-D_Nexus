import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { SkillHubError } from '../../server/skills/skillhub.ts';
import { createSkillHubAuthoring } from '../../server/skills/skillhub-authoring.ts';

const input = {
  namespace: 'delivery', source: '需求单 103／验收细则',
  markdown: '---\nname: check\ndescription: 检查验收条件\n---\n先核对原文。', displayName: '验收检查', license: '内部使用',
};
const digest = s => createHash('sha256').update(s, 'utf8').digest('hex');

function registry() {
  const drafts = new Map(), calls = [];
  const spaces = new Map([['delivery', 20], ['sources', 21]]);
  const options = { createResponseLost: false, saveResponseLost: false, changeDuringRead: false };
  const requestRole = async (role, target, method = 'GET', body = {}) => {
    assert.equal(role, 'maintainer');
    assert.ok(target.startsWith('/api/v1/'));
    const url = new URL(target, 'https://registry.example'), path = url.pathname.slice('/api/v1'.length);
    calls.push([method, path, body]);
    if (path.startsWith('/namespaces/')) {
      const slug = path.split('/')[2], id = spaces.get(slug);
      if (!id) throw new SkillHubError(404);
      return { id, slug };
    }
    if (path === '/authoring/drafts' && method === 'GET') return [...drafts.values()].map(row => structuredClone(row.draft));
    if (path === '/authoring/drafts' && method === 'POST') {
      if ([...drafts.values()].some(row => row.draft.name === body.name)) throw new SkillHubError(409);
      const draft = { id: drafts.size + 1, name: body.name, requirement: body.requirement,
        namespaceId: spaces.get(body.namespaceSlug), revision: 1 };
      drafts.set(draft.id, { draft, content: '创作模板' });
      if (options.createResponseLost) throw new SkillHubError(503);
      return structuredClone(draft);
    }
    const parts = path.split('/'), row = drafts.get(Number(parts[3]));
    if (!row) throw new SkillHubError(404);
    if (parts.length === 4) return structuredClone(row.draft);
    if (parts[4] !== 'files') throw new SkillHubError(404);
    if (parts[5] === 'content' && url.searchParams.get('path') === 'SKILL.md') {
      if (options.changeDuringRead) row.draft.revision++;
      return { path: 'SKILL.md', sha256: digest(row.content), content: row.content, encoding: 'text' };
    }
    assert.equal(method, 'PUT');
    assert.equal(body.path, 'SKILL.md');
    assert.equal(body.encoding, 'text');
    if (body.expectedRevision !== row.draft.revision) throw new SkillHubError(409);
    const revisionAdvanced = row.content !== body.content;
    if (revisionAdvanced) row.draft.revision++;
    row.content = body.content;
    if (options.saveResponseLost) throw new SkillHubError(503);
    return { draft: structuredClone(row.draft), file: { path: 'SKILL.md', sha256: digest(row.content) }, revisionAdvanced };
  };
  return { client: createSkillHubAuthoring(requestRole), options, calls, drafts };
}

test('同源重试沿用原生草稿和修订，中文原文原样保存，同名异源独立', async () => {
  const { client, options, calls, drafts } = registry();
  const first = await client.save(input);
  assert.equal(first.revision, 2);
  assert.equal(first.changed, true);
  assert.equal(drafts.get(first.id).content, input.markdown);
  const origin = JSON.parse(drafts.get(first.id).draft.requirement);
  assert.equal(origin.source, input.source);
  assert.equal(origin.license, '内部使用');
  assert.equal(origin.displayName, '验收检查');
  assert.deepEqual(await client.save(input), { ...first, changed: false });
  await assert.rejects(client.save({ ...input, license: '新的许可范围' }), { status: 409 });
  const edited = { ...input, markdown: input.markdown + '\n再核对负责人。' };
  const putCount = calls.filter(call => call[0] === 'PUT').length;
  await assert.rejects(client.save(edited), {
    status: 409, details: { existingDraft: { id: first.id, revision: first.revision, displayName: input.displayName } },
  });
  assert.equal(calls.filter(call => call[0] === 'PUT').length, putCount);
  assert.equal(drafts.get(first.id).content, input.markdown);
  await assert.rejects(client.save({ ...edited, expectedRevision: first.revision, expectedDraftId: first.id + 1 }), { status: 409 });
  const updated = await client.save({ ...edited, expectedRevision: first.revision, expectedDraftId: first.id });
  assert.equal(updated.id, first.id);
  assert.equal(updated.revision, 3);
  await assert.rejects(client.save({ ...input, expectedRevision: 2 }), { status: 409 });
  assert.equal(drafts.get(first.id).content, edited.markdown);
  assert.deepEqual(await client.save({ ...edited, expectedRevision: 2 }), { ...updated, changed: false });
  options.createResponseLost = true;
  options.saveResponseLost = true;
  const other = await client.save({ ...input, source: '另一条需求' });
  assert.notEqual(other.id, first.id);
  assert.equal(other.revision, 2);
  assert.equal(drafts.size, 2);
  assert.ok(calls.every(([, path]) => !/publish|review/u.test(path)));
});

test('并发导入同源只保留一份草稿，上游同名的无关草稿不能认领', async () => {
  const { client, drafts, calls } = registry();
  const [first, same] = await Promise.all([client.save(input), client.save(input)]);
  assert.equal(first.id, same.id);
  assert.equal(first.revision, same.revision);
  assert.equal(drafts.size, 1);
  drafts.get(first.id).draft.requirement = '另一项目的手工草稿';
  const writes = calls.filter(c => c[0] === 'PUT').length;
  await assert.rejects(client.save(input), { status: 409 });
  assert.equal(calls.filter(c => c[0] === 'PUT').length, writes);
});

test('仅列出当前原生空间的研枢草稿，按修订重新打开并编辑', async () => {
  const { client, drafts, calls } = registry();
  const { namespace, source, license, displayName, markdown } = input;
  const scope = { namespace };
  const saved = await client.save(input);
  const otherSpace = await client.save({ ...input, namespace: 'sources' });
  assert.notEqual(otherSpace.id, saved.id);
  const row = drafts.get(saved.id);
  drafts.set(3, { ...row, draft: { ...row.draft, id: 3, namespaceId: 99 } });
  drafts.set(4, { ...row, draft: { ...row.draft, id: 4, requirement: JSON.stringify({ from: 'other' }) } });
  drafts.set(5, { ...row, draft: { ...row.draft, id: 5, name: '手建草稿' } });
  const summary = { id: saved.id, revision: saved.revision, namespace, source, skillName: 'check', displayName, license };
  calls.length = 0;
  assert.deepEqual(await client.list(scope), [summary]);
  for (const id of [otherSpace.id, 3, 4, 5]) await assert.rejects(client.read({ ...scope, id }), { status: 404 });
  assert.ok(calls.every(([method, path]) => method === 'GET' && !path.startsWith('/authoring/drafts/')));
  const opened = await client.read({ ...scope, id: saved.id });
  assert.deepEqual(opened, { ...summary, markdown });
  assert.ok(calls.every(([method]) => method === 'GET'));
  const updated = await client.save({ ...opened, markdown: markdown + '\n已核对。', expectedRevision: opened.revision });
  assert.equal(updated.id, opened.id);
  assert.equal(updated.revision, opened.revision + 1);
  const anonymous = await client.save({ ...input, source: '原表', displayName: undefined, license: undefined });
  const fallback = await client.read({ ...scope, id: anonymous.id });
  assert.equal(fallback.displayName, 'check');
  assert.equal(fallback.license, '');
  assert.equal((await client.save({ ...fallback, expectedRevision: fallback.revision })).changed, false);
});

test('草稿读取拒绝当前版本发生变化的原件', async () => {
  const { client, options, calls } = registry();
  const { id } = await client.save(input);
  calls.length = 0;
  options.changeDuringRead = true;
  await assert.rejects(client.read({ ...input, id }), { status: 409 });
  assert.ok(calls.every(([method]) => method === 'GET'));
});
