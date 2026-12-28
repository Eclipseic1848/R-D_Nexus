import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { retiredAssignments } from '../../scripts/annual/retired-assignments.mjs';

function sample(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE audit (id INTEGER PRIMARY KEY, subject TEXT, action TEXT, result TEXT);'
    + 'CREATE TABLE audit_subjects(audit_id INTEGER, subject TEXT); CREATE TABLE users(personId TEXT);'
    + 'CREATE TABLE work_report_drafts(json TEXT); CREATE TABLE assistant_threads(json TEXT);'
    + "INSERT INTO audit VALUES (1,'batch','plan.populate','成功');"
    + "INSERT INTO audit_subjects VALUES (1,'task'),(1,'allocation')");
  const source = { sourcedFrom: ['batch'], isSynthetic: true };
  const rows = [
    { type: 'Person', id: 'owner', archived: true, data: {} },
    { type: 'ControlledConcept', id: 'state', data: { nameZh: '待处理' } },
    { type: 'Task', id: 'task', data: { ...source, currentStatus: 'state', ownedBy: 'owner' } },
    { type: 'WorkAllocation', id: 'allocation', data: { ...source, workFor: 'task', workAssignee: 'owner' } },
  ].map(row => ({ ...row, version: 1, data: { ...row.data, entityId: row.id } }));
  return { db, rows, read: () => retiredAssignments(db, rows, 'batch') };
}

test('只选已封存且无账号人员名下的未办年度安排及同批排期，不触及完成历史', t => {
  const { rows, read, db } = sample(t);
  const before = structuredClone(rows);
  assert.deepEqual(read(), [{ task: 'task', allocations: ['allocation'] }]);
  assert.deepEqual(rows, before);
  rows[1].data.nameZh = '进行中';
  assert.equal(read().length, 1);
  rows[1].data.nameZh = '已完成';
  assert.deepEqual(read(), []);
  rows[1].data.nameZh = '待处理';
  db.exec("INSERT INTO users VALUES ('owner')");
  assert.deepEqual(read(), []);
});

test('有关联业务、后续办理、来源不符或人员仍有效时整组保留', t => {
  for (const alter of [
    r => { r[0].archived = false; },
    r => { r[2].version++; },
    r => { r[2].data.isSynthetic = false; },
    r => { r[3].data.sourcedFrom = ['other']; },
    r => { r[3].data.workAssignee = 'another'; },
    r => { r[3].data.isSynthetic = false; },
    r => r.push({ id: 'work', type: 'WorkLog', data: { workFor: 'task' } }),
    r => r.push({ id: 'ref', type: 'Issue', data: { affects: ['allocation'] } }),
  ]) {
    const { read, rows } = sample(t);
    alter(rows);
    assert.deepEqual(read(), []);
  }
  for (const sql of [
    "DELETE FROM audit_subjects WHERE subject='allocation'",
    "INSERT INTO audit VALUES(2,'task','task.start','成功')",
    "INSERT INTO audit VALUES(2,'other','task.start','成功'); INSERT INTO audit_subjects VALUES(2,'task')",
    "INSERT INTO work_report_drafts VALUES ('{\"rows\":[{\"workId\":\"task\"}]}')",
    "INSERT INTO assistant_threads VALUES ('{\"basis\":[\"allocation\"]}')",
  ]) {
    const { read, db } = sample(t);
    db.exec(sql);
    assert.deepEqual(read(), []);
  }
});
