import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { createSkillCenter } from '../../server/skills/skill-center.mjs';
import { openStore } from '../../server/storage/store.mjs';

test('近期使用从实际轮次读取，不被最近三十段未用技能的会话挤掉', t => {
  const user = 'history.owner';
  const store = openStore(':memory:', undefined, 'skill-center-history-password', { username: user, name: '员工' });
  t.after(() => store.close());
  const old = '2026-11-11T02:00:00Z';
  const skill = { id: 'skillhub-14-31', name: '巡检验收', version: '1.0.0' };
  store.saveThread(user, { id: 'original', kind: 'requirement-analysis', title: '巡检工单', updatedAt: old,
    messages: [{ id: 'reply', role: 'assistant', createdAt: old, skillLoads: [skill] }] });
  for (let index = 0; index < 30; index += 1) {
    store.saveThread(user, { id: 'unrelated-' + index, kind: 'requirement-analysis', updatedAt: '2026-12-01T12:00:00Z',
      messages: [{ id: 'other', role: 'assistant', createdAt: '2026-12-01T12:00:00Z' }] });
  }
  assert.equal(store.threads(user, 'requirement-analysis').some(thread => thread.id === 'original'), false);
  assert.deepEqual(store.skillTurns(user, 8, 0).map(row => ({ ...row })), [
    { threadId: 'original', title: '巡检工单', kind: 'requirement-analysis', capability: null, messageId: 'reply', time: old,
      skillId: skill.id, name: skill.name, version: skill.version },
  ]);
});

test('需求问法能找到目录第四项，服务按来源权限和每轮当前发布版读取正文', async t => {
  const owner = { id: 'qa.owner' }, member = { id: 'qa.member' }, reviewer = { id: 'qa.reviewer' }, recordId = 'REQ-验收条件';
  const store = openStore(':memory:', undefined, 'skill-center-test-password', { username: owner.id, name: '经办人' });
  t.after(() => store.close());
  store.db.prepare('INSERT INTO users(username) VALUES (?)').run(member.id);
  store.db.prepare('INSERT INTO users(username) VALUES (?)').run(reviewer.id);
  store.save([{ id: recordId, type: 'Requirement', data: { nameZh: '巡检工单关单验收' } }]);
  store.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)').run('learning', owner.id, 'thread', recordId,
    'published', 1, '2026-12-08T00:00:00Z', JSON.stringify({ recordId, skill: { id: 'native-1' } }));

  const catalog = ['人员排期', '采购比价', '成本核算', '需求验收条件核对'].map((displayName, index) => ({
    id: index + 1, namespace: 'delivery', slug: 'method-' + (index + 1), displayName, summary: displayName,
    status: 'ACTIVE', hidden: false, publishedVersion: { id: index + 11, version: '1.0.0', status: 'PUBLISHED' },
  }));
  const target = catalog[3], question = '请核对这条需求的验收条件';
  const protectedSkill = { ...target, id: 5, namespace: 'restricted', slug: 'acceptance-with-source', visibility: 'NAMESPACE_ONLY',
    publishedVersion: { id: 15, version: '1.0.0', status: 'PUBLISHED' } };
  const alternative = { ...protectedSkill, id: 6, slug: 'second-acceptance', displayName: '需求验收材料核验',
    publishedVersion: { id: 16, version: '1.0.0', status: 'PUBLISHED' } };
  const picked = '5/restricted/acceptance-with-source';
  const firstRecordId = 'REQ-首次关联', otherRecordId = 'REQ-其他待关联';
  const nativeSkills = new Map([[recordId, 'native-1'], [firstRecordId, 'native-2'], [otherRecordId, 'native-3']]);
  const firstSkill = { ...protectedSkill, id: 7, slug: 'first-source-acceptance', displayName: '首次来源验收', publishedVersion: null };
  const contentReads = [], requests = [], logins = [];
  const sourceReaders = new Set([owner.id, reviewer.id]), marketHiddenIds = new Set();
  const serviceAccounts = { maintainer: { username: 'fixture-maintainer', password: 'fixture-maintainer-password' },
    reviewer: { username: 'fixture-reviewer', password: 'fixture-reviewer-password' } };
  let serviceAccess = true, searchUnavailable = false, brokenFileId;
  let revokeSourceAfterDownload = false;
  let linkedReviewAvailable = false;
  let firstEditionReview = false;
  const reviewTask = {
    id: 29, namespace: 'restricted', subjectId: protectedSkill.id, skillVersionId: 32, subjectVersionId: 32,
    subjectType: 'SKILL_VERSION', originType: 'USER', skillSlug: protectedSkill.slug, version: '1.1.0', status: 'PENDING',
    submittedAt: '2026-12-08T10:00:00Z', canReview: true,
  };
  const firstTask = { ...reviewTask, id: 30, subjectId: firstSkill.id, skillSlug: firstSkill.slug,
    skillVersionId: 33, subjectVersionId: 33, version: '1.0.0' };
  let sourceDraft, draftMarkdown, reviewedMarkdown;
  const draftDigest = () => createHash('sha256').update(draftMarkdown, 'utf8').digest('hex');
  const hub = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push([req.method, url.pathname]);
    const json = (data, headers = {}) => res.writeHead(200, { 'Content-Type': 'application/json', ...headers })
      .end(JSON.stringify({ code: 0, data }));
    if (url.pathname === '/api/v1/auth/providers') return json([], { 'Set-Cookie': 'XSRF-TOKEN=fixture-xsrf; Path=/' });
    if (url.pathname === '/api/v1/auth/local/login') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const account = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const allowed = Object.values(serviceAccounts).find(row => row.username === account.username && row.password === account.password);
      if (!allowed || req.headers.cookie !== 'XSRF-TOKEN=fixture-xsrf' || req.headers['x-xsrf-token'] !== 'fixture-xsrf') {
        return res.writeHead(401).end();
      }
      logins.push(allowed.username);
      return json({ userId: allowed.username }, { 'Set-Cookie': `SESSION=${allowed.username}; Path=/; HttpOnly` });
    }
    if (req.headers.cookie?.includes('SESSION=fixture-maintainer')) {
      if (url.pathname === '/api/v1/namespaces/delivery') return json({ id: 20, slug: 'delivery' });
      if (url.pathname === '/api/v1/namespaces/restricted') return json({ id: 21, slug: 'restricted' });
      if (url.pathname === '/api/v1/authoring/drafts') {
        if (req.method === 'GET') return json(sourceDraft ? [sourceDraft] : []);
        const body = await new Response(req).json();
        assert.equal(body.namespaceSlug, 'restricted');
        sourceDraft = { id: 13, revision: 1, namespaceId: 21, name: body.name, requirement: body.requirement };
        return json(sourceDraft);
      }
      if (url.pathname === '/api/v1/authoring/drafts/13') return json(sourceDraft);
      if (url.pathname === '/api/v1/authoring/drafts/13/files') {
        const body = await new Response(req).json();
        assert.equal(body.expectedRevision, sourceDraft.revision);
        draftMarkdown = body.content;
        sourceDraft.revision++;
        return json({ draft: sourceDraft, file: { path: 'SKILL.md', sha256: draftDigest() }, revisionAdvanced: true });
      }
      if (url.pathname === '/api/v1/authoring/drafts/13/files/content') {
        return json({ path: 'SKILL.md', encoding: 'text', content: draftMarkdown, sha256: draftDigest() });
      }
      if (url.pathname === '/api/web/skills/restricted/publish' && req.method === 'POST') {
        const form = await new Response(req, { headers: { 'Content-Type': req.headers['content-type'] } }).formData();
        assert.equal(form.get('visibility'), 'NAMESPACE_ONLY');
        assert.equal(form.get('expectedSlug'), firstSkill.slug);
        reviewedMarkdown = Buffer.from(unzipSync(new Uint8Array(await form.get('file').arrayBuffer()))['SKILL.md']).toString('utf8');
        assert.equal(reviewedMarkdown, draftMarkdown);
        return json({ skillId: firstSkill.id, namespace: 'restricted', slug: firstSkill.slug, version: firstTask.version, status: 'PENDING_REVIEW' });
      }
    }
    if (req.headers.cookie?.includes('SESSION=fixture-reviewer')) {
      if (url.pathname === '/api/web/reviews/scopes') return json(linkedReviewAvailable ? [{ id: 21, slug: 'restricted' }] : []);
      if (url.pathname === '/api/web/reviews/29') return json(reviewTask);
      if (url.pathname === '/api/web/reviews/29/skill-detail') return json({
        skill: { ...protectedSkill, headlineVersion: { id: 32, status: 'PENDING_REVIEW' },
          ...(firstEditionReview && { publishedVersion: null }) },
        activeVersion: '1.1.0', documentationPath: 'SKILL.md', documentationContent: '按原件重新核对。',
        versions: [{ id: 32, version: '1.1.0', changelog: '补齐回退条件' }],
      });
      if (reviewedMarkdown && url.pathname === '/api/web/reviews/30') return json(firstTask);
      if (reviewedMarkdown && url.pathname === '/api/web/reviews/30/skill-detail') return json({
        skill: { ...firstSkill, headlineVersion: { id: firstTask.skillVersionId, status: 'PENDING_REVIEW' } },
        activeVersion: firstTask.version, documentationPath: 'SKILL.md', documentationContent: reviewedMarkdown,
      });
      if (reviewedMarkdown && url.pathname === '/api/web/reviews/30/approve' && req.method === 'POST') {
        firstTask.status = 'APPROVED';
        firstTask.canReview = false;
        firstSkill.publishedVersion = { id: firstTask.skillVersionId, version: firstTask.version, status: 'PUBLISHED' };
        return json(firstTask);
      }
      if (url.pathname === '/api/web/reviews' && url.searchParams.get('status') === 'REJECTED') {
        return json({ items: [{ ...reviewTask, id: 28, skillVersionId: null, subjectVersionId: 31,
          status: 'REJECTED', reviewComment: '上一稿缺少回退条件', reviewedAt: '2026-12-08T09:00:00Z' }],
          page: 0, size: 100, total: 1 });
      }
    }
    const user = req.headers.authorization === 'Bearer market-reader' ? { id: 'market-service' }
        : req.headers.authorization === 'Bearer service-reader' ? { id: 'source-service' } : null;
    if (!user) return res.writeHead(401).end();
    if (url.pathname === '/api/web/skills') {
      if (searchUnavailable) return res.writeHead(503).end();
      const query = url.searchParams.get('q');
      if (url.searchParams.get('namespace') === 'restricted') return json({ items: user.id === 'source-service' && serviceAccess
        ? [protectedSkill, alternative, ...(firstSkill.publishedVersion ? [firstSkill] : [])] : [] });
      if (url.searchParams.get('namespace') !== 'delivery' || user.id !== 'market-service') return json({ items: [] });
      const results = (query ? (query.includes('验收') ? [target] : []) : catalog)
        .filter(skill => !marketHiddenIds.has(skill.id));
      const size = Number(url.searchParams.get('size')), page = Number(url.searchParams.get('page'));
      return json({ items: results.slice(page * size, (page + 1) * size), total: results.length });
    }
    const skill = [...catalog, protectedSkill, alternative, firstSkill].find(item => item.id === Number(url.searchParams.get('skillId')));
    if (!skill) return res.writeHead(404).end();
    if (skill.namespace === 'restricted' ? user.id !== 'source-service' || !serviceAccess : user.id !== 'market-service') {
      return res.writeHead(403).end();
    }
    if (marketHiddenIds.has(skill.id)) return res.writeHead(404).end();
    const detail = '/api/v1/skills/' + skill.namespace + '/' + skill.slug;
    if (url.pathname === detail) return json(skill);
    if (!skill.publishedVersion) return res.writeHead(404).end();
    const version = skill.publishedVersion.version;
    if (url.pathname === detail + '/versions/' + version + '/file' && url.searchParams.get('path') === 'SKILL.md') {
      if (skill.id === brokenFileId) return res.writeHead(503).end();
      contentReads.push({ user: user.id, id: skill.id, version });
      const response = res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        .end(skill === firstSkill ? reviewedMarkdown : '---\nname: ' + skill.slug + '\n---\n' + skill.displayName + ' ' + version);
      if (revokeSourceAfterDownload && skill.id === protectedSkill.id) sourceReaders.delete(owner.id);
      return response;
    }
    return res.writeHead(404).end();
  });
  await new Promise(resolve => hub.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { hub.closeAllConnections(); hub.close(resolve); }));
  const center = createSkillCenter(store, {
    url: 'http://127.0.0.1:' + hub.address().port, namespace: 'delivery', readToken: 'market-reader',
    sourceNamespace: 'restricted', sourceToken: 'service-reader', serviceAccounts,
  }, {
    canReadSource: (user, id) => sourceReaders.has(user.id) && nativeSkills.has(id),
    canImport: user => user.id === owner.id,
    canReview: user => user.id === reviewer.id,
    canClaim: (user, id, entry) => user.id === owner.id && nativeSkills.get(id) === entry.skill.id,
  });
  const draft = { markdown: '---\nname: acceptance-check\ndescription: 验收核对\n---\n按原件核对。', source: '正式来源' };
  await t.test('目录第二页和精确选择均能找到首屏之外的技能', async () => {
    const additions = Array.from({ length: 17 }, (_, index) => ({
      ...target, id: 101 + index, slug: 'paged-method-' + (index + 1),
    }));
    catalog.push(...additions);
    try {
      const first = await center.list(member, '');
      const next = await center.list(member, '', undefined, false, 1);
      assert.equal(first.skills.length, 20);
      assert.equal(first.more, true);
      assert.equal(next.skills.length, 1);
      assert.equal(next.more, false);
      const { id, namespace, slug } = next.skills[0];
      const key = [id, namespace, slug].join('/');
      await assert.rejects(center.selected(member, key), { status: 409 });
      await center.star(member, key, 'PUT');
      assert.equal((await center.selected(member, key)).id, id);
      await center.star(member, key, 'DELETE');
    } finally {
      catalog.splice(-additions.length);
    }
  });
  await t.test('研枢员工可直接查目录，维护和审核接口分别验证岗位', async () => {
    const { skills, assistantOptions, ...access } = await center.list(member, '');
    assert.ok(assistantOptions.some(option => option.id === 'analysis'));
    assert.deepEqual(access, { canImport: false, canMaintain: false, hasFavorites: false, more: false });
    assert.ok(skills.some(skill => skill.id === target.id));
    assert.equal(center.connect, undefined);
    const before = requests.length;
    await assert.rejects(center.preview(member, draft.markdown), { status: 403 });
    await assert.rejects(center.saveDraft(member, draft), { status: 403 });
    await assert.rejects(center.drafts(member), { status: 403 });
    await assert.rejects(center.submit(member, { id: 1, expectedRevision: 2 }, () => member), { status: 403 });
    await assert.rejects(center.reviews(member), { status: 403 });
    await assert.rejects(center.decide(member, { id: 1, action: 'approve' }, () => member), { status: 403 });
    await assert.rejects(center.reviews(owner), { status: 403 });
    await assert.rejects(center.drafts(reviewer), { status: 403 });
    assert.equal(requests.length, before);
    assert.deepEqual(await center.drafts(owner), { drafts: [] });
    assert.deepEqual(await center.reviews(reviewer), { reviews: [] });
    assert.deepEqual(logins, [serviceAccounts.maintainer.username, serviceAccounts.reviewer.username]);
  });
  await assert.rejects(center.saveDraft(owner, {
    markdown: '---\nname: acceptance-check\ndescription: 验收核对\n---\n按[核对步骤](<references/验收 要点.md>)办理。',
  }), error => error.status === 400 && error.message.includes('references/验收 要点.md'));
  await assert.rejects(center.claim(owner, '4/delivery/method-4', recordId, () => owner), { status: 409 });
  await assert.rejects(center.claim(member, picked, recordId, () => member), { status: 403 });

  const publicKey = '4/delivery/method-4';
  const turn = (account, skill = '', extras = {}) => center.selectForTurn(account, {
    skill, query: question, choose: rows => rows.map(row => row.id), ...extras,
  });
  const initialReads = contentReads.length;
  assert.deepEqual(await turn(owner), []);
  await assert.rejects(turn(owner, publicKey), { status: 409 });
  await center.star(owner, publicKey, 'PUT');
  await t.test('助手下拉框只并发共用本账号的在途目录，逐次核对收藏、助手和发布版本', async () => {
    const additions = Array.from({ length: 58 }, (_, i) => ({ ...target, id: 301 + i, slug: 'check-' + i }));
    catalog.push(...additions);
    const last = additions.at(-1), lastKey = [last.id, last.namespace, last.slug].join('/');
    const searches = () => requests.filter(([, path]) => path === '/api/web/skills').length;
    const expected = { id: target.id, namespace: target.namespace, slug: target.slug,
      displayName: target.displayName, version: target.publishedVersion.version };
    try {
      const before = searches();
      const picker = () => center.picker(owner, 'analysis');
      const all = await Promise.all([picker(), picker(), center.picker(member, 'analysis'), center.picker(owner, 'test-design')]);
      assert.deepEqual(all, [{ skills: [expected] }, { skills: [expected] }, { skills: [] }, { skills: [] }]);
      assert.equal(searches() - before, 1);
      await assert.rejects(center.picker(owner, 'invalid'), { status: 400 });
      await assert.rejects(center.picker(owner, 'analysis', () => member), { status: 401 });
      await center.star(owner, lastKey, 'PUT');
      assert.deepEqual((await picker()).skills.map(item => item.id), [target.id, last.id]);
      await center.star(owner, lastKey, 'DELETE');
      marketHiddenIds.add(target.id);
      assert.deepEqual(await picker(), { skills: [] });
      marketHiddenIds.delete(target.id);
      searchUnavailable = true;
      await assert.rejects(picker(), { status: 502 });
      searchUnavailable = false;
      assert.deepEqual(await picker(), { skills: [expected] });
      assert.equal(contentReads.length, initialReads);
    } finally {
      searchUnavailable = false;
      marketHiddenIds.delete(target.id);
      catalog.splice(-additions.length);
    }
  });
  assert.deepEqual(await turn(member), []);
  assert.deepEqual(await turn(owner, '', { assistantKey: 'test-design' }), []);
  await assert.rejects(turn(owner, publicKey, { assistantKey: 'test-design' }), { status: 409 });
  const [matched] = await turn(owner, '', { choose: rows => {
    assert.deepEqual(rows.map(row => row.id), [4]);
    return [4];
  } });
  assert.equal(contentReads.length, initialReads);
  assert.deepEqual([matched.id, matched.version, await matched.loadBody()],
    ['skillhub-4-14', '1.0.0', '需求验收条件核对 1.0.0']);
  const otherKey = '1/delivery/method-1';
  await center.star(member, otherKey, 'PUT');
  assert.deepEqual((await turn(member)).map(item => item.id), ['skillhub-1-11']);
  assert.deepEqual((await turn(owner)).map(item => item.id), [matched.id]);
  await center.star(member, otherKey, 'DELETE');
  const previousPublication = target.publishedVersion;
  target.publishedVersion = { ...previousPublication, id: 34, version: '1.1.0' };
  assert.equal((await center.picker(owner, 'analysis')).skills[0].version, '1.1.0');
  await assert.rejects(matched.loadBody(), { status: 409 });
  assert.deepEqual((await turn(owner, publicKey)).map(item => item.version), ['1.1.0']);
  target.publishedVersion = previousPublication;
  await center.star(owner, publicKey, 'DELETE');
  await assert.rejects(matched.loadBody(), { status: 409 });
  assert.equal(contentReads.length, initialReads + 1);

  await t.test('有权维护人核对两个候选后才能关联指定版本', async () => {
    const other = '6/restricted/second-acceptance';
    const { sourceTitle, skills } = await center.list(owner, '', recordId);
    assert.equal(sourceTitle, '巡检工单关单验收');
    assert.deepEqual(skills.map(skill => skill.id), [5, 6]);
    await assert.rejects(center.detail(member, picked, recordId), { status: 403 });
    await assert.rejects(center.detail(owner, picked), { status: 404 });
    assert.equal((await center.detail(owner, picked, recordId)).body, '需求验收条件核对 1.0.0');
    const inspected = await center.detail(owner, other, recordId);
    assert.equal(inspected.body, '需求验收材料核验 1.0.0');
    assert.equal(inspected.canAssociate, true);
    assert.equal(store.db.prepare('SELECT count(*) AS total FROM skillhub_sources').get().total, 0);
    await assert.rejects(center.claim(owner, picked, recordId, () => owner, 12), { status: 409 });
    await center.claim(owner, picked, recordId, () => owner, 15);
    assert.deepEqual((await center.list(owner, '', recordId)).skills.map(skill => skill.id), [5]);
    assert.equal((await center.detail(owner, picked, recordId)).canAssociate, false);
    await assert.rejects(center.detail(owner, other, recordId), { status: 404 });
  });
  const protectedReads = contentReads.filter(read => read.id === protectedSkill.id).length;
  assert.ok(!(await center.list(member, '')).skills.some(skill => skill.id === protectedSkill.id));
  await assert.rejects(turn(member, picked), { status: 404 });
  await assert.rejects(center.detail(member, picked), { status: 404 });
  assert.ok(!(await turn(member)).some(skill => skill.id === 'skillhub-5-15'));
  assert.equal(contentReads.filter(read => read.id === protectedSkill.id).length, protectedReads);
  assert.equal((await center.detail(owner, picked)).skill.sourceRecordId, recordId);

  await t.test('审核人看到本次修订说明、此前退回理由和获授权的原需求，撤权后不读取原件', async () => {
    linkedReviewAvailable = true;
    const { review } = await center.reviews(reviewer, 29);
    assert.equal(review.changelog, '补齐回退条件');
    assert.equal(review.previousRejection.reason, '上一稿缺少回退条件');
    assert.deepEqual(review.source, { id: recordId, name: '巡检工单关单验收' });
    assert.equal(review.markdown, '按原件重新核对。');
    assert.equal(review.previousVersion, '1.0.0');
    const reads = requests.filter(([, path]) => path === '/api/web/reviews/29/skill-detail').length;
    sourceReaders.delete(reviewer.id);
    await assert.rejects(center.reviews(reviewer, 29), { status: 404 });
    assert.equal(requests.filter(([, path]) => path === '/api/web/reviews/29/skill-detail').length, reads);
    sourceReaders.add(reviewer.id);
    let permissionChecks = 0;
    await assert.rejects(center.decide(reviewer, { id: 29, action: 'approve' }, () => {
      if (++permissionChecks === 2) sourceReaders.delete(reviewer.id);
      return reviewer;
    }), { status: 404 });
    assert.equal(permissionChecks, 2);
    assert.equal(requests.some(([method, path]) => method === 'POST' && path === '/api/web/reviews/29/approve'), false);
    sourceReaders.add(reviewer.id);
  });

  await t.test('首版没有可供员工查阅的已发布条目，负责人仍能读取并核对待审原件', async () => {
    firstEditionReview = true;
    serviceAccess = false;
    try {
      const before = requests.filter(([, path]) => path === '/api/v1/skills/restricted/acceptance-with-source').length;
      const { review } = await center.reviews(reviewer, 29);
      assert.equal(review.markdown, '按原件重新核对。');
      assert.equal(review.previousVersion, undefined);
      assert.equal(requests.filter(([, path]) => path === '/api/v1/skills/restricted/acceptance-with-source').length, before);
    } finally {
      firstEditionReview = false;
      serviceAccess = true;
    }
  });

  await t.test('目录和来源收藏按研枢账号隔离，撤销来源权限后隐藏收藏', async () => {
    const publicTarget = '4/delivery/method-4';
    assert.deepEqual(await center.star(owner, publicTarget, 'PUT'), { starred: true });
    assert.deepEqual(await center.star(owner, picked, 'PUT'), { starred: true });
    assert.deepEqual((await center.list(owner, '', undefined, true)).skills.map(skill => skill.id), [target.id, protectedSkill.id]);
    assert.deepEqual(await center.star(member, publicTarget, 'GET'), { starred: false });
    assert.deepEqual((await center.list(member, '', undefined, true)).skills, []);
    assert.equal((await center.detail(member, publicTarget)).starred, false);
    assert.deepEqual((await center.picker(owner, 'analysis')).skills.map(skill => skill.id), [target.id, protectedSkill.id]);
    sourceReaders.delete(owner.id);
    assert.deepEqual((await center.picker(owner, 'analysis')).skills.map(skill => skill.id), [target.id]);
    assert.deepEqual((await center.list(owner, '', undefined, true)).skills.map(skill => skill.id), [target.id]);
    sourceReaders.add(owner.id);
    assert.deepEqual(await center.star(owner, picked, 'DELETE'), { starred: false });
    assert.deepEqual(await center.star(owner, publicTarget, 'DELETE'), { starred: false });
  });

  protectedSkill.publishedVersion = { id: 45, version: '2.0.0', status: 'PUBLISHED' };
  await center.star(owner, publicKey, 'PUT');
  await center.star(owner, picked, 'PUT');
  await t.test('先筛个人收藏再判断适用性，手选限定一项，撤销在下一次读取前生效', async () => {
    const before = contentReads.length;
    const skip = () => assert.fail('不应判断适用性');
    assert.deepEqual(await turn(owner, picked, { skillMode: 'none', choose: skip }), []);
    assert.deepEqual(await turn(owner, '', { choose: rows => {
      assert.deepEqual(rows.map(row => row.id), [4, 5]);
      assert.ok(rows.every(row => !row.selected));
      return [];
    } }), []);
    assert.deepEqual((await turn(owner, picked, { choose: skip })).map(item => item.id), ['skillhub-5-45']);
    const [candidate] = await turn(owner, picked);
    sourceReaders.delete(owner.id);
    await assert.rejects(candidate.loadBody(), { status: 409 });
    sourceReaders.add(owner.id);
    await center.star(owner, picked, 'DELETE');
    await assert.rejects(candidate.loadBody(), { status: 409 });
    await center.star(owner, picked, 'PUT');
    let actor = owner;
    const [switchActor] = await turn(owner, picked, { currentUser: () => actor });
    actor = member;
    await assert.rejects(switchActor.loadBody(), { status: 409 });
    assert.equal(contentReads.length, before);
    searchUnavailable = true;
    assert.deepEqual(await turn(owner), []);
    const failure = await center.list(member, '');
    assert.deepEqual(failure.skills, []);
    assert.equal(failure.issue, '办理方法服务暂时不可用，请稍后重试');
    assert.deepEqual((await turn(owner, picked)).map(row => row.id), ['skillhub-5-45']);
    searchUnavailable = false;
    brokenFileId = target.id;
    const [unavailable] = await turn(owner, publicKey);
    await assert.rejects(unavailable.loadBody());
    brokenFileId = undefined;
  });
  await t.test('来源在正文下载期间撤权后不向助手交付已下载的正文', async () => {
    const [candidate] = await turn(owner, picked);
    const before = contentReads.length;
    revokeSourceAfterDownload = true;
    try {
      await assert.rejects(candidate.loadBody(), { status: 409 });
      assert.deepEqual(contentReads.slice(before), [{ user: 'source-service', id: protectedSkill.id, version: '2.0.0' }]);
    } finally {
      revokeSourceAfterDownload = false;
      sourceReaders.add(owner.id);
    }
  });
  const [latest] = await turn(owner, picked);
  assert.deepEqual([latest.id, latest.version, await latest.loadBody(), latest.recordId],
    ['skillhub-5-45', '2.0.0', '需求验收条件核对 2.0.0', recordId]);
  assert.ok(contentReads.some(read => read.user === 'source-service' && read.id === protectedSkill.id && read.version === '2.0.0'));
  const targetReads = contentReads.filter(read => read.id === protectedSkill.id).length;
  await assert.rejects(center.change(member, picked, 'pause', '试验', () => member), { status: 403 });
  await assert.rejects(center.change(owner, picked, 'pause', '试验', () => owner), { status: 403 });
  await center.change(reviewer, picked, 'pause', '调整验收范围', () => reviewer, 45);
  await assert.rejects(latest.loadBody(), { status: 409 });
  await assert.rejects(turn(owner, picked, { choose: () => assert.fail('停用技能不可进入适用性判断') }), { status: 404 });
  assert.ok(!(await turn(owner)).some(skill => skill.id === latest.id));
  await center.change(reviewer, picked, 'resume', '', () => reviewer, 45);
  protectedSkill.publishedVersion.status = 'YANKED';
  await assert.rejects(turn(owner, picked), { status: 404 });
  assert.ok(!(await turn(owner)).some(skill => skill.id === latest.id));
  assert.equal(contentReads.filter(read => read.id === protectedSkill.id).length, targetReads);

  await t.test('发布版本从核对后发生变化时拒绝旧请求，旧版停用后可启用新版', async () => {
    const publicTarget = '4/delivery/method-4';
    const before = target.publishedVersion;
    try {
      const original = await center.detail(reviewer, publicTarget);
      target.publishedVersion = { id: 54, version: '2.0.0', status: 'PUBLISHED' };
      await assert.rejects(center.change(reviewer, publicTarget, 'pause', '停用旧版', () => reviewer, original.skill.versionId),
        error => error.status === 409 && error.message.includes('2.0.0'));
      assert.equal((await center.detail(reviewer, publicTarget)).lifecycle, null);
      assert.equal((await center.change(reviewer, publicTarget, 'pause', '核对新版', () => reviewer, 54)).lifecycle.versionId, 54);
      target.publishedVersion = { id: 64, version: '2.1.0', status: 'PUBLISHED' };
      await assert.rejects(center.change(reviewer, publicTarget, 'resume', '', () => reviewer, 64), { status: 409 });
      assert.ok(!(await center.list(member, '')).skills.some(skill => skill.id === target.id));
      assert.equal((await center.change(reviewer, publicTarget, 'activate', '', () => reviewer, 64)).lifecycle, null);
      assert.ok((await center.list(member, '')).skills.some(skill => skill.id === target.id && skill.versionId === 64));
      const audit = store.db.prepare("SELECT detail FROM audit WHERE action='skill.use.activate'").get();
      assert.match(audit.detail, /64.*原停用版本 ID 54/u);
    } finally {
      target.publishedVersion = before;
    }
  });

  await t.test('归档技能在发布管理中列出，近期记录按原权限回查', async () => {
    protectedSkill.publishedVersion.status = 'PUBLISHED';
    sourceReaders.add(member.id);
    const publicTarget = '4/delivery/method-4', ids = new Set(['4', '5']);
    await center.star(reviewer, publicTarget, 'PUT');
    await center.star(reviewer, picked, 'PUT');
    for (const [action, status] of [['pause', 'paused'], ['archive', 'archived']]) {
      await center.change(reviewer, publicTarget, action, '迭代办理方式', () => reviewer, 14);
      await center.change(reviewer, picked, action, '迭代办理方式', () => reviewer, 45);
      assert.deepEqual(await center.visibleRecent(member, ids), ids);
      const restrictedSkills = ({ skills }) => skills.filter(skill => ids.has(String(skill.id)));
      assert.deepEqual(restrictedSkills(await center.list(member, '', undefined, false, 0, true)), []);
      const published = restrictedSkills(await center.list(reviewer, '', undefined, false, 0, true));
      assert.deepEqual(published.map(skill => [skill.id, skill.lifecycle.status]), [[4, status], [5, status]]);
      const browse = restrictedSkills(await center.list(reviewer, ''));
      const saved = restrictedSkills(await center.list(reviewer, '', undefined, true, 0, true));
      assert.deepEqual(browse.map(skill => skill.id), action === 'archive' ? [] : [4, 5]);
      assert.deepEqual(saved.map(skill => skill.id), [4, 5]);
      await assert.rejects(turn(member, picked), { status: 404 });
    }
    assert.equal((await center.detail(reviewer, publicTarget)).lifecycle.status, 'archived');
    await assert.rejects(center.detail(member, publicTarget), { status: 404 });
    serviceAccess = false;
    assert.deepEqual(await center.visibleRecent(member, ids), new Set(['4']));
    serviceAccess = true;
    sourceReaders.delete(member.id);
    assert.deepEqual(await center.visibleRecent(member, ids), new Set(['4']));
    marketHiddenIds.add(target.id);
    assert.deepEqual(await center.visibleRecent(member, ids), new Set());
  });

  await t.test('同源首版批准后只成为待关联候选，维护人核对并确认后才进入广场', async () => {
    for (const id of [firstRecordId, otherRecordId]) {
      store.save([{ id, type: 'Requirement', data: { nameZh: id } }]);
      store.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)').run('learning-' + id, owner.id, 'thread', id,
        'published', 1, '2026-12-08T00:00:00Z', JSON.stringify({ recordId: id, skill: { id: nativeSkills.get(id) } }));
    }
    const key = '7/restricted/first-source-acceptance';
    const saved = await center.saveDraft(owner, { recordId: firstRecordId, displayName: firstSkill.displayName,
      markdown: '---\nname: first-source-acceptance\ndescription: 核对来源验收\nmetadata:\n  version: 1.0.0\n---\n先核对原需求的验收条件。' });
    assert.deepEqual(await center.submit(owner, { id: saved.id, expectedRevision: saved.revision, recordId: firstRecordId }, () => owner),
      { status: 'PENDING' });
    assert.ok(!(await center.list(owner, '', firstRecordId)).skills.some(skill => skill.id === firstSkill.id));
    const association = () => store.db.prepare('SELECT recordId FROM skillhub_sources WHERE skillHubId=?').get('7');
    const decision = await center.decide(reviewer, { id: firstTask.id, action: 'approve' }, () => reviewer);
    assert.equal(association(), undefined);
    assert.equal(decision.status, 'PENDING_SOURCE_LINK');
    assert.ok(!(await center.list(owner, '')).skills.some(skill => skill.id === firstSkill.id));
    await assert.rejects(center.detail(owner, key), { status: 404 });
    await assert.rejects(center.star(owner, key, 'PUT'), { status: 404 });
    assert.ok((await center.list(owner, '', firstRecordId)).skills.some(skill => skill.id === firstSkill.id));
    const inspected = await center.detail(owner, key, firstRecordId);
    assert.equal(inspected.body, '先核对原需求的验收条件。');
    assert.equal(inspected.canAssociate, true);
    assert.equal(association(), undefined);
    assert.ok(!(await center.list(owner, '', otherRecordId)).skills.some(skill => skill.id === firstSkill.id));
    await assert.rejects(center.claim(owner, key, otherRecordId, () => owner, inspected.skill.versionId), { status: 409 });
    await assert.rejects(center.claim(reviewer, key, firstRecordId, () => reviewer, inspected.skill.versionId), { status: 403 });
    await assert.rejects(center.claim(owner, key, firstRecordId, () => owner, inspected.skill.versionId + 1), { status: 409 });
    assert.equal(association(), undefined);
    await center.claim(owner, key, firstRecordId, () => owner, inspected.skill.versionId);
    assert.equal(association().recordId, firstRecordId);
    assert.equal((await center.detail(owner, key, firstRecordId)).canAssociate, false);
    assert.ok((await center.list(owner, '')).skills.some(skill => skill.sourceRecordId === firstRecordId));
    assert.ok(!(await center.list(member, '')).skills.some(skill => skill.id === firstSkill.id));
  });
});
