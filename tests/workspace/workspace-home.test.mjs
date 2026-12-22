import assert from 'node:assert/strict';
import test from 'node:test';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { createApp } from '../../server/index.mjs';
import { catalog } from '../../server/ontology/catalog.mjs';
import { titleOf, workflowStatus } from '../../src/api/api.js';
import { homeRouteFor } from '../../src/management/management.js';

test('管理统计的最近更新、关联状态和待办与当前岗位的完整视图一致', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialAdmin: { username: 'admin' } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/state?includeAudit=0&compactKnowledge=1';
  const records = new Map(app.store.records().map(item => [item.id, item]));
  const project = records.get('PRJ-A');
  project.data.securityLevel = 'restricted';
  const platform = records.get('REC-PLATFORM-001');
  platform.frozen = true;
  const recent = [project, records.get('REQ-017'), records.get('VER-012'), platform, records.get('TASK-031')];
  recent.forEach((item, index) => { item.updatedAt = '2026-12-0' + (5 - index) + 'T00:00:00Z'; });
  app.store.save(recent);

  for (const id of ['admin', 'viewer']) {
    const headers = { cookie: 'rd_session=' + app.store.createSession({ id }) };
    const read = async suffix => {
      const response = await fetch(base + suffix, { headers });
      assert.equal(response.status, 200);
      return response.json();
    };
    const full = await read('');
    const home = await read('&module=home');
    const visible = full.records.filter(item => !item.archived && !item.deleted);
    const expected = visible.filter(item => ['D02', 'D03', 'D04'].includes(homeRouteFor(item.type, catalog)))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 4);
    const rows = (list, all) => {
      const byId = Object.fromEntries(all.filter(item => !item.deleted).map(item => [item.id, item]));
      return list.map(item => [item.id, item.type, titleOf(item), titleOf(byId[item.data.ownedBy]),
        workflowStatus(item, byId[item.data.currentStatus])]);
    };
    assert.equal(home.workspaceModule, 'home');
    assert.equal(home.recentlyUpdated.some(item => item.id === project.id), id === 'admin');
    assert.ok(home.recentlyUpdated.every(item => !Object.hasOwn(item.data, 'description')));
    assert.deepEqual(rows(home.recentlyUpdated, home.records), rows(expected, full.records));
    assert.deepEqual(home.notifications, full.notifications);
    const pending = new Set(full.notifications.map(item => item.id));
    assert.deepEqual(home.records.filter(item => pending.has(item.id)), full.records.filter(item => pending.has(item.id)));
    assert.deepEqual(home.records.filter(item => !item.archived && !item.deleted).map(item => [item.id, item.type]),
      visible.map(item => [item.id, item.type]));
    if (id === 'viewer') {
      // 名称与权限不变，跨模块记录只有更新时间变化时，已知的引用摘要仍可能命中。
      platform.updatedAt = '2026-12-06T00:00:00Z';
      app.store.save([platform]);
      const refreshed = await read('&module=home&known=' + home.recordVersion);
      assert.equal(refreshed.recordVersion, home.recordVersion);
      assert.equal(refreshed.records, undefined);
      assert.equal(refreshed.recentlyUpdated[0].id, platform.id);
    }
  }
});
