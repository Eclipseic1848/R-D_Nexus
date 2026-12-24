import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { migrateStoreSchema } from './store-schema.ts';
import { replyMetadata } from '../assistants/assistant-feedback.mjs';
import { shanghaiDateTime } from '../../shared/time/time.mjs';
import { workDatabaseBootstrap } from './work-database.ts';
import { readReleaseDecision } from '../workflows/release-signature.mjs';
import { applyBatchArchives } from '../records/provenance.ts';

export const accounts = [
  ['admin', '系统管理员', 'admin', 'PERSON-ADMIN'],
  ['manager', '研发经理', 'manager', 'PERSON-MANAGER'],
  ['member', '陈工', 'member', 'PERSON-CHEN'],
  ['viewer', '管理观察员', 'viewer', 'PERSON-VIEWER'],
];
const sessionKey = token => `sha256:${createHash('sha256').update(token).digest('hex')}`;
const derivePassword = promisify(scrypt);

export async function passwordCredentials(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await derivePassword(password, salt, 64)).toString('hex') };
}

function displayAudit(entry) {
  if (entry.result !== '成功' || !['account.create', 'account.update'].includes(entry.action)) return entry;
  const detail = entry.detail?.replace(/，授权截止(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/, (original, deadline) =>
    Number.isFinite(Date.parse(deadline)) ? `，授权截止${shanghaiDateTime(deadline)}` : original);
  return { ...entry, detail: detail ?? entry.detail };
}

export function readStoredRecords(db) {
  const batch = new Set();
  const records = db.prepare(`SELECT r.json, a.audit_id FROM records r
    LEFT JOIN record_batch_archives a ON a.record_id=r.id ORDER BY r.rowid`).all().map(row => {
    const record = readReleaseDecision(JSON.parse(row.json));
    if (row.audit_id != null) batch.add(record.id);
    return record;
  });
  applyBatchArchives(records, batch);
  return records;
}

export function openStore(filename, seed, initialPassword = process.env.RD_CENTER_INITIAL_PASSWORD, initialAdmin) {
  const publicUser = row => row && ({
    id: row.username, name: row.name, role: row.role, personId: row.personId,
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    ...(!seed && { managementOrgId: row.managementOrgId }),
  });
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON');
    migrateStoreSchema(db);
    // 此表是审计事件的附加关系，旧版本仍可按主对象读写原审计表。
    db.exec(`CREATE TABLE IF NOT EXISTS audit_subjects(audit_id INTEGER NOT NULL REFERENCES audit(id) ON DELETE CASCADE, subject TEXT NOT NULL, PRIMARY KEY(audit_id, subject));
      CREATE INDEX IF NOT EXISTS audit_subjects_by_subject ON audit_subjects(subject, audit_id);
      CREATE INDEX IF NOT EXISTS audit_by_subject ON audit(subject, id);
      CREATE INDEX IF NOT EXISTS audit_by_actor ON audit(actor, id);
      CREATE TABLE IF NOT EXISTS record_batch_archives(
        record_id TEXT PRIMARY KEY REFERENCES records(id),
        audit_id INTEGER NOT NULL REFERENCES audit(id)
      )`);
  } catch (error) {
    db.close();
    throw error;
  }
  const write = db.prepare('INSERT INTO records(id,json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json');
  function transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  const hasUsers = db.prepare('SELECT 1 FROM users LIMIT 1');
  const userByName = db.prepare('SELECT * FROM users WHERE username=?');
  async function verifyPassword(username, password) {
    const row = userByName.get(username);
    const calculated = await derivePassword(password, row?.salt || 'missing-user-salt', 64);
    return row && timingSafeEqual(calculated, Buffer.from(row.hash, 'hex')) ? row : null;
  }
  function verifiedUser(username, verified) {
    if (!verified) return null;
    const row = userByName.get(username);
    return row && row.salt === verified.salt && row.hash === verified.hash && row.active
      && (!row.expiresAt || row.expiresAt > Date.now()) ? publicUser(row) : null;
  }
  const insert = db.prepare('INSERT INTO users(username,name,role,personId,salt,hash) VALUES(?,?,?,?,?,?)');
  function insertUser(username, name, role, personId, password) {
    // 初始账户只在服务开始监听前创建。
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(password, salt, 64).toString('hex');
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
    // 批次封存单独保留审计依据，不改写原始业务版本、冻结标记和签批内容。
    records: () => readStoredRecords(db),
    save: records => records.forEach(record => write.run(record.id, JSON.stringify(record))),
    async authenticate(username, password) {
      return verifiedUser(username, await verifyPassword(username, password));
    },
    async login(username, password, previousToken) {
      const verified = await verifyPassword(username, password);
      if (!verified) return null;
      return transaction(() => {
        const user = verifiedUser(username, verified);
        if (!user) return null;
        if (previousToken) this.logout(previousToken);
        const token = this.createSession(user);
        this.audit(user.id, 'login', '', '成功', '登录系统');
        return { user, token };
      });
    },
    createSession(user) {
      db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
      const token = randomBytes(32).toString('hex');
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sessionKey(token), user.id, Date.now() + 8 * 3600_000);
      return token;
    },
    session: token => publicUser(db.prepare('SELECT users.* FROM sessions JOIN users ON users.username=sessions.username WHERE token=? AND expires>? AND users.active=1 AND (users.expiresAt IS NULL OR users.expiresAt>?)').get(sessionKey(token), Date.now(), Date.now())),
    logout: token => db.prepare('DELETE FROM sessions WHERE token=?').run(sessionKey(token)),
    changePassword(username, { salt, hash }) {
      const account = db.prepare('UPDATE users SET salt=?,hash=? WHERE username=? RETURNING personId').get(salt, hash, username);
      if (account) db.prepare('DELETE FROM sessions WHERE username=?').run(username);
      return account;
    },
    audit(actor, action, subject, result, detail = '', related = []) {
      const row = db.prepare('INSERT INTO audit(at,actor,action,subject,result,detail) VALUES(?,?,?,?,?,?)').run(new Date().toISOString(), actor, action, subject, result, detail);
      if (related.length) {
        const link = db.prepare('INSERT OR IGNORE INTO audit_subjects(audit_id,subject) VALUES(?,?)');
        for (const id of related) if (id && id !== subject) link.run(row.lastInsertRowid, id);
      }
    },
    auditPage({ user, workDatabase, visibleIds, recordId = '', query = '', action = '', outcome = '', actionLabel = action => action, before = null, after = null, page = 1, size = 20 }) {
      const conditions = [], args = [];
      if (user.role !== 'admin') {
        conditions.push(`(a.actor = ? OR (CASE WHEN ? AND a.action GLOB 'account.*' THEN a.subject = ? ELSE a.subject IN (SELECT value FROM json_each(?)) END))`);
        args.push(user.id, Number(workDatabase), user.personId || '', JSON.stringify(visibleIds));
      }
      if (recordId) {
        conditions.push('(a.subject = ? OR a.id IN (SELECT audit_id FROM audit_subjects WHERE subject = ?))');
        args.push(recordId, recordId);
      }
      const scope = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
      const from = ' FROM audit a LEFT JOIN users operator ON operator.username = a.actor';
      const options = page && !recordId && size === 20
        ? db.prepare('SELECT DISTINCT a.action, a.result FROM audit a' + scope).all(...args) : [];
      if (query) {
        conditions.push(`(instr(lower(coalesce(a.actor,'') || ' ' || coalesce(operator.name,'') || ' ' || coalesce(a.action,'') || ' ' || coalesce(a.subject,'') || ' ' || coalesce(a.detail,'')), ?) > 0 OR a.action IN (SELECT value FROM json_each(?)))`);
        args.push(query.toLowerCase(), JSON.stringify(options.filter(row => actionLabel(row.action).toLowerCase().includes(query.toLowerCase())).map(row => row.action)));
      }
      if (action) { conditions.push('a.action = ?'); args.push(action); }
      if (outcome) { conditions.push('a.result = ?'); args.push(outcome); }
      const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
      if (recordId) {
        const cursor = before === null && after === null ? '' : ' AND a.id ' + (before === null ? '>' : '<') + ' ?';
        const rows = db.prepare('SELECT a.*, operator.name AS actorName' + from + where + cursor + ' ORDER BY a.id ' + (after === null ? 'DESC' : 'ASC') + ' LIMIT ?')
          .all(...args, ...(cursor ? [before ?? after] : []), size + 1);
        const more = rows.length > size;
        const items = rows.slice(0, size).map(displayAudit);
        if (after !== null) items.reverse();
        return { items, previous: (before !== null || (after !== null && more)) ? items[0]?.id : null, next: (after !== null || more) ? items.at(-1)?.id : null };
      }
      const total = db.prepare('SELECT count(*) AS count' + from + where).get(...args).count;
      const current = Math.min(page, Math.max(1, Math.ceil(total / size)));
      const items = db.prepare('SELECT a.*, operator.name AS actorName' + from + where + ' ORDER BY a.id DESC LIMIT ? OFFSET ?').all(...args, size, (current - 1) * size).map(displayAudit);
      return { items, total, page: current, actions: [...new Set(options.map(row => row.action))].filter(Boolean), outcomes: [...new Set(options.map(row => row.result))].filter(Boolean) };
    },
    audits: () => db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 300').all().map(displayAudit),
    skillTurns: (username, limit, offset) => db.prepare(`
      SELECT thread.id AS threadId, json_extract(thread.json, '$.title') AS title,
        json_extract(thread.json, '$.kind') AS kind, json_extract(thread.json, '$.capabilityId') AS capability,
        json_extract(turn.value, '$.id') AS messageId, json_extract(turn.value, '$.createdAt') AS time,
        json_extract(skill.value, '$.id') AS skillId, json_extract(skill.value, '$.name') AS name,
        json_extract(skill.value, '$.version') AS version
      FROM assistant_threads AS thread, json_each(thread.json, '$.messages') AS turn,
        json_each(turn.value, '$.skillLoads') AS skill
      WHERE thread.username=? AND json_extract(turn.value, '$.role')='assistant'
        AND json_extract(skill.value, '$.id') LIKE 'skillhub-%'
      UNION ALL
      SELECT thread.id, json_extract(thread.json, '$.title'), 'assistant-run', 'project-weekly-review',
        thread.id, thread.updatedAt, json_extract(skill.value, '$.id'), json_extract(skill.value, '$.name'), json_extract(skill.value, '$.version')
      FROM assistant_threads AS thread, json_each(thread.json, '$.result.skillLoads') AS skill
      WHERE thread.username=? AND json_extract(thread.json, '$.kind')='assistant-run'
        AND json_extract(thread.json, '$.capabilityId')='project-weekly-review' AND json_extract(skill.value, '$.id') LIKE 'skillhub-%'
      ORDER BY time DESC, threadId DESC, messageId DESC, skillId
      LIMIT ? OFFSET ?`).all(username, username, limit, offset),
    threads: (username, kind = 'workflow', contextId = null, capabilityId = null, { before, limit = 30, contextIds, requirementId = null } = {}) => db.prepare(`
      SELECT json FROM assistant_threads WHERE username=? AND COALESCE(json_extract(json, '$.kind'), 'workflow')=?
        AND (? IS NULL OR COALESCE(json_extract(json, '$.contextId'), '')=?) AND (? IS NULL OR json_extract(json, '$.capabilityId')=?)
        AND (? IS NULL OR json_extract(json, '$.contextId') IN (SELECT value FROM json_each(?)))
        AND (? IS NULL OR json_extract(json, '$.requirementId')=?)
        AND (? IS NULL OR (updatedAt, id) < (?, ?))
      ORDER BY updatedAt DESC, id DESC LIMIT ?`).all(username, kind, contextId, contextId, capabilityId, capabilityId,
      contextIds ? JSON.stringify(contextIds) : null, contextIds ? JSON.stringify(contextIds) : null,
      requirementId, requirementId, before?.updatedAt ?? null, before?.updatedAt ?? null, before?.id ?? null, limit).map(row => replyMetadata(JSON.parse(row.json))),
    workflowContextIds(username, capabilityId, visible) {
      const ids = new Set();
      const rows = db.prepare(`
        SELECT json_extract(json, '$.contextId') AS id, json FROM assistant_threads
        WHERE username=? AND COALESCE(json_extract(json, '$.kind'), 'workflow')='workflow'
          AND json_extract(json, '$.capabilityId')=?`).iterate(username, capabilityId);
      for (const row of rows) {
        if (row.id && !ids.has(row.id) && visible(JSON.parse(row.json))) ids.add(row.id);
      }
      return ids;
    },
    thread(username, id) {
      const row = db.prepare("SELECT json FROM assistant_threads WHERE username=? AND id=? AND json_extract(json, '$.kind') IS NOT 'deleted-thread'").get(username, id);
      return row ? replyMetadata(JSON.parse(row.json)) : null;
    },
    workbenchThreadByRequest(username, contextId, requestId) {
      const row = db.prepare(`SELECT thread.json FROM assistant_threads AS thread
        WHERE thread.username=? AND COALESCE(json_extract(thread.json, '$.kind'), 'workflow')='workbench'
          AND COALESCE(json_extract(thread.json, '$.contextId'), '')=?
          AND EXISTS (SELECT 1 FROM json_each(thread.json, '$.messages') AS turn
            WHERE json_extract(turn.value, '$.request')=?)
        ORDER BY thread.updatedAt DESC, thread.id DESC LIMIT 1`).get(username, contextId, requestId);
      return row ? replyMetadata(JSON.parse(row.json)) : null;
    },
    saveThread(username, thread) {
      replyMetadata(thread, true);
      const result = db.prepare(`INSERT INTO assistant_threads(id,username,json,updatedAt) VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET json=excluded.json,updatedAt=excluded.updatedAt
        WHERE assistant_threads.username=excluded.username AND json_extract(assistant_threads.json, '$.kind') IS NOT 'deleted-thread'`)
        .run(thread.id, username, JSON.stringify(thread), thread.updatedAt);
      if (!result.changes) throw Object.assign(new Error('这段对话已关闭，请重新选择对话'), { status: 409 });
    },
    deleteThread(username, id) {
      return transaction(() => {
        const thread = this.thread(username, id);
        if (!thread) return false;
        if (thread.feedbackIds?.length) {
          const ids = new Set(thread.feedbackIds);
          const messages = thread.messages.filter(message => ids.has(message.feedbackId));
          const snapshots = db.prepare('SELECT recordId,json FROM analysis_origins WHERE threadId=?').all(id);
          snapshots.forEach(row => {
            const snapshot = JSON.parse(row.json);
            if (snapshot.feedbackSources) return;
            snapshot.feedbackSources = messages.map(message => ({ id: message.feedbackId, text: message.content }));
            db.prepare('UPDATE analysis_origins SET json=? WHERE recordId=?').run(JSON.stringify(snapshot), row.recordId);
          });
        }
        db.prepare('DELETE FROM analysis_material_files WHERE threadId=?').run(id);
        db.prepare("DELETE FROM analysis_learning WHERE threadId=? AND owner=? AND status='draft'").run(id, username);
        const archived = { kind: 'deleted-thread' };
        if (thread.kind === 'product-version-planning' && thread.receipt?.recordId) {
          const { requirementId, requirementVersion, revisionId, revisionVersion, revisionOnly, selection, accessIds, receipt, items } = thread;
          archived.confirmedVersionPlan = {
            requirementId, requirementVersion, revisionId, revisionVersion, revisionOnly, selection, accessIds, receipt,
            items: items.map(({ disposition, title, scope, acceptanceCriteria }) => ({ disposition, title, scope, acceptanceCriteria })),
          };
        }
        // 已确认依据仍需引用这个会话编号，同时阻止正在生成的回复重新写入。
        db.prepare('UPDATE assistant_threads SET json=? WHERE id=? AND username=?').run(JSON.stringify(archived), id, username);
        return true;
      });
    },
    saveAnalysisMaterial(threadId, materialId, content) {
      db.prepare('INSERT INTO analysis_material_files(id,threadId,content) VALUES(?,?,?)').run(materialId, threadId, content);
    },
    availableAnalysisMaterials(threadId, materialIds) {
      if (!materialIds.length) return [];
      return db.prepare('SELECT id FROM analysis_material_files WHERE threadId=? AND id IN (SELECT value FROM json_each(?))')
        .all(threadId, JSON.stringify(materialIds)).map(row => row.id);
    },
    analysisMaterial(threadId, materialId) {
      return db.prepare('SELECT content FROM analysis_material_files WHERE id=? AND threadId=?').get(materialId, threadId)?.content;
    },
    copyAnalysisMaterial(threadId, material, recordId, username) {
      const content = this.analysisMaterial(threadId, material.id);
      if (!content) return undefined;
      const sha256 = createHash('sha256').update(content).digest('hex');
      const existing = db.prepare('SELECT id FROM files WHERE recordId=? AND sha256=?').get(recordId, sha256);
      if (existing) return existing.id;
      const id = randomUUID();
      db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)').run(
        id, recordId, material.name, 'application/octet-stream', content.length, sha256, new Date().toISOString(), username, content,
      );
      return id;
    },
    analysisKnowledgeRecordId: id => id && db.prepare("SELECT recordId FROM analysis_learning WHERE id=? AND status='published'").get(id)?.recordId,
    analysisOriginIds: () => db.prepare('SELECT recordId FROM analysis_origins').all().map(row => row.recordId),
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
    activeAccount(username) {
      const row = userByName.get(username);
      return row?.active && (!row.expiresAt || row.expiresAt > Date.now()) ? publicUser(row) : null;
    },
    accounts: () => db.prepare('SELECT username,name,role,personId,active,expiresAt,managementOrgId,version FROM users ORDER BY rowid').all().map(row => ({ ...publicUser(row), username: row.username, active: !!row.active, version: row.version })),
    saveAccount(input, credentials, expectedVersion) {
      if (credentials) {
        const { salt, hash } = credentials;
        db.prepare('INSERT INTO users(username,name,role,personId,salt,hash,active,expiresAt,managementOrgId) VALUES(?,?,?,?,?,?,?,?,?)').run(input.username, input.name, input.role, input.personId, salt, hash, input.active ? 1 : 0, input.expiresAt, input.managementOrgId);
      } else {
        const version = expectedVersion ?? userByName.get(input.username)?.version;
        if (version === undefined) return false;
        const { changes } = db.prepare('UPDATE users SET name=?,role=?,personId=?,active=?,expiresAt=?,managementOrgId=?,version=version+1 WHERE username=? AND version=?')
          .run(input.name, input.role, input.personId, input.active ? 1 : 0, input.expiresAt, input.managementOrgId, input.username, version);
        if (!changes) return false;
      }
      db.prepare('DELETE FROM sessions WHERE username=?').run(input.username);
      return true;
    },
    close: () => db.close(),
  };
}
