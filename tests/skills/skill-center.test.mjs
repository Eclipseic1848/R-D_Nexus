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
  const target = catalog[3], picked = '4/delivery/method-4', question = '请核对这条需求的验收条件';
  const searches = [], contentReads = [];
  let searchMatches = true;
  const hub = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const user = req.headers.authorization === 'Bearer owner-test' ? owner
      : req.headers.authorization === 'Bearer member-test' ? member : null;
    if (!user) return res.writeHead(401).end();
    const json = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data }));
    if (url.pathname === '/api/cli/v1/auth/whoami') return json({ handle: user.id, displayName: user.id });
    if (url.pathname === '/api/web/skills') {
      const query = url.searchParams.get('q');
      searches.push(query);
      if (url.searchParams.get('namespace') !== 'delivery') return json({ items: [] });
      return json({ items: query ? (searchMatches && query.includes('验收') ? [target] : []) : catalog });
    }
    const skill = catalog.find(item => item.id === Number(url.searchParams.get('skillId')));
    if (!skill) return res.writeHead(404).end();
    const detail = '/api/v1/skills/delivery/' + skill.slug;
    if (url.pathname === detail) return json({ ...skill, canManageLifecycle: user.id === owner.id });
    const version = skill.publishedVersion.version;
    if (url.pathname === detail + '/versions/' + version + '/file' && url.searchParams.get('path') === 'SKILL.md') {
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
  }, {
    canReadSource: (user, id) => user.id === owner.id && id === recordId,
    canClaim: (user, id, entry) => user.id === owner.id && id === recordId && entry.skill.id === 'native-1',
  });
  await center.connect(owner, 'owner-test', () => owner);
  await center.connect(member, 'member-test', () => member);
  assert.ok((await center.list(member, '')).skills.some(skill => skill.id === target.id));
  await assert.rejects(center.claim(member, picked, recordId, () => member), { status: 403 });
  await center.claim(owner, picked, recordId, () => owner);

  searches.length = 0;
  const [matched] = await center.forTurn(owner, '', [], question);
  assert.deepEqual(searches.length, 1);
  assert.match(searches[0], /验收/u);
  assert.deepEqual([matched.id, matched.version, matched.body, matched.recordId],
    ['skillhub-4-14', '1.0.0', '需求验收条件核对 1.0.0', recordId]);
  searches.length = 0;
  searchMatches = false;
  const ranked = await center.forTurn(owner, '', [], question);
  assert.match(searches[0], /验收/u);
  assert.equal(searches[1], '');
  assert.equal(ranked[0].id, matched.id);

  assert.ok(!(await center.list(member, '')).skills.some(skill => skill.id === target.id));
  await assert.rejects(center.forTurn(member, picked, [], question), { status: 404 });
  assert.ok(!(await center.forTurn(member, '', [], question)).some(skill => skill.name === target.displayName));
  assert.ok(!contentReads.some(read => read.user === member.id && read.id === target.id));

  target.publishedVersion = { id: 45, version: '2.0.0', status: 'PUBLISHED' };
  const [latest] = await center.forTurn(owner, picked, [], question);
  assert.deepEqual([latest.id, latest.version, latest.body], ['skillhub-4-45', '2.0.0', '需求验收条件核对 2.0.0']);
  assert.deepEqual(contentReads.at(-1), { user: owner.id, id: target.id, version: '2.0.0' });
  const targetReads = contentReads.filter(read => read.id === target.id).length;
  target.publishedVersion.status = 'YANKED';
  await assert.rejects(center.forTurn(owner, picked, [], question), { status: 404 });
  assert.ok(!(await center.forTurn(owner, '', [], question)).some(skill => skill.id === latest.id));
  assert.equal(contentReads.filter(read => read.id === target.id).length, targetReads);
});
