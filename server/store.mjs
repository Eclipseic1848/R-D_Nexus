import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { shanghaiDateTime } from './time.mjs';
import { workDatabaseBootstrap } from './work-database.ts';

export const accounts = [
  ['admin', '系统管理员', 'admin', 'PERSON-ADMIN'],
  ['manager', '研发经理', 'manager', 'PERSON-MANAGER'],
  ['member', '陈工', 'member', 'PERSON-CHEN'],
  ['viewer', '管理观察员', 'viewer', 'PERSON-VIEWER'],
];
const sessionKey = token => `sha256:${createHash('sha256').update(token).digest('hex')}`;

function passwordCredentials(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: scryptSync(password, salt, 64).toString('hex') };
}

function displayAudit(entry) {
  if (entry.result !== '成功' || !['account.create', 'account.update'].includes(entry.action)) return entry;
  const detail = entry.detail?.replace(/，授权截止(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/, (original, deadline) =>
    Number.isFinite(Date.parse(deadline)) ? `，授权截止${shanghaiDateTime(deadline)}` : original);
  return { ...entry, detail: detail ?? entry.detail };
}

export function openStore(filename, seed, initialPassword = process.env.RD_CENTER_INITIAL_PASSWORD, initialAdmin) {
  const publicUser = row => row && ({
    id: row.username, name: row.name, role: row.role, personId: row.personId,
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    ...(!seed && { managementOrgId: row.managementOrgId }),
  });
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users(username TEXT PRIMARY KEY,name TEXT,role TEXT,personId TEXT,salt TEXT,hash TEXT,active INTEGER NOT NULL DEFAULT 1,expiresAt INTEGER,managementOrgId TEXT);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,username TEXT REFERENCES users(username),expires INTEGER);
    CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,username TEXT,fingerprint TEXT,response TEXT);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT,actor TEXT,action TEXT,subject TEXT,result TEXT,detail TEXT);
    CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,recordId TEXT REFERENCES records(id),name TEXT,mediaType TEXT,size INTEGER,sha256 TEXT,createdAt TEXT,createdBy TEXT,content BLOB);
    CREATE TABLE IF NOT EXISTS assistant_threads(id TEXT PRIMARY KEY,username TEXT NOT NULL REFERENCES users(username),json TEXT NOT NULL,updatedAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS analysis_material_files(id TEXT PRIMARY KEY,threadId TEXT NOT NULL REFERENCES assistant_threads(id),content BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS analysis_origins(recordId TEXT PRIMARY KEY REFERENCES records(id),threadId TEXT NOT NULL REFERENCES assistant_threads(id),itemId TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(threadId,itemId));
    CREATE TABLE IF NOT EXISTS analysis_learning(id TEXT PRIMARY KEY,owner TEXT NOT NULL,threadId TEXT NOT NULL,recordId TEXT NOT NULL,status TEXT NOT NULL,version INTEGER NOT NULL,updatedAt TEXT NOT NULL,json TEXT NOT NULL);
  `);
  const columns = db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
  if (!columns.includes('active')) db.exec('ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
  if (!columns.includes('expiresAt')) db.exec('ALTER TABLE users ADD COLUMN expiresAt INTEGER');
  if (!columns.includes('managementOrgId')) db.exec('ALTER TABLE users ADD COLUMN managementOrgId TEXT');
  const write = db.prepare('INSERT INTO records(id,json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json');
  function transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  const hasUsers = db.prepare('SELECT 1 FROM users LIMIT 1');
  const insert = db.prepare('INSERT INTO users(username,name,role,personId,salt,hash) VALUES(?,?,?,?,?,?)');
  function insertUser(username, name, role, personId, password) {
    const { salt, hash } = passwordCredentials(password);
    insert.run(username, name, role, personId, salt, hash);
  }
  try {
    transaction(() => {
      const legacy = db.prepare("SELECT token FROM sessions WHERE token NOT GLOB 'sha256:*'").all();
      if (legacy.length) {
        const update = db.prepare('UPDATE sessions SET token=? WHERE token=?');
        for (const { token } of legacy) update.run(sessionKey(token), token);
      }
      if (!seed) {
        if (hasUsers.get()) return;
        const first = workDatabaseBootstrap(initialAdmin, initialPassword);
        first.records.forEach(record => write.run(record.id, JSON.stringify(record)));
        const { id, name, role, personId } = first.user;
        insertUser(id, name, role, personId, first.password);
        return;
      }
      if (!db.prepare('SELECT 1 FROM records LIMIT 1').get()) seed().forEach(record => write.run(record.id, JSON.stringify(record)));
      if (hasUsers.get()) return;
      let password = initialPassword;
      if (!password) {
        password = randomBytes(24).toString('base64url');
        if (filename !== ':memory:') {
          const passwordFile = `${filename}.initial-password.txt`;
          try { writeFileSync(passwordFile, `${password}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 }); }
          catch (error) {
            if (error.code !== 'EEXIST') throw error;
            // 上次建库未完成时，沿用已交付给操作者的密码。
            password = readFileSync(passwordFile, 'utf8').trim();
          }
        }
      }
      if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new Error('初始密码须为10至200个字符');
      for (const account of accounts) insertUser(...account, password);
    });
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    db, transaction,
    records: () => db.prepare('SELECT json FROM records ORDER BY rowid').all().map(r => JSON.parse(r.json)),
    save: records => records.forEach(record => write.run(record.id, JSON.stringify(record))),
    authenticate(username, password) {
      const row = db.prepare('SELECT * FROM users WHERE username=?').get(username);
      const calculated = scryptSync(password, row?.salt || 'missing-user-salt', 64);
      return row && timingSafeEqual(calculated, Buffer.from(row.hash, 'hex')) && row.active && (!row.expiresAt || row.expiresAt > Date.now()) ? publicUser(row) : null;
    },
    createSession(user) {
      db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
      const token = randomBytes(32).toString('hex');
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sessionKey(token), user.id, Date.now() + 8 * 3600_000);
      return token;
    },
    session: token => publicUser(db.prepare('SELECT users.* FROM sessions JOIN users ON users.username=sessions.username WHERE token=? AND expires>? AND users.active=1 AND (users.expiresAt IS NULL OR users.expiresAt>?)').get(sessionKey(token), Date.now(), Date.now())),
    logout: token => db.prepare('DELETE FROM sessions WHERE token=?').run(sessionKey(token)),
    changePassword(username, password) {
      const { salt, hash } = passwordCredentials(password);
      const account = db.prepare('UPDATE users SET salt=?,hash=? WHERE username=? RETURNING personId').get(salt, hash, username);
      if (account) db.prepare('DELETE FROM sessions WHERE username=?').run(username);
      return account;
    },
    audit(actor, action, subject, result, detail = '') {
      db.prepare('INSERT INTO audit(at,actor,action,subject,result,detail) VALUES(?,?,?,?,?,?)').run(new Date().toISOString(), actor, action, subject, result, detail);
    },
    audits: () => db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 300').all().map(displayAudit),
    threads: (username, kind = 'workflow', contextId = null, capabilityId = null) => db.prepare(`
      SELECT json FROM assistant_threads WHERE username=? AND COALESCE(json_extract(json, '$.kind'), 'workflow')=?
        AND (? IS NULL OR json_extract(json, '$.contextId')=?) AND (? IS NULL OR json_extract(json, '$.capabilityId')=?)
      ORDER BY updatedAt DESC LIMIT 30`).all(username, kind, contextId, contextId, capabilityId, capabilityId).map(row => JSON.parse(row.json)),
    workflowContextIds: (username, capabilityId) => db.prepare(`
      SELECT DISTINCT json_extract(json, '$.contextId') AS id FROM assistant_threads
      WHERE username=? AND COALESCE(json_extract(json, '$.kind'), 'workflow')='workflow'
        AND json_extract(json, '$.capabilityId')=?`).all(username, capabilityId).map(row => row.id),
    thread(username, id) { const row = db.prepare('SELECT json FROM assistant_threads WHERE username=? AND id=?').get(username, id); return row ? JSON.parse(row.json) : null; },
    projectPlanningThread(username, requirementId) {
      const row = db.prepare("SELECT json FROM assistant_threads WHERE username=? AND json_extract(json, '$.kind')='project-planning' AND json_extract(json, '$.requirementId')=? ORDER BY updatedAt DESC LIMIT 1").get(username, requirementId);
      return row ? JSON.parse(row.json) : null;
    },
    saveThread(username, thread) { db.prepare('INSERT INTO assistant_threads(id,username,json,updatedAt) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json,updatedAt=excluded.updatedAt WHERE assistant_threads.username=excluded.username').run(thread.id, username, JSON.stringify(thread), thread.updatedAt); },
    saveAnalysisMaterial(threadId, materialId, content) {
      db.prepare('INSERT INTO analysis_material_files(id,threadId,content) VALUES(?,?,?)').run(materialId, threadId, content);
    },
    copyAnalysisMaterial(threadId, material, recordId, username) {
      const source = db.prepare('SELECT content FROM analysis_material_files WHERE id=? AND threadId=?').get(material.id, threadId);
      if (!source) return undefined;
      const sha256 = createHash('sha256').update(source.content).digest('hex');
      const existing = db.prepare('SELECT id FROM files WHERE recordId=? AND sha256=?').get(recordId, sha256);
      if (existing) return existing.id;
      const id = randomUUID();
      db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)').run(
        id, recordId, material.name, 'application/octet-stream', source.content.length, sha256, new Date().toISOString(), username, source.content,
      );
      return id;
    },
    analysisOrigin(recordId) {
      const row = db.prepare('SELECT json FROM analysis_origins WHERE recordId=?').get(recordId);
      return row ? JSON.parse(row.json) : null;
    },
    analysisConfirmation(threadId, itemId) {
      const row = db.prepare('SELECT recordId,json FROM analysis_origins WHERE threadId=? AND itemId=?').get(threadId, itemId);
      return row ? { recordId: row.recordId, ...JSON.parse(row.json) } : null;
    },
    saveAnalysisOrigin(recordId, snapshot) {
      db.prepare('INSERT INTO analysis_origins(recordId,threadId,itemId,json) VALUES(?,?,?,?) ON CONFLICT(recordId) DO UPDATE SET json=excluded.json').run(recordId, snapshot.threadId, snapshot.itemId, JSON.stringify(snapshot));
    },
    accounts: () => db.prepare('SELECT username,name,role,personId,active,expiresAt,managementOrgId FROM users ORDER BY rowid').all().map(row => ({ ...publicUser(row), username: row.username, active: !!row.active })),
    saveAccount(input) {
      if (db.prepare('SELECT username FROM users WHERE username=?').get(input.username)) db.prepare('UPDATE users SET name=?,role=?,personId=?,active=?,expiresAt=?,managementOrgId=? WHERE username=?').run(input.name, input.role, input.personId, input.active ? 1 : 0, input.expiresAt, input.managementOrgId, input.username);
      else {
        const { salt, hash } = passwordCredentials(input.password);
        db.prepare('INSERT INTO users(username,name,role,personId,salt,hash,active,expiresAt,managementOrgId) VALUES(?,?,?,?,?,?,?,?,?)').run(input.username, input.name, input.role, input.personId, salt, hash, input.active ? 1 : 0, input.expiresAt, input.managementOrgId);
      }
      db.prepare('DELETE FROM sessions WHERE username=?').run(input.username);
    },
    close: () => db.close(),
  };
}
