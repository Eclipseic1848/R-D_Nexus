import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { createSkillHubReview } from '../../server/skills/skillhub-review.ts';

const markdown = '---\r\nname: delivery-check\r\ndescription: 核对交付。\r\nmetadata:\r\n  version: 1.1.0\r\n---\r\n核对交付条件。\r\n';
const namespace = 'rd-delivery';
const task = {
  id: 29, namespace, subjectId: 11, skillVersionId: 22, subjectVersionId: 22, subjectType: 'SKILL_VERSION', originType: 'USER',
  skillSlug: 'delivery-check', version: '1.1.0', status: 'PENDING', submittedAt: '2026-12-08T10:00:00Z', canReview: true,
};

test('通过维护角色以原件 ZIP 送审，按精确位置查询扫描状态', async () => {
  const calls = [];
  const review = createSkillHubReview(async (role, path, method = 'GET', body) => {
    calls.push([role, path, method]);
    if (method === 'GET') return { id: 22, version: '1.1.0', status: 'SCAN_FAILED' };
    const zip = body.get('file');
    assert.equal(zip.name, 'delivery-check.zip');
    assert.equal(zip.type, 'application/zip');
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    assert.deepEqual(Object.keys(files), ['SKILL.md']);
    assert.deepEqual(Buffer.from(files['SKILL.md']), Buffer.from(markdown, 'utf8'));
    assert.equal(body.get('visibility'), 'NAMESPACE_ONLY');
    assert.equal(body.get('expectedSlug'), 'delivery-check');
    assert.equal(body.get('displayName'), '交付核对');
    assert.equal(body.get('changelog'), '明确交付条件');
    assert.equal(body.get('skillId'), '11');
    assert.equal(body.has('version'), false);
    return { skillId: 11, namespace, slug: 'delivery-check', version: '1.1.0', status: 'SCANNING' };
  }, [namespace]);
  const input = { namespace, markdown, displayName: ' 交付核对 ', changelog: ' 明确交付条件 ', skillId: 11, version: '1.1.0' };
  await assert.rejects(review.submit({ ...input, namespace: 'another-space' }), { status: 403 });
  await assert.rejects(review.submit({ ...input, version: '1.2.0' }), { status: 400 });
  await assert.rejects(review.submit({ ...input, changelog: '字'.repeat(4001) }), { status: 400 });
  assert.equal(calls.length, 0);
  const submitted = await review.submit(input);
  assert.equal(submitted.status, 'SCANNING');
  assert.deepEqual(await review.status(submitted), { id: 22, version: '1.1.0', status: 'SCAN_FAILED' });
  assert.deepEqual(calls, [
    ['maintainer', '/api/web/skills/rd-delivery/publish', 'POST'],
    ['maintainer', '/api/web/skills/rd-delivery/delivery-check/versions/1.1.0?skillId=11', 'GET'],
  ]);
});

test('分页读取指定空间内的审核队列，按技能标识取回退回意见', async () => {
  const seen = [];
  const review = createSkillHubReview(async (role, path) => {
    seen.push([role, path]);
    const { pathname, searchParams } = new URL(path, 'http://test.invalid');
    if (pathname.endsWith('/scopes')) return [{ id: 1, slug: namespace }, { id: 2, slug: 'other' }];
    const page = Number(searchParams.get('page'));
    assert.equal(searchParams.get('namespaceId'), '1');
    assert.equal(searchParams.get('originType'), 'USER');
    if (searchParams.get('status') === 'REJECTED') {
      assert.equal(searchParams.get('q'), 'delivery-check');
      return { items: [{ ...task, status: 'REJECTED', reviewComment: '缺少验收环节' }], page, size: 100, total: 1 };
    }
    assert.equal(searchParams.get('status'), 'APPROVED');
    return { items: page === 0 ? [{ ...task, namespace: 'other' }] : [{ ...task, status: 'APPROVED' }], page, size: 1, total: 2 };
  }, [namespace]);
  assert.deepEqual((await review.list('APPROVED')).map(row => [row.id, row.status]), [[29, 'APPROVED']]);
  assert.deepEqual((await review.list('REJECTED', 'delivery-check')).map(row => [row.id, row.reason]), [[29, '缺少验收环节']]);
  assert.ok(seen.every(([role]) => role === 'reviewer'));
});

test('用相同版本号重送后，旧审核脱钩不挡住新待审记录', async () => {
  let replaced = { ...task, id: 28, status: 'REJECTED', skillVersionId: null };
  const review = createSkillHubReview(async (_role, path) => {
    if (path.endsWith('/scopes')) return [{ id: 1, slug: namespace }];
    if (path.endsWith('/28')) return replaced;
    return { items: [replaced, task], page: 0, size: 100, total: 2 };
  }, [namespace]);
  assert.deepEqual((await review.list('ALL')).map(row => row.id), [29]);
  await assert.rejects(review.read(28), { status: 404, message: '该历史审核的原件已随版本替换，无法打开' });
  await assert.rejects(review.decide(28, 'approve'), { status: 404 });
  replaced = { ...replaced, status: 'PENDING' };
  await assert.rejects(review.list('ALL'), { status: 502 });
});

test('摘要不读取正文，详情读取同一审核的原件并校验批准及退回结果', async () => {
  let reviewTask = task;
  let snapshot = {
    skill: { id: 11, namespace, slug: 'delivery-check', displayName: '交付核对', headlineVersion: { id: 22 } },
    activeVersion: '1.1.0', documentationPath: 'README.md', documentationContent: '另有 README',
    versions: [{ id: 20, version: '1.0.0', changelog: '已发布的旧说明' }, { id: 22, version: '1.1.0', changelog: '本次补齐验收门槛' }],
  };
  const seen = [];
  const review = createSkillHubReview(async (role, path, method = 'GET', body) => {
    seen.push([path, method, body]);
    assert.equal(role, 'reviewer');
    if (method === 'POST') {
      const approved = path.endsWith('/approve');
      return { ...reviewTask, status: approved ? 'APPROVED' : 'REJECTED', canReview: false, reviewComment: body.comment };
    }
    if (path.endsWith('includeDocumentation=true')) return snapshot;
    if (path.endsWith('file?path=SKILL.md')) return markdown;
    return reviewTask;
  }, [namespace]);
  assert.equal((await review.summary(29)).skillVersionId, 22);
  assert.equal(seen.length, 1);
  assert.equal((await review.read(29)).markdown, markdown);
  assert.equal((await review.read(29)).changelog, '本次补齐验收门槛');
  assert.equal(seen.at(-1)[0], '/api/web/reviews/29/file?path=SKILL.md');
  snapshot = { ...snapshot, documentationPath: 'SKILL.md', documentationContent: markdown };
  assert.equal((await review.read(29)).displayName, '交付核对');
  assert.equal(seen.at(-1)[0], '/api/web/reviews/29/skill-detail?includeDocumentation=true');
  snapshot = { ...snapshot, skill: { ...snapshot.skill, headlineVersion: { id: 22, status: 'SCANNING' } } };
  assert.equal((await review.read(29)).versionStatus, 'SCANNING');
  snapshot = { ...snapshot, skill: { ...snapshot.skill, headlineVersion: { id: 22, status: 'UNRECOGNIZED' } } };
  assert.equal((await review.read(29)).versionStatus, undefined);
  await assert.rejects(review.decide(29, 'reject'), { status: 400 });
  assert.equal((await review.decide(29, 'reject', ' 缺少验收环节 ')).reason, '缺少验收环节');
  assert.equal((await review.decide(29, 'approve')).status, 'APPROVED');
  snapshot = { ...snapshot, activeVersion: '1.0.0' };
  await assert.rejects(review.read(29), { status: 502 });
  reviewTask = { ...task, canReview: false };
  await assert.rejects(review.decide(29, 'approve'), { status: 403 });
  reviewTask = { ...task, status: 'APPROVED' };
  await assert.rejects(review.decide(29, 'approve'), { status: 409 });
  reviewTask = { ...task, namespace: 'other' };
  await assert.rejects(review.read(29), { status: 404 });
  assert.equal(seen.at(-1)[0], '/api/web/reviews/29');
});

test('重审时读取同一技能在本稿送审前最近的退回意见，包括被同版本替代的旧稿', async () => {
  const old = { ...task, id: 25, status: 'REJECTED', reviewedAt: '2026-12-07T12:00:00Z', skillVersionId: null,
    subjectVersionId: 17, reviewComment: '请补齐来源验收附件' };
  const later = { ...old, id: 30, reviewedAt: '2026-12-08T11:00:00Z', reviewComment: '以后另一次的退回' };
  const other = { ...old, id: 27, subjectId: 12, skillSlug: 'delivery-check-other', reviewComment: '其他技能的退回' };
  const review = createSkillHubReview(async (_role, path) => {
    if (path.endsWith('/scopes')) return [{ id: 1, slug: namespace }];
    const { searchParams } = new URL(path, 'https://test.invalid');
    assert.equal(searchParams.get('status'), 'REJECTED');
    assert.equal(searchParams.get('q'), task.skillSlug);
    return { items: [later, other, old], total: 3, size: 100, page: 0 };
  }, [namespace]);
  assert.deepEqual(await review.previousRejection({ ...task, slug: task.skillSlug, skillId: task.subjectId }),
    { reason: old.reviewComment, version: old.version, reviewedAt: old.reviewedAt });
});
