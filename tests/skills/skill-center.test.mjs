import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createSkillCenter } from '../../server/skills/skill-center.mjs';
import { openStore } from '../../server/storage/store.mjs';

test('需求问法能找到目录第四项，服务按来源权限和每轮当前发布版读取正文', async t => {
  const owner = { id: 'qa.owner' }, member = { id: 'qa.member' }, reviewer = { id: 'qa.reviewer' }, recordId = 'REQ-验收条件';
  const store = openStore(':memory:', undefined, 'skill-center-test-password', { username: owner.id, name: '经办人' });
  t.after(() => store.close());
  store.db.prepare('INSERT INTO users(username) VALUES (?)').run(member.id);
  store.db.prepare('INSERT INTO users(username) VALUES (?)').run(reviewer.id);
  store.save([{ id: recordId, type: 'Requirement', data: {} }]);
  store.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)').run('learning', owner.id, 'thread', recordId,
    'published', 1, '2026-12-08T00:00:00Z', JSON.stringify({ recordId, skill: { id: 'native-1' } }));

  const catalog = ['人员排期', '采购比价', '成本核算', '需求验收条件核对'].map((displayName, index) => ({
    id: index + 1, namespace: 'delivery', slug: 'method-' + (index + 1), displayName, summary: displayName,
    status: 'ACTIVE', hidden: false, publishedVersion: { id: index + 11, version: '1.0.0', status: 'PUBLISHED' },
  }));
  const target = catalog[3], question = '请核对这条需求的验收条件';
  const protectedSkill = { ...target, id: 5, namespace: 'restricted', slug: 'acceptance-with-source', visibility: 'NAMESPACE_ONLY',
    publishedVersion: { id: 15, version: '1.0.0', status: 'PUBLISHED' } };
  const picked = '5/restricted/acceptance-with-source';
  const searches = [], contentReads = [], requests = [], logins = [];
  const sourceReaders = new Set([owner.id, reviewer.id]), marketHiddenIds = new Set();
  const serviceAccounts = { maintainer: { username: 'fixture-maintainer', password: 'fixture-maintainer-password' },
    reviewer: { username: 'fixture-reviewer', password: 'fixture-reviewer-password' } };
  let searchMatches = true, serviceAccess = true, searchUnavailable = false, brokenFileId;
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
      if (url.pathname === '/api/v1/authoring/drafts') return json([]);
    }
    if (req.headers.cookie?.includes('SESSION=fixture-reviewer') && url.pathname === '/api/web/reviews/scopes') return json([]);
    const user = req.headers.authorization === 'Bearer market-reader' ? { id: 'market-service' }
        : req.headers.authorization === 'Bearer service-reader' ? { id: 'source-service' } : null;
    if (!user) return res.writeHead(401).end();
    if (url.pathname === '/api/web/skills') {
      if (searchUnavailable) return res.writeHead(503).end();
      const query = url.searchParams.get('q');
      searches.push(query);
      if (url.searchParams.get('namespace') === 'restricted') return json({ items: user.id === 'source-service' && serviceAccess ? [protectedSkill] : [] });
      if (url.searchParams.get('namespace') !== 'delivery' || user.id !== 'market-service') return json({ items: [] });
      const results = query ? (searchMatches && query.includes('验收') ? [target] : []) : catalog;
      return json({ items: results.filter(skill => !marketHiddenIds.has(skill.id)) });
    }
    const skill = [...catalog, protectedSkill].find(item => item.id === Number(url.searchParams.get('skillId')));
    if (!skill) return res.writeHead(404).end();
    if (skill.id === protectedSkill.id ? user.id !== 'source-service' || !serviceAccess : user.id !== 'market-service') {
      return res.writeHead(403).end();
    }
    if (marketHiddenIds.has(skill.id)) return res.writeHead(404).end();
    const detail = '/api/v1/skills/' + skill.namespace + '/' + skill.slug;
    if (url.pathname === detail) return json(skill);
    const version = skill.publishedVersion.version;
    if (url.pathname === detail + '/versions/' + version + '/file' && url.searchParams.get('path') === 'SKILL.md') {
      if (skill.id === brokenFileId) return res.writeHead(503).end();
      contentReads.push({ user: user.id, id: skill.id, version });
      return res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        .end('---\nname: ' + skill.slug + '\n---\n' + skill.displayName + ' ' + version);
    }
    return res.writeHead(404).end();
  });
  await new Promise(resolve => hub.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { hub.closeAllConnections(); hub.close(resolve); }));
  const center = createSkillCenter(store, {
    url: 'http://127.0.0.1:' + hub.address().port, namespace: 'delivery', readToken: 'market-reader',
    sourceNamespace: 'restricted', sourceToken: 'service-reader', serviceAccounts,
  }, {
    canReadSource: (user, id) => sourceReaders.has(user.id) && id === recordId,
    canImport: user => user.id === owner.id,
    canReview: user => user.id === reviewer.id,
    canClaim: (user, id, entry) => user.id === owner.id && id === recordId && entry.skill.id === 'native-1',
  });
  const draft = { markdown: '---\nname: acceptance-check\ndescription: 验收核对\n---\n按原件核对。', source: '正式来源' };
  await t.test('研枢员工可直接查目录，维护和审核接口分别验证岗位', async () => {
    const { skills, ...access } = await center.list(member, '');
    assert.deepEqual(access, { canImport: false, canMaintain: false });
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

  searches.length = 0;
  const [matched] = await center.forTurn(owner, '', [], question);
  assert.deepEqual(searches.length, 1);
  assert.match(searches[0], /验收/u);
  assert.deepEqual([matched.id, matched.version, matched.body],
    ['skillhub-4-14', '1.0.0', '需求验收条件核对 1.0.0']);
  searches.length = 0;
  searchMatches = false;
  const ranked = await center.forTurn(owner, '', [], question);
  assert.match(searches[0], /验收/u);
  assert.equal(searches[1], '');
  assert.equal(ranked[0].id, matched.id);

  await center.claim(owner, picked, recordId, () => owner);
  const protectedReads = contentReads.filter(read => read.id === protectedSkill.id).length;
  assert.ok(!(await center.list(member, '')).skills.some(skill => skill.id === protectedSkill.id));
  await assert.rejects(center.forTurn(member, picked, [], question), { status: 404 });
  await assert.rejects(center.detail(member, picked), { status: 404 });
  assert.ok(!(await center.forTurn(member, '', [], question)).some(skill => skill.id === 'skillhub-5-15'));
  assert.equal(contentReads.filter(read => read.id === protectedSkill.id).length, protectedReads);
  assert.equal((await center.detail(owner, picked)).skill.sourceRecordId, recordId);

  await t.test('目录和来源收藏按研枢账号隔离，撤销来源权限后隐藏收藏', async () => {
    const publicTarget = '4/delivery/method-4';
    assert.deepEqual(await center.star(owner, publicTarget, 'PUT'), { starred: true });
    assert.deepEqual(await center.star(owner, picked, 'PUT'), { starred: true });
    assert.deepEqual((await center.list(owner, '', undefined, true)).skills.map(skill => skill.id), [target.id, protectedSkill.id]);
    assert.deepEqual(await center.star(member, publicTarget, 'GET'), { starred: false });
    assert.deepEqual((await center.list(member, '', undefined, true)).skills, []);
    assert.equal((await center.detail(member, publicTarget)).starred, false);
    sourceReaders.delete(owner.id);
    assert.deepEqual((await center.list(owner, '', undefined, true)).skills.map(skill => skill.id), [target.id]);
    sourceReaders.add(owner.id);
    assert.deepEqual(await center.star(owner, picked, 'DELETE'), { starred: false });
    assert.deepEqual(await center.star(owner, publicTarget, 'DELETE'), { starred: false });
  });

  protectedSkill.publishedVersion = { id: 45, version: '2.0.0', status: 'PUBLISHED' };
  searchMatches = true;
  await t.test('先按手选和自动召回的元数据筛选，只读本轮适用的正文', async () => {
    const available = [{ id: 'native-2', name: '此前确认的办理方法' }];
    for (const selected of [picked, '']) {
      let decisions = 0;
      const before = contentReads.length;
      const result = await center.forTurn(owner, selected, available, question, metadata => {
        decisions++;
        assert.deepEqual(metadata.filter(row => row.id === protectedSkill.id), [{
          id: protectedSkill.id, name: protectedSkill.displayName, description: protectedSkill.summary, selected: Boolean(selected),
        }]);
        assert.ok(metadata.some(row => row.id === target.id && !row.selected));
        return [];
      });
      assert.equal(decisions, 1);
      assert.deepEqual(result, available);
      assert.equal(contentReads.length, before);
    }
    const onlyAuto = await center.forTurn(owner, picked, [], question, () => [target.id, 9999]);
    assert.deepEqual(onlyAuto.map(row => row.id), [matched.id]);
    searchUnavailable = true;
    assert.deepEqual(await center.forTurn(member, '', available, question), available);
    assert.deepEqual(await center.list(member, ''), { canImport: false, canMaintain: false, skills: [],
      issue: '办理方法服务暂时不可用，请稍后重试' });
    const onlySelected = await center.forTurn(owner, picked, [], question, rows => rows.map(row => row.id));
    assert.deepEqual(onlySelected.map(row => row.id), ['skillhub-5-45']);
    searchUnavailable = false;
    brokenFileId = target.id;
    assert.deepEqual((await center.forTurn(owner, picked, [], question)).map(row => row.id), ['skillhub-5-45']);
    brokenFileId = undefined;
  });
  const [latest, automatic, ...rest] = await center.forTurn(owner, picked, [], question);
  assert.deepEqual([latest.id, latest.version, latest.body, latest.recordId], ['skillhub-5-45', '2.0.0', '需求验收条件核对 2.0.0', recordId]);
  assert.equal(automatic.id, matched.id);
  assert.deepEqual(rest, []);
  assert.ok(contentReads.some(read => read.user === 'source-service' && read.id === protectedSkill.id && read.version === '2.0.0'));
  const targetReads = contentReads.filter(read => read.id === protectedSkill.id).length;
  await assert.rejects(center.change(member, picked, 'pause', '试验', () => member), { status: 403 });
  await assert.rejects(center.change(owner, picked, 'pause', '试验', () => owner), { status: 403 });
  await center.change(reviewer, picked, 'pause', '调整验收范围', () => reviewer);
  await assert.rejects(center.forTurn(owner, picked, [], question, () => assert.fail('停用技能不可进入适用性判断')), { status: 404 });
  assert.ok(!(await center.forTurn(owner, '', [], question)).some(skill => skill.id === latest.id));
  await center.change(reviewer, picked, 'resume', '', () => reviewer);
  protectedSkill.publishedVersion.status = 'YANKED';
  await assert.rejects(center.forTurn(owner, picked, [], question), { status: 404 });
  assert.ok(!(await center.forTurn(owner, '', [], question)).some(skill => skill.id === latest.id));
  assert.equal(contentReads.filter(read => read.id === protectedSkill.id).length, targetReads);

  await t.test('近期保留已停用及归档方法，目录下架和来源撤权分别隐藏对应记录', async () => {
    protectedSkill.publishedVersion.status = 'PUBLISHED';
    sourceReaders.add(member.id);
    const publicTarget = '4/delivery/method-4', ids = new Set(['4', '5']);
    for (const action of ['pause', 'archive']) {
      await center.change(reviewer, publicTarget, action, '迭代办理方式', () => reviewer);
      await center.change(reviewer, picked, action, '迭代办理方式', () => reviewer);
      assert.deepEqual(await center.visibleRecent(member, ids), ids);
      const { skills } = await center.list(member, '');
      assert.ok(skills.every(skill => !ids.has(String(skill.id))));
      await assert.rejects(center.forTurn(member, picked, [], question), { status: 404 });
    }
    serviceAccess = false;
    assert.deepEqual(await center.visibleRecent(member, ids), new Set(['4']));
    serviceAccess = true;
    sourceReaders.delete(member.id);
    assert.deepEqual(await center.visibleRecent(member, ids), new Set(['4']));
    marketHiddenIds.add(target.id);
    assert.deepEqual(await center.visibleRecent(member, ids), new Set());
  });
});
