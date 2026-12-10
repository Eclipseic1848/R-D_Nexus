import type { DatabaseSync } from 'node:sqlite';

const migrations = [
  (db: DatabaseSync) => {
    db.exec(`CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS users(username TEXT PRIMARY KEY,name TEXT,role TEXT,personId TEXT,salt TEXT,hash TEXT,active INTEGER NOT NULL DEFAULT 1,expiresAt INTEGER,managementOrgId TEXT);
      CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,username TEXT REFERENCES users(username),expires INTEGER);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,username TEXT,fingerprint TEXT,response TEXT);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT,actor TEXT,action TEXT,subject TEXT,result TEXT,detail TEXT);
      CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,recordId TEXT REFERENCES records(id),name TEXT,mediaType TEXT,size INTEGER,sha256 TEXT,createdAt TEXT,createdBy TEXT,content BLOB);
      CREATE TABLE IF NOT EXISTS assistant_threads(id TEXT PRIMARY KEY,username TEXT NOT NULL REFERENCES users(username),json TEXT NOT NULL,updatedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS analysis_material_files(id TEXT PRIMARY KEY,threadId TEXT NOT NULL REFERENCES assistant_threads(id),content BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS analysis_origins(recordId TEXT PRIMARY KEY REFERENCES records(id),threadId TEXT NOT NULL REFERENCES assistant_threads(id),itemId TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(threadId,itemId));
      CREATE TABLE IF NOT EXISTS analysis_learning(id TEXT PRIMARY KEY,owner TEXT NOT NULL,threadId TEXT NOT NULL,recordId TEXT NOT NULL,status TEXT NOT NULL,version INTEGER NOT NULL,updatedAt TEXT NOT NULL,json TEXT NOT NULL);`);
    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map(column => column.name));
    if (!columns.has('active')) db.exec('ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
    if (!columns.has('expiresAt')) db.exec('ALTER TABLE users ADD COLUMN expiresAt INTEGER');
    if (!columns.has('managementOrgId')) db.exec('ALTER TABLE users ADD COLUMN managementOrgId TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS files_record_id ON files(recordId)');
  },
  (db: DatabaseSync) => {
    db.exec(`CREATE TABLE personal_memories(
      id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username), text TEXT NOT NULL,
      matchKey TEXT NOT NULL, updatedAt TEXT NOT NULL, UNIQUE(username, matchKey)
    );`);
  },
  (db: DatabaseSync) => {
    db.exec(`CREATE TABLE assistant_feedback (
      id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username), assistant TEXT NOT NULL,
      rating TEXT NOT NULL CHECK(rating IN ('up','down')), reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','resolved')), updatedAt TEXT NOT NULL);
      CREATE INDEX feedback_by_time ON assistant_feedback(updatedAt DESC, id);`);
  },
  (db: DatabaseSync) => {
    db.exec(`CREATE INDEX assistant_threads_history_order ON assistant_threads(
      username, COALESCE(json_extract(json, '$.kind'), 'workflow'), updatedAt DESC, id DESC);`);
  },
  (db: DatabaseSync) => {
    db.exec('ALTER TABLE users ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
  },
  (db: DatabaseSync) => {
    db.exec(`CREATE TABLE skillhub_sources(
      skillHubId TEXT PRIMARY KEY NOT NULL,
      recordId TEXT NOT NULL UNIQUE REFERENCES records(id)
    );
    CREATE TABLE skillhub_accounts(
      username TEXT PRIMARY KEY NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      origin TEXT NOT NULL, userId TEXT NOT NULL, displayName TEXT NOT NULL, credential BLOB NOT NULL
    );`);
  },
  (db: DatabaseSync) => {
    db.exec(`ALTER TABLE skillhub_sources ADD COLUMN registry TEXT;
      ALTER TABLE skillhub_sources ADD COLUMN namespace TEXT;
      ALTER TABLE skillhub_sources ADD COLUMN slug TEXT;
      ALTER TABLE skillhub_sources ADD COLUMN registryVersionId TEXT;
      ALTER TABLE skillhub_sources ADD COLUMN nativeSkillId TEXT;
      CREATE TABLE skill_use_lifecycle(
        registry TEXT NOT NULL, skillHubId TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','paused','archived')),
        versionId INTEGER NOT NULL, actor TEXT NOT NULL, changedAt TEXT NOT NULL, reason TEXT NOT NULL,
        PRIMARY KEY(registry,skillHubId)
      );
      CREATE TABLE skill_source_stars(
        username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
        registry TEXT NOT NULL, skillHubId TEXT NOT NULL, PRIMARY KEY(username,registry,skillHubId)
      );`);
  },
  (db: DatabaseSync) => {
    db.exec(`CREATE TABLE skill_review_sources(
      registry TEXT NOT NULL, namespace TEXT NOT NULL, slug TEXT NOT NULL,
      draftId INTEGER NOT NULL, recordId TEXT REFERENCES records(id),
      skillId INTEGER, version TEXT, revision INTEGER, submitter TEXT,
      PRIMARY KEY(registry,namespace,slug), UNIQUE(registry,namespace,draftId)
    );
    CREATE TABLE skill_favorite_imports(
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      registry TEXT NOT NULL, PRIMARY KEY(username,registry)
    );
    CREATE TABLE skill_favorite_removals(
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      registry TEXT NOT NULL, skillHubId TEXT NOT NULL, PRIMARY KEY(username,registry,skillHubId)
    );`);
  },
  (db: DatabaseSync) => {
    db.exec(`CREATE TABLE skill_version_scopes(
      registry TEXT NOT NULL, skillId INTEGER NOT NULL, versionId INTEGER NOT NULL, scope TEXT NOT NULL,
      PRIMARY KEY(registry,skillId,versionId)
    );`);
  },
];

export function migrateStoreSchema(db: DatabaseSync) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (typeof version !== 'number' || version < 0 || version > migrations.length) {
      throw new Error('工作库结构版本不受当前服务支持，请按部署记录核对服务版本');
    }
    for (let index = version; index < migrations.length; index += 1) {
      migrations[index](db);
      db.exec(`PRAGMA user_version=${index + 1}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
