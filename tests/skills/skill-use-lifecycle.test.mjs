import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillUseLifecycle } from '../../server/skills/skill-use-lifecycle.ts';
import { openStore } from '../../server/storage/store.mjs';

function setup(t) {
  const store = openStore(':memory:', undefined, 'skillhub-test-password', { username: 'qa.admin', name: '验收管理员' });
  t.after(() => store.close());
  return { store, lifecycle: createSkillUseLifecycle(store) };
}

const registry = 'https://registry.example.test';
const method = { registry, skillHubId: 14, versionId: 31, actor: 'reviewer' };

test('停用与恢复分别只记一次审计，同名技能在不同注册中心独立', t => {
  const { store, lifecycle } = setup(t);
  const pause = { ...method, action: 'pause', reason: '需核对新验收标准' };
  const resume = { ...method, action: 'resume', reason: '验收标准已核对' };
  assert.equal(lifecycle.get(registry, 14), null);
  assert.throws(() => lifecycle.change(resume), { status: 409 });
  assert.throws(() => lifecycle.change({ ...pause, reason: ' ' }), { status: 400 });
  const paused = lifecycle.change(pause);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.versionId, 31);
  assert.equal(paused.actor, 'reviewer');
  assert.equal(paused.reason, pause.reason);
  assert.ok(Number.isFinite(Date.parse(paused.changedAt)));
  assert.deepEqual(lifecycle.get(registry, '14'), paused);
  assert.equal(lifecycle.get('https://second.example.test', 14), null);
  assert.deepEqual(lifecycle.change({ ...pause, actor: 'another' }), paused);
  assert.throws(() => lifecycle.change({ ...resume, versionId: 32 }), { status: 409 });
  assert.deepEqual(lifecycle.get(registry, 14), paused);
  assert.equal(lifecycle.change(resume), null);
  assert.equal(lifecycle.change(resume), null);
  assert.equal(lifecycle.get(registry, 14), null);
  const rows = store.db.prepare("SELECT actor, action, detail FROM audit WHERE action LIKE 'skill.use.%' ORDER BY id").all();
  assert.deepEqual(rows.map(row => [row.actor, row.action]), [['reviewer', 'skill.use.pause'], ['reviewer', 'skill.use.resume']]);
  assert.match(rows[0].detail, /31.*需核对新验收标准/u);
  assert.match(rows[1].detail, /31.*验收标准已核对/u);
});

test('只能从停用归档，保留停用版并拒绝归档后的恢复和重启', t => {
  const { store, lifecycle } = setup(t);
  const archive = { ...method, action: 'archive', versionId: 32, reason: '该流程已退役' };
  assert.throws(() => lifecycle.change(archive), { status: 409 });
  lifecycle.change({ ...method, action: 'pause', reason: '暂停该流程' });
  assert.throws(() => lifecycle.change({ ...method, action: 'pause', versionId: 32, reason: '改停新版' }), { status: 409 });
  const archived = lifecycle.change(archive);
  assert.equal(archived.status, 'archived');
  assert.equal(archived.versionId, 31);
  assert.deepEqual(lifecycle.change(archive), archived);
  assert.deepEqual(lifecycle.get(registry, 14), archived);
  for (const action of ['pause', 'resume']) {
    assert.throws(() => lifecycle.change({ ...method, action, reason: '申请重新使用' }), { status: 409 });
  }
  assert.equal(store.db.prepare("SELECT count(*) AS total FROM audit WHERE action='skill.use.archive'").get().total, 1);
});

test('审计写入失败时同步撤销停用', t => {
  const { store, lifecycle } = setup(t);
  store.db.exec(`CREATE TRIGGER fail_skill_audit BEFORE INSERT ON audit WHEN NEW.action='skill.use.pause'
    BEGIN SELECT RAISE(ABORT, '测试审计不可写'); END`);
  assert.throws(() => lifecycle.change({ ...method, action: 'pause', reason: '暂停核查' }), /测试审计不可写/u);
  assert.equal(lifecycle.get(registry, method.skillHubId), null);
});
