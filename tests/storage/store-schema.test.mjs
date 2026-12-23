import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { migrateStoreSchema } from '../../server/storage/store-schema.ts';
import { openStore } from '../../server/storage/store.mjs';
import { createWorkbenchTools } from '../../server/workbench/workbench-tools.ts';
import { assistantReply } from '../../server/assistants/assistant.mjs';

const password = randomBytes(18).toString('base64url');
const schemaVersion = db => db.prepare('PRAGMA user_version').get().user_version;
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map(item => item.name);

async function legacyPath(t) {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'rd-nexus-schema-'));
  t.after(async () => {
    const path = await realpath(directory);
    assert.equal(dirname(path), parent);
    assert.match(basename(path), /^rd-nexus-schema-/u);
    await rm(path, { recursive: true, force: true });
  });
  return join(directory, 'work.sqlite');
}

test('批次封存只影响选中的记录，原文、冻结状态和既有归档可独立回查', () => {
  const rows = ['R-1', 'R-2', 'R-3'].map(id => ({
    id, type: 'Requirement', data: { nameZh: '同名需求' }, frozen: id === 'R-1', archived: id === 'R-3',
  }));
  const store = openStore(':memory:', () => rows, password);
  try {
    const { db } = store;
    const originals = () => db.prepare('SELECT json FROM records ORDER BY rowid').all();
    const before = originals();
    store.audit('maintenance', 'record.archive', 'R-1', '成功');
    const batch = db.prepare('SELECT id FROM audit').get().id;
    const add = db.prepare('INSERT INTO record_batch_archives(record_id,audit_id) VALUES(?,?)');
    assert.throws(() => add.run('R-4', batch), /FOREIGN KEY/);
    add.run('R-1', batch);
    assert.deepEqual(store.records(), [{ ...rows[0], archived: true }, rows[1], rows[2]]);
    assert.deepEqual(originals(), before);
    db.prepare('DELETE FROM record_batch_archives WHERE audit_id=?').run(batch);
    assert.deepEqual(store.records(), rows);
  } finally {
    store.close();
  }
});

test('批次封存隔离专属办理和来源，保留共用记录、人员及历史原件', async () => {
  const row = (id, type, data) => ({ id, type, data: { nameZh: id, ...data }, frozen: true, archived: false });
  const source = (id, sourceKey) => row(id, 'SourceRecord', { sourceKey, sourceOfRecord: 'RD-SOURCE-WORKFLOW', isSynthetic: false });
  const records = [
    source('RD-ORIGIN-AUDIT', 'audit'), source('RD-ORIGIN-TASK', 'task'),
    row('audit', 'AuditRecord', { auditFor: ['task', 'run'] }),
    row('run', 'ActionExecution', { aboutEntity: ['task'], ownedBy: 'owner' }),
    row('state', 'StateRecord', { stateOf: 'task' }),
    row('approval', 'Approval', { reviews: 'task' }),
    row('decision', 'Decision', { decisionAbout: 'task', ownedBy: 'owner' }),
    row('task', 'Task', { ownedBy: 'owner' }),
    row('owner', 'Person', {}), row('req', 'Requirement', { ownedBy: 'owner' }),
    row('shared', 'ActionExecution', { aboutEntity: ['task', 'req'] }),
    row('mixed', 'AuditRecord', { auditFor: ['task', 'shared'] }),
    row('other', 'Decision', { decisionAbout: 'req', ownedBy: 'owner' }),
    source('RD-ORIGIN-OTHER', 'other'), source('external', 'task'),
    row('empty', 'StateRecord', { stateOf: [] }),
  ];
  const store = openStore(':memory:', () => records, password);
  try {
    store.audit('maintenance', 'record.archive', 'task', '成功');
    store.db.exec("INSERT INTO record_batch_archives SELECT 'task',id FROM audit");
    const rows = store.records();
    const { tools } = createWorkbenchTools({ records: rows, desk: {} });
    const search = tools.find(tool => tool.name === 'search_business_records');
    assert.deepEqual((await search.execute({ type: 'Decision' })).itemIds, ['other']);
    assert.deepEqual((await search.execute({ type: 'SourceRecord' })).itemIds, ['RD-ORIGIN-OTHER', 'external']);
    const impact = assistantReply({ records: rows, user: { role: 'admin' }, capabilityId: 'requirement.impact',
      message: '查看关联', contextId: 'req', canRead: () => true });
    assert.ok(impact.references.some(ref => ref.id === 'other'));
    assert.ok(!impact.references.some(ref => ref.id === 'decision'));
    assert.deepEqual(rows.filter(r => r.archived).map(r => r.id), records.slice(0, 8).map(r => r.id));
    store.db.exec('DELETE FROM record_batch_archives');
    assert.deepEqual(store.records(), records);
  } finally {
    store.close();
  }
});

test('全新工作库记录迁移版本，真实附件查询和查重均可使用索引', async () => {
  const store = openStore(':memory:', undefined, password, { username: 'qa.admin', name: '验收管理员' });
  try {
    assert.equal(schemaVersion(store.db), 9);
    assert.equal((await store.authenticate('qa.admin', password)).role, 'admin');
    for (const [filter, bindings] of [
      ['recordId=?', ['FILE-RECORD']],
      ['recordId=? AND sha256=?', ['FILE-RECORD', 'FILE-HASH']],
    ]) {
      const plan = store.db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM files WHERE ${filter}`).all(...bindings);
      assert.match(plan.map(row => row.detail).join('\n'), /SEARCH files USING INDEX files_record_id \(recordId=\?\)/u);
    }
  } finally {
    store.close();
  }
});

test('版本三会话库升级后使用历史索引，保留旧会话的账号隔离和游标顺序', () => {
  const store = openStore(':memory:', undefined, password, { username: 'qa.admin', name: '验收管理员' });
  try {
    const { db } = store;
    db.exec(`DROP TABLE skill_version_scopes; DROP TABLE skill_favorite_removals; DROP TABLE skill_favorite_imports; DROP TABLE skill_review_sources;
      DROP TABLE skill_source_stars; DROP TABLE skill_use_lifecycle; DROP TABLE skillhub_accounts; DROP TABLE skillhub_sources;
      DROP INDEX assistant_threads_history_order; ALTER TABLE users DROP COLUMN version; PRAGMA user_version=3;
      INSERT INTO users(username) VALUES ('other.member');`);
    const before = { id: 'THREAD-B', updatedAt: '2026-10-02T00:00:00.000Z' };
    store.saveThread('qa.admin', { id: 'THREAD-A', updatedAt: '2026-10-01T00:00:00.000Z' });
    store.saveThread('qa.admin', before);
    store.saveThread('qa.admin', { ...before, id: 'THREAD-C', kind: 'workflow' });
    store.saveThread('qa.admin', { ...before, id: 'OTHER-KIND', kind: 'workbench' });
    store.saveThread('other.member', { ...before, id: 'OTHER-USER' });
    const queryPlan = () => db.prepare(`EXPLAIN QUERY PLAN SELECT json FROM assistant_threads
      WHERE username=? AND COALESCE(json_extract(json, '$.kind'), 'workflow')=?
      ORDER BY updatedAt DESC, id DESC LIMIT ?`).all('qa.admin', 'workflow', 2).map(row => row.detail).join('\n');
    assert.match(queryPlan(), /SCAN assistant_threads.*USE TEMP B-TREE FOR ORDER BY/su);

    migrateStoreSchema(db);

    assert.equal(schemaVersion(db), 9);
    assert.match(queryPlan(), /SEARCH assistant_threads USING INDEX assistant_threads_history_order/u);
    assert.doesNotMatch(queryPlan(), /TEMP B-TREE/u);
    assert.deepEqual(store.threads('qa.admin', 'workflow', null, null, { limit: 2 }).map(row => row.id), ['THREAD-C', 'THREAD-B']);
    assert.deepEqual(store.threads('qa.admin', 'workflow', null, null, { before, limit: 2 }).map(row => row.id), ['THREAD-A']);
  } finally {
    store.close();
  }
});

test('旧库升级和再次打开保留账户授权、附件内容、审计及幂等回执', async t => {
  const filename = await legacyPath(t);
  const old = new DatabaseSync(filename);
  const expiry = Date.now() + 86400000;
  const expiresAt = new Date(expiry).toISOString();
  const time = '2023-01-01T00:00:00.000Z';
  const file = Buffer.from('附件原始内容', 'utf8');
  const response = JSON.stringify({ id: 'RECORD-1', message: '已保存' });
  const record = { id: 'RECORD-1', type: 'Task', data: { nameZh: '旧任务' } };
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  try {
    old.exec(`CREATE TABLE records(id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE users(username TEXT PRIMARY KEY,name TEXT,role TEXT,personId TEXT,salt TEXT,hash TEXT,active INTEGER NOT NULL DEFAULT 1,expiresAt INTEGER,managementOrgId TEXT);
      CREATE TABLE requests(id TEXT PRIMARY KEY,username TEXT,fingerprint TEXT,response TEXT);
      CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT,actor TEXT,action TEXT,subject TEXT,result TEXT,detail TEXT);
      CREATE TABLE files(id TEXT PRIMARY KEY,recordId TEXT REFERENCES records(id),name TEXT,mediaType TEXT,size INTEGER,sha256 TEXT,createdAt TEXT,createdBy TEXT,content BLOB);`);
    old.prepare('INSERT INTO records VALUES(?,?)').run(record.id, JSON.stringify(record));
    const addUser = old.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?)');
    addUser.run('old.manager', '旧经理', 'manager', 'PERSON-1', salt, hash, 1, expiry, 'ORG-1');
    addUser.run('old.disabled', '停用账号', 'member', 'PERSON-2', salt, hash, 0, null, null);
    old.prepare('INSERT INTO requests VALUES(?,?,?,?)').run('request-1', 'old.manager', 'original-fingerprint', response);
    const addAudit = old.prepare('INSERT INTO audit(at,actor,action,subject,result,detail) VALUES(?,?,?,?,?,?)');
    old.exec('BEGIN');
    addAudit.run(time, 'old.manager', 'record.update', record.id, '成功', '旧审计依据');
    const recent = new Date().toISOString();
    for (let index = 0; index < 300; index += 1) addAudit.run(recent, 'old.manager', 'record.update', record.id, '成功', '近日办理');
    old.exec('COMMIT');
    old.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)').run('FILE-1', record.id, '旧附件.txt', 'text/plain', file.length, 'old-hash', time, 'old.manager', file);
    assert.equal(schemaVersion(old), 0);
  } finally {
    old.close();
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const store = openStore(filename);
    try {
      assert.equal(schemaVersion(store.db), 9);
      assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE name='files_record_id'").get().count, 1);
      assert.deepEqual(store.records(), [record]);
      assert.deepEqual(await store.authenticate('old.manager', password), { id: 'old.manager', name: '旧经理', role: 'manager', personId: 'PERSON-1', expiresAt, managementOrgId: 'ORG-1' });
      assert.equal(await store.authenticate('old.disabled', password), null);
      assert.deepEqual(store.accounts().map(account => account.version), [1, 1]);
      assert.deepEqual(Buffer.from(store.db.prepare('SELECT content FROM files WHERE id=?').get('FILE-1').content), file);
      assert.deepEqual({ ...store.db.prepare('SELECT fingerprint,response FROM requests WHERE id=?').get('request-1') }, { fingerprint: 'original-fingerprint', response });
      assert.equal(store.audits().length, 300);
      assert.equal(store.db.prepare('SELECT count(*) AS count FROM audit').get().count, 301);
      assert.equal(store.db.prepare('SELECT detail FROM audit WHERE id=1').get().detail, '旧审计依据');
      assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      store.close();
    }
  }
});

test('索引创建失败会回滚已执行的建表和补列，改正旧库后可以重试', async t => {
  const filename = await legacyPath(t);
  const old = new DatabaseSync(filename);
  try {
    old.exec(`CREATE TABLE users(username TEXT PRIMARY KEY,name TEXT,role TEXT,personId TEXT,salt TEXT,hash TEXT);
      CREATE TABLE files(id TEXT PRIMARY KEY);
      INSERT INTO users(username,name,role,personId) VALUES('legacy.user','旧经办人','manager','PERSON-1');`);
  } finally {
    old.close();
  }
  assert.throws(() => {
    const unexpected = openStore(filename);
    unexpected.close();
  }, /no such column: recordId/u);
  const after = new DatabaseSync(filename);
  try {
    assert.equal(schemaVersion(after), 0);
    assert.deepEqual(columns(after, 'users'), ['username', 'name', 'role', 'personId', 'salt', 'hash']);
    assert.equal(after.prepare('SELECT name FROM users WHERE username=?').get('legacy.user').name, '旧经办人');
    assert.equal(after.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='records'").get(), undefined);
    assert.equal(after.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    after.exec('DROP TABLE files');
  } finally {
    after.close();
  }
  const retried = openStore(filename);
  try {
    assert.equal(schemaVersion(retried.db), 9);
    assert.deepEqual(columns(retried.db, 'users').slice(-4), ['active', 'expiresAt', 'managementOrgId', 'version']);
    assert.equal(retried.accounts()[0].name, '旧经办人');
    assert.equal(retried.accounts()[0].active, true);
  } finally {
    retried.close();
  }
});
