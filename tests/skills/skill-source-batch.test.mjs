import assert from 'node:assert/strict';
import test from 'node:test';
import { createSkillCenter } from '../../server/skills/skill-center.mjs';
import { openStore } from '../../server/storage/store.mjs';

test('来源目录和收藏按批次核对，等待服务时撤权、换版和跨账号读取不会复用上次结果', async t => {
  const user = { id: 'owner' }, registry = 'http://127.0.0.1:1';
  const store = openStore(':memory:', undefined, 'skill-source-batch-test', { username: user.id, name: '经办人' });
  t.after(() => store.close());
  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: i + 1, namespace: 'restricted', slug: 'item-' + i, displayName: 'item-' + i, visibility: 'NAMESPACE_ONLY',
    status: 'ACTIVE', hidden: false, publishedVersion: { id: i + 20, version: '1.0.0', status: 'PUBLISHED' },
  }));
  const allowed = new Map();
  store.save(rows.map(row => ({ id: 'R' + row.id, type: 'Requirement', data: { nameZh: row.slug } })));
  for (const row of rows) {
    const recordId = 'R' + row.id;
    allowed.set(recordId, '技能' + row.id);
    store.db.prepare('INSERT INTO skillhub_sources(skillHubId,recordId,registry,namespace,slug,registryVersionId,nativeSkillId) VALUES(?,?,?,?,?,?,?)')
      .run(String(row.id), recordId, registry, row.namespace, row.slug, String(row.publishedVersion.id), 'native' + row.id);
    store.db.prepare('INSERT INTO skill_source_stars VALUES (?,?,?)').run(user.id, registry, String(row.id));
  }
  let checks = 0, revoke;
  t.mock.method(globalThis, 'fetch', async url => {
    const params = new URL(url).searchParams;
    const data = params.has('skillId') ? rows.find(row => row.id === Number(params.get('skillId')))
      : { items: params.get('namespace') === 'restricted' ? rows : [] };
    if (revoke) allowed.delete(revoke);
    return Response.json({ code: 0, data });
  });
  function publishedSources(actor) {
    checks++;
    return actor.id === user.id ? new Map(allowed) : new Map();
  }
  const center = createSkillCenter(store, {
    url: registry, namespace: 'delivery', readToken: 'market-reader', sourceNamespace: 'restricted', sourceToken: 'source-reader',
  }, {
    canReview: () => false, canImport: () => false, publishedSources,
    canReadSource: (actor, id) => publishedSources(actor).has(id), sourceSkillName: (actor, id) => publishedSources(actor).get(id),
  });
  revoke = 'R8';
  const catalog = await center.list(user, '');
  assert.equal(catalog.skills.length, 7);
  assert.equal(catalog.skills[0].displayName, '技能1');
  assert.equal(checks, 2);
  assert.deepEqual((await center.list({ id: 'other' }, '')).skills, []);
  checks = 0;
  revoke = 'R7';
  rows[0].publishedVersion = { id: 100, version: '2.0.0', status: 'PUBLISHED' };
  const saved = await center.list(user, '', null, true);
  assert.equal(saved.skills.length, 6);
  assert.ok(saved.skills.every(row => row.starred && row.id < 7));
  assert.equal(saved.skills.find(row => row.id === 1).versionId, 100);
  assert.ok(checks <= 3);
});
