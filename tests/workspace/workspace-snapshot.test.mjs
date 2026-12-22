import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { previewVersionReader } from '../../server/assistants/assistant-stream.mjs';
import { createApp } from '../../server/index.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { createWorkspaceSnapshotReader } from '../../server/workspace/record-snapshot.mjs';

test('工作区连续读取只加载一次原始记录，换岗或跨过授权截止日立即按新范围返回', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-18T23:59:59+08:00') });
  const seed = () => [
    { id: 'knowledge', type: 'KnowledgeItem', data: { nameZh: '内部材料', securityLevel: 'restricted' } },
    { id: 'active', type: 'ControlledConcept', data: { nameZh: '已生效' } },
    { id: 'POLICY-KNOWLEDGE-READ', type: 'PermissionPolicy', data: { nameZh: '阅读授权' } },
    { id: 'grant', type: 'AccessGrant', data: { nameZh: '限时阅读', policyOfGrant: ['POLICY-KNOWLEDGE-READ'],
      assignmentScope: 'knowledge', assignmentAgent: 'PERSON-CHEN', currentStatus: 'active', effectiveTo: '2026-11-19' } },
  ];
  const app = createApp({ filename: ':memory:', seed, initialPassword: randomBytes(16).toString('hex') });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const reads = t.mock.method(app.store, 'records');
  const member = app.store.createSession({ id: 'member' });
  const viewer = app.store.createSession({ id: 'viewer' });
  const url = 'http://127.0.0.1:' + app.server.address().port + '/api/state?includeAudit=0&module=D02&known=';
  const get = (session, known = '') => fetch(url + known, { headers: { cookie: 'rd_session=' + session } });
  const first = await (await get(member)).json();
  assert.ok(first.records.some(r => r.id === 'knowledge'));
  const other = await (await get(viewer, first.recordVersion)).json();
  assert.ok(!other.records.some(r => r.id === 'knowledge'));
  t.mock.timers.tick(1000);
  const expired = await (await get(member, first.recordVersion)).json();
  assert.ok(!expired.records.some(r => r.id === 'knowledge'));
  assert.equal(reads.mock.callCount(), 1);
  t.mock.timers.tick(8 * 3600000);
  assert.equal((await get(member)).status, 401);
});

test('原始记录快照只读，隔离未提交的修改并识别本地和外部连接的提交', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-workspace-'));
  const file = join(dir, 'workspace.sqlite');
  const row = nameZh => ({ id: 'task', type: 'Task', data: { nameZh, addressesRequirement: ['requirement'] } });
  const store = openStore(file, () => [row('原始任务')], randomBytes(16).toString('hex'));
  const other = new DatabaseSync(file);
  t.after(() => {
    other.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const read = createWorkspaceSnapshotReader(store.db, previewVersionReader(store.db), store.records);
  const before = read();
  assert.throws(() => before.records.pop(), TypeError);
  assert.throws(() => before.records[0].data.addressesRequirement.push('other'), TypeError);
  assert.throws(() => store.transaction(() => {
    store.save([row('尚未提交')]);
    assert.equal(read().records[0].data.nameZh, '尚未提交');
    throw new Error('回滚');
  }), /回滚/);
  assert.strictEqual(read(), before);
  store.transaction(() => store.save([row('本地提交')]));
  const committed = read();
  assert.notEqual(committed.id, before.id);
  assert.equal(committed.records[0].data.nameZh, '本地提交');
  other.prepare('UPDATE records SET json=? WHERE id=?').run(JSON.stringify(row('外部提交')), 'task');
  const updated = read();
  assert.notEqual(updated.id, committed.id);
  assert.equal(updated.records[0].data.nameZh, '外部提交');
  assert.strictEqual(read(), updated);
});
