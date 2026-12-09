import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillFavorites } from '../../server/skills/skill-favorites.ts';
import { createSkillHubAccounts } from '../../server/skills/skillhub-accounts.ts';
import { SkillHubError } from '../../server/skills/skillhub.ts';
import { openStore } from '../../server/storage/store.mjs';

const registry = 'https://skillhub.test', namespace = 'delivery', tokenKey = '83'.repeat(32);
const owner = { id: 'qa.owner' }, member = { id: 'qa.member' };

function fixture(t, upstream) {
  const store = openStore(':memory:', undefined, 'test-skill-favorite-migration', { username: owner.id, name: '维护人' });
  t.after(() => store.close());
  store.db.prepare('INSERT INTO users(username) VALUES (?)').run(member.id);
  createSkillHubAccounts(store, tokenKey, registry).connect(owner.id, { userId: 'legacy-account', displayName: '旧账户' }, 'legacy-fixture');
  const favoriteImports = store.db.prepare('SELECT username FROM skill_favorite_imports WHERE registry=?');
  const hub = {
    async searchPage(query, supplied, space, size, page) {
      assert.deepEqual([query, supplied, space, size], ['', 'legacy-fixture', namespace, 60]);
      return upstream(page);
    },
    async star(id, supplied, method = 'GET') {
      assert.equal(method, 'GET');
      assert.equal(supplied, 'legacy-fixture');
      assert.notEqual(id, 200);
      return id !== 3;
    },
  };
  return { store, hub, favorites: createSkillFavorites(store, { registry, namespace, tokenKey, hub }),
    imported: () => favoriteImports.all(registry).map(row => row.username) };
}

test('旧广场收藏跨页迁移一次，保留来源收藏并隔离其他用户', async t => {
  const pages = [];
  const { favorites, imported } = fixture(t, page => {
    pages.push(page);
    return page === 0 ? { skills: [{ id: 1, namespace }, { id: 200, namespace: 'sources' }], more: true }
      : { skills: [{ id: 2, namespace }, { id: 3, namespace }], more: false };
  });
  favorites.favorite(owner, 200, 'PUT');
  await Promise.all([favorites.importLegacy(owner), favorites.importLegacy(owner), favorites.importLegacy(member)]);
  assert.deepEqual(favorites.ids(owner), new Set(['1', '2', '200']));
  assert.deepEqual(favorites.ids(member), new Set());
  assert.deepEqual(pages, [0, 1]);
  assert.deepEqual(imported(), [owner.id]);
  assert.equal(favorites.favorite(owner, 1, 'DELETE'), false);
  await favorites.importLegacy(owner);
  assert.deepEqual(favorites.ids(owner), new Set(['2', '200']));
  assert.deepEqual(pages, [0, 1]);
});

test('暂时失败保留本地收藏，重试完成后不会恢复期间取消的收藏', async t => {
  let unavailable = true, calls = 0;
  const { favorites, store, imported } = fixture(t, page => {
    calls++;
    if (page === 0) return { skills: [{ id: 1, namespace }, { id: 2, namespace }], more: true };
    if (unavailable) throw new SkillHubError(503);
    return { skills: [{ id: 4, namespace }], more: false };
  });
  favorites.favorite(owner, 2, 'PUT');
  favorites.favorite(owner, 200, 'PUT');
  await favorites.importLegacy(owner);
  assert.deepEqual(favorites.ids(owner), new Set(['2', '200']));
  assert.deepEqual(imported(), []);
  assert.equal(favorites.favorite(owner, 2, 'DELETE'), false);
  unavailable = false;
  await favorites.importLegacy(owner);
  assert.deepEqual(imported(), [owner.id]);
  assert.deepEqual(favorites.ids(owner), new Set(['1', '4', '200']));
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM skill_favorite_removals').get().count, 0);
  assert.equal(calls, 4);
});

test('旧访问失效、缺密钥和切换注册中心时仍可使用当前收藏', async t => {
  for (const status of [401, 403]) {
    let calls = 0;
    const { favorites, store, hub, imported } = fixture(t, () => {
      calls++;
      throw new SkillHubError(status);
    });
    const noKey = createSkillFavorites(store, { registry, namespace, hub });
    const otherRegistry = createSkillFavorites(store, { registry: 'https://other.test', namespace, tokenKey, hub });
    noKey.favorite(owner, 200, 'PUT');
    assert.equal(otherRegistry.favorite(owner, 200, 'GET'), false);
    await Promise.all([noKey.importLegacy(owner), otherRegistry.importLegacy(owner)]);
    assert.equal(calls, 0);
    assert.deepEqual(imported(), []);
    await favorites.importLegacy(owner);
    await favorites.importLegacy(owner);
    assert.deepEqual(imported(), [owner.id]);
    assert.equal(calls, 1);
    assert.equal(favorites.favorite(owner, 200, 'GET'), true);
    assert.equal(favorites.favorite(owner, 5, 'PUT'), true);
  }
});
