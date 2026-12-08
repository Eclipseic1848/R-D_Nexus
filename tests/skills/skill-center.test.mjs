import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createSkillCenter } from '../../server/skills/skill-center.mjs';
import { openStore } from '../../server/storage/store.mjs';

test('需求问法能找到目录第四项，服务按来源权限和每轮当前发布版读取正文', async t => {
  const owner = { id: 'qa.owner' }, member = { id: 'qa.member' }, recordId = 'REQ-验收条件';
  const store = openStore(':memory:', undefined, 'skill-center-test-password', { username: owner.id, name: '经办人' });
  t.after(() => store.close());
  store.db.prepare('INSERT INTO users(username) VALUES (?)').run(member.id);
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
  const searches = [], contentReads = [];
  const sourceReaders = new Set([owner.id]), memberHiddenIds = new Set();
  let searchMatches = true, serviceAccess = true, searchUnavailable = false, brokenFileId;
  const hub = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const user = req.headers.authorization === 'Bearer owner-test' ? owner
      : req.headers.authorization === 'Bearer member-test' ? member
        : req.headers.authorization === 'Bearer service-reader' ? { id: 'source-service' } : null;
    if (!user) return res.writeHead(401).end();
    const json = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data }));
    if (url.pathname === '/api/cli/v1/auth/whoami') return json({ handle: user.id, displayName: user.id });
    if (url.pathname === '/api/v1/me/namespaces') return json(user.id === owner.id ?
      ['delivery', 'restricted'].map(slug => ({ slug, currentUserRole: 'ADMIN', status: 'ACTIVE' })) : []);
    if (url.pathname === '/api/web/skills') {
      if (searchUnavailable) return res.writeHead(503).end();
      const query = url.searchParams.get('q');
      searches.push(query);
      if (url.searchParams.get('namespace') === 'restricted') return json({ items: user.id === member.id ? [] : [protectedSkill] });
      if (url.searchParams.get('namespace') !== 'delivery') return json({ items: [] });
      const results = query ? (searchMatches && query.includes('验收') ? [target] : []) : catalog;
      return json({ items: results.filter(skill => user.id !== member.id || !memberHiddenIds.has(skill.id)) });
    }
    const skill = [...catalog, protectedSkill].find(item => item.id === Number(url.searchParams.get('skillId')));
    if (!skill) return res.writeHead(404).end();
    if (skill.id === protectedSkill.id && (user.id === member.id || (user.id === 'source-service' && !serviceAccess))) return res.writeHead(403).end();
    const detail = '/api/v1/skills/' + skill.namespace + '/' + skill.slug;
    if (url.pathname === detail) return json({ ...skill, canManageLifecycle: user.id === owner.id });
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
    url: 'http://127.0.0.1:' + hub.address().port, namespace: 'delivery', tokenKey: '72'.repeat(32),
    sourceNamespace: 'restricted', sourceToken: 'service-reader',
  }, {
    canReadSource: (user, id) => sourceReaders.has(user.id) && id === recordId,
    canClaim: (user, id, entry) => user.id === owner.id && id === recordId && entry.skill.id === 'native-1',
  });
  await center.connect(owner, 'owner-test', () => owner);
  await center.connect(member, 'member-test', () => member);
  await assert.rejects(center.saveDraft(owner, {
    markdown: '---\nname: acceptance-check\ndescription: 验收核对\n---\n按[核对步骤](<references/验收 要点.md>)办理。',
  }, {}), error => error.status === 400 && error.message.includes('references/验收 要点.md'));
  assert.ok((await center.list(member, '')).skills.some(skill => skill.id === target.id));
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
  assert.ok(!(await center.list(member, '')).skills.some(skill => skill.id === protectedSkill.id));
  await assert.rejects(center.forTurn(member, picked, [], question), { status: 404 });
  await assert.rejects(center.detail(member, picked), { status: 404 });
  assert.ok(!(await center.forTurn(member, '', [], question)).some(skill => skill.id === 'skillhub-5-15'));
  assert.ok(!contentReads.some(read => read.user === member.id && read.id === protectedSkill.id));
  assert.equal((await center.detail(owner, picked)).skill.sourceRecordId, recordId);
  assert.deepEqual(await center.star(owner, picked, 'PUT'), { starred: true });
  assert.deepEqual(await center.star(owner, picked, 'DELETE'), { starred: false });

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
  await center.change(owner, picked, 'pause', '调整验收范围', () => owner);
  await assert.rejects(center.forTurn(owner, picked, [], question, () => assert.fail('停用技能不可进入适用性判断')), { status: 404 });
  assert.ok(!(await center.forTurn(owner, '', [], question)).some(skill => skill.id === latest.id));
  await center.change(owner, picked, 'resume', '', () => owner);
  protectedSkill.publishedVersion.status = 'YANKED';
  await assert.rejects(center.forTurn(owner, picked, [], question), { status: 404 });
  assert.ok(!(await center.forTurn(owner, '', [], question)).some(skill => skill.id === latest.id));
  assert.equal(contentReads.filter(read => read.id === protectedSkill.id).length, targetReads);

  await t.test('近期保留已停用及归档方法，分别撤销目录和来源权限后隐藏对应记录', async () => {
    protectedSkill.publishedVersion.status = 'PUBLISHED';
    sourceReaders.add(member.id);
    const publicTarget = '4/delivery/method-4', ids = new Set(['4', '5']);
    for (const action of ['pause', 'archive']) {
      await center.change(owner, publicTarget, action, '迭代办理方式', () => owner);
      await center.change(owner, picked, action, '迭代办理方式', () => owner);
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
    memberHiddenIds.add(target.id);
    assert.deepEqual(await center.visibleRecent(member, ids), new Set());
  });
});
