import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { access, appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { CoreMindRuntime, parseAndValidate } from 'coremind-ai';
import { backupWork, restoreWork } from '../../scripts/backup/work-backup.mjs';
import { openStore } from '../../server/storage/store.mjs';

test('正式备份恢复已提交工作数据、二进制附件和智能体文件，校验失败时保留原有目录', async () => {
  const root = await mkdtemp(resolve(tmpdir(), 'rd-nexus-work-backup-'));
  const source = resolve(root, '正式数据');
  const data = resolve(source, 'work.sqlite');
  const snapshot = resolve(root, '工作备份');
  const destination = resolve(root, '恢复数据');
  const initial = { username: 'wen.maintainer', name: '温启' };
  const password = randomBytes(18).toString('base64url');
  const original = openStore(data, undefined, password, initial);
  let restored;
  try {
    const record = original.records().find(row => row.type === 'Person');
    const contents = Buffer.from('需求会议摘录\n账号权限由经办经理确认', 'utf8');
    const sha256 = createHash('sha256').update(contents).digest('hex');
    const now = new Date().toISOString();
    original.db.exec('PRAGMA wal_autocheckpoint=0');
    original.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)').run(
      'shared-note', record.id, '会议摘录.txt', 'text/plain', contents.length, sha256, now, initial.username, contents,
    );
    original.saveThread(initial.username, { id: 'research', kind: 'requirement-analysis', messages: [{ text: '重开后核对材料' }], updatedAt: now });
    original.saveAnalysisMaterial('research', 'document-a', contents);
    original.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)').run(
      'lesson-a', initial.username, 'research', record.id, 'published', 1, now, '{"title":"材料复核"}',
    );
    const skill = 'coremind/业务会话/skills/需求核对/SKILL.md';
    await mkdir(dirname(resolve(source, skill)), { recursive: true });
    await writeFile(resolve(source, skill), '# 需求核对\n记录结论与依据。', 'utf8');
    const sessionId = randomBytes(16).toString('hex');
    const config = parseAndValidate({
      schemaVersion: 2,
      name: '备份验收',
      provider: { id: 'local-business-probe', baseUrl: 'http://127.0.0.1:1/v1', model: 'deepseek-flash', contextWindow: 128_000, maxTokens: 8000 },
      agents: { analysis: { systemPrompt: '核对备份中的原会话。', tools: [] } },
      defaultAgent: 'analysis',
      session: { enabled: true },
    }).config;
    const sessionRoot = base => resolve(base, 'coremind', sessionId);
    const sessionPath = base => resolve(sessionRoot(base), 'sessions', `${sessionId}.jsonl`);
    const openCoreMind = base => {
      const cwd = sessionRoot(base);
      return CoreMindRuntime.create({ config, cwd, configDir: cwd, sessionId, env: {}, toolEnv: {} });
    };
    await mkdir(sessionRoot(source));
    await openCoreMind(source);
    const entry = { kind: 'entry', type: 'message', lane: 'main', id: 'message-1', seq: 1, parentId: null,
      timestamp: Date.now(), message: { role: 'user', content: '核对会话原文。', timestamp: Date.now() } };
    await appendFile(sessionPath(source), `${JSON.stringify(entry)}\n`, 'utf8');
    assert.equal((await openCoreMind(source)).resumedContextLength, 1);
    assert.ok((await stat(`${data}-wal`)).size > 0);
    assert.equal(await backupWork(source, snapshot), snapshot);
    assert.deepEqual((await readdir(snapshot)).sort(), ['coremind', 'manifest.json', 'work.sqlite']);
    assert.equal(await restoreWork(snapshot, destination), destination);
    const originalSession = (await readFile(sessionPath(snapshot), 'utf8')).split('\n');
    const restoredSession = (await readFile(sessionPath(destination), 'utf8')).split('\n');
    assert.deepEqual(JSON.parse(restoredSession[0]), { ...JSON.parse(originalSession[0]), cwd: sessionRoot(destination) });
    assert.deepEqual(restoredSession.slice(1), originalSession.slice(1));
    assert.equal((await stat(sessionPath(destination))).nlink, 2);
    const sessionDirectories = (await readdir(dirname(sessionPath(destination)), { withFileTypes: true })).filter(item => item.isDirectory());
    assert.equal(sessionDirectories.length, 1);
    assert.equal((await openCoreMind(destination)).resumedContextLength, 1);
    restored = openStore(resolve(destination, 'work.sqlite'));
    assert.equal((await restored.authenticate(initial.username, password)).personId, record.id);
    assert.equal(restored.records().find(row => row.id === record.id).data.nameZh, initial.name);
    assert.deepEqual(Buffer.from(restored.db.prepare('SELECT content FROM files WHERE id=?').get('shared-note').content), contents);
    assert.equal(restored.thread(initial.username, 'research').messages[0].text, '重开后核对材料');
    assert.deepEqual(Buffer.from(restored.db.prepare('SELECT content FROM analysis_material_files WHERE id=?').get('document-a').content), contents);
    assert.equal(restored.db.prepare('SELECT status FROM analysis_learning WHERE id=?').get('lesson-a').status, 'published');
    assert.equal(await readFile(resolve(destination, skill), 'utf8'), await readFile(resolve(source, skill), 'utf8'));
    await assert.rejects(restoreWork(snapshot, destination), /目标目录已存在/);
    await assert.rejects(backupWork(source, resolve(source, '不应生成')), /源目录之外/);
    await writeFile(resolve(snapshot, skill), '损坏的字节', 'utf8');
    const bad = resolve(root, '校验未通过');
    await assert.rejects(restoreWork(snapshot, bad), /备份校验失败/);
    await assert.rejects(access(bad), { code: 'ENOENT' });
  } finally {
    restored?.close();
    original.close();
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.match(basename(root), /^rd-nexus-work-backup-/);
    await rm(root, { recursive: true, force: true });
  }
});
