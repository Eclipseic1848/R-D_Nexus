import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './fixture.mjs';
import { inspectAnnualDatabase } from '../../scripts/annual/verify-coverage.mjs';

test('按已导入批次核对当前有效账号的待办与填报交集，单列离岗分配且不改库', t => {
  const dir = mkdtempSync(join(tmpdir(), 'annual-coverage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'annual.sqlite');
  const db = new DatabaseSync(file);
  const { roster, rows } = fixture();
  const task = rows.find(row => row.type === 'Task');
  const [batch] = task.data.sourcedFrom;
  db.exec(`
    CREATE TABLE records(id TEXT, json TEXT);
    CREATE TABLE record_batch_archives(record_id TEXT, audit_id INTEGER);
    CREATE TABLE audit(id INTEGER PRIMARY KEY, subject TEXT, action TEXT, result TEXT, actor TEXT);
    CREATE TABLE users(username TEXT PRIMARY KEY, personId TEXT, role TEXT, managementOrgId TEXT, active INTEGER, expiresAt INTEGER);
    CREATE TABLE work_report_drafts(username TEXT, workday TEXT, json TEXT, PRIMARY KEY(username, workday));
    INSERT INTO users VALUES ('member','PERSON-CHEN','member',NULL,1,NULL),('old','former','member',NULL,0,NULL),('expired','other','member',NULL,1,1);
  `);
  const audit = db.prepare("INSERT INTO audit(subject,action,result,actor) VALUES (?, ?, ?, ?)");
  audit.run(batch, 'plan.populate', '成功', 'admin');
  audit.run(task.id, 'task.complete', '成功', 'member');
  audit.run(task.id, 'task.return', '成功', 'manager');
  audit.run('unrelated', 'task.complete', '成功', 'member');
  audit.run(task.id, 'task.complete', '失败', 'member');
  audit.run('log', 'worklog.submit', '成功', 'member');
  audit.run('log', 'worklog.return', '成功', 'manager');
  audit.run('log', 'worklog.submit', '成功', 'member');
  audit.run('log', 'worklog.confirm', '成功', 'manager');
  const make = (id, data) => ({ ...task, id, data: { ...task.data, entityId: id, ...data } });
  const add = db.prepare('INSERT INTO records VALUES (?,?)');
  add.run('log', JSON.stringify({ id: 'log', type: 'WorkLog', data: { workFor: task.id } }));
  for (const row of [...roster, ...rows, make('prior', { ownedBy: 'former' }), make('ignore', { isSynthetic: false }),
    make('unrelated', { sourcedFrom: ['another'] })]) add.run(row.id, JSON.stringify(row));
  db.prepare('INSERT INTO work_report_drafts VALUES (?,?,?)').run('member','2026-11-05',
    JSON.stringify({ rows: [{ workId: task.id }, { workId: 'prior' }, { workId: 'unrelated' }] }));
  db.close();
  const before = readFileSync(file);
  const result = inspectAnnualDatabase(file);
  assert.equal(result.tasks, 2);
  assert.equal(result.accounts, 1);
  assert.equal(result.withoutActiveOwner, 1);
  assert.deepEqual(result.withoutActiveOwnerByStatus, { 待处理: 1 });
  assert.deepEqual(result.workflows.task, { submitted: 1, returned: 1, resubmitted: 0, confirmedByOther: 0 });
  assert.deepEqual(result.workflows.worklog, { submitted: 1, returned: 1, resubmitted: 1, confirmedByOther: 1 });
  assert.deepEqual(result.roles.member, { accounts: 1, assigned: 1, actionable: 1, reportable: 1,
    sameTask: 1, months: 0, draftRows: 2, otherAssignee: 1 });
  assert.throws(() => inspectAnnualDatabase(file, 'unrelated'), /来源批次/u);
  assert.deepEqual(readFileSync(file), before);
});
