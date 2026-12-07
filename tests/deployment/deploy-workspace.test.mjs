import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { restoreCompatibleWorkspace } from '../../scripts/deploy-workspace.mjs';
import { backupWork } from '../../scripts/backup/work-backup.mjs';
import { deploymentHoldPath } from '../../server/deployment/deployment-hold.mjs';
import { createApp } from '../../server/index.mjs';
import { openStore } from '../../server/storage/store.mjs';

test('兼容的回退保留新写入，不兼容的真实迁移先保全工作库再恢复原记录和附件', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'rdnexus-deploy-workspace-'));
  const current = resolve(directory, 'work');
  const snapshot = resolve(directory, 'snapshot');
  const filename = resolve(current, 'work.sqlite');
  const account = { username: 'qa.owner', name: '发布验收' };
  const password = randomBytes(24).toString('base64url');
  const fileId = randomUUID();
  const attachment = Buffer.from([0, 4, 127, 128, 255]);
  const original = openStore(filename, undefined, password, account);
  try {
    const candidateVersion = original.db.prepare('PRAGMA user_version').get().user_version + 1;
    const originalRecord = original.records().find(row => row.type === 'Person');
    const file = original.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)');
    file.run(fileId, originalRecord.id, '设备照片.bin', 'application/octet-stream', attachment.length, 'hash-1',
      new Date().toISOString(), account.username, attachment);
    await mkdir(resolve(current, 'coremind'));
    await writeFile(resolve(current, 'coremind', 'check.txt'), '发布前的会话内容', 'utf8');
    await backupWork(current, snapshot);
    original.save([{ ...originalRecord, data: { ...originalRecord.data, nameZh: '上线后已更新' } }]);
    assert.equal(await restoreCompatibleWorkspace(current, snapshot), null);
    assert.equal(original.records().find(row => row.id === originalRecord.id).data.nameZh, '上线后已更新');
    original.close();

    const migrated = new DatabaseSync(filename);
    try {
      migrated.exec('BEGIN; CREATE TABLE candidate_marker(id TEXT PRIMARY KEY); PRAGMA user_version=' + candidateVersion + '; COMMIT');
      migrated.prepare('INSERT INTO candidate_marker VALUES(?)').run('候选版新增数据');
    } finally { migrated.close(); }
    assert.throws(() => openStore(filename), /工作库结构版本不受当前服务支持/u);
    await writeFile(resolve(current, 'coremind', 'check.txt'), '候选版内容', 'utf8');
    const preserved = await restoreCompatibleWorkspace(current, snapshot);
    assert.ok(preserved);

    const restoredApp = createApp({ filename });
    const restored = restoredApp.store;
    const oldCandidate = new DatabaseSync(resolve(preserved, 'work.sqlite'), { readOnly: true });
    try {
      await new Promise(ready => restoredApp.server.listen(0, '127.0.0.1', ready));
      const origin = 'http://127.0.0.1:' + restoredApp.server.address().port;
      const health = await fetch(origin + '/api/health');
      assert.deepEqual(await health.json(), { status: 'ok' });
      const login = await fetch(origin + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: account.username, password }) });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie').split(';')[0];
      const download = await fetch(origin + '/api/files/' + fileId, { headers: { Cookie: cookie } });
      assert.equal(download.status, 200);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), attachment);
      assert.equal((await restored.authenticate(account.username, password)).name, account.name);
      assert.deepEqual(restored.records().find(row => row.id === originalRecord.id), originalRecord);
      assert.deepEqual(Buffer.from(restored.db.prepare('SELECT content FROM files WHERE id=?').get(fileId).content), attachment);
      assert.equal(await readFile(resolve(current, 'coremind', 'check.txt'), 'utf8'), '发布前的会话内容');
      assert.equal(oldCandidate.prepare('PRAGMA user_version').get().user_version, candidateVersion);
      assert.equal(oldCandidate.prepare('SELECT id FROM candidate_marker').get().id, '候选版新增数据');
      assert.equal(JSON.parse(oldCandidate.prepare('SELECT json FROM records WHERE id=?').get(originalRecord.id).json).data.nameZh, '上线后已更新');
      assert.equal(await readFile(resolve(preserved, 'coremind', 'check.txt'), 'utf8'), '候选版内容');
    } finally { oldCandidate.close(); await restoredApp.close(); }
  } finally {
    if (original.db.isOpen) original.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('候选实例只开放健康检查，解除维护后恢复原账号办公和业务写入', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'rdnexus-deploy-hold-'));
  const hold = deploymentHoldPath(resolve(directory, 'work'));
  const password = randomBytes(24).toString('base64url');
  const app = createApp({ filename: ':memory:', deploymentHold: hold, initialPassword: password,
    initialAdmin: { username: 'qa.owner', name: '发布验收' } });
  try {
    await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
    const port = app.server.address().port;
    const request = (path, options) => fetch('http://127.0.0.1:' + port + path, options);
    const loginOptions = { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'qa.owner', password }) };
    const login = await request('/api/login', loginOptions);
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const record = { type: 'Person', data: { nameZh: '维护验证人员' } };
    const submitOptions = { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(record) };
    await mkdir(hold);
    const before = app.store.db.prepare('SELECT count(*) AS count FROM audit').get().count;
    const health = await request('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('X-RD-Nexus-Release-Hold'), '1');
    assert.equal((await request('/api/session', { headers: { Cookie: cookie } })).status, 503);
    assert.equal((await request('/api/login', loginOptions)).status, 503);
    assert.equal((await request('/api/records', submitOptions)).status, 503);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM audit').get().count, before);
    assert.ok(!app.store.records().some(row => row.data.nameZh === record.data.nameZh));

    await rmdir(hold);
    assert.equal((await request('/api/health')).headers.has('X-RD-Nexus-Release-Hold'), false);
    assert.equal((await request('/api/records', submitOptions)).status, 201);
    assert.ok(app.store.records().some(row => row.data.nameZh === record.data.nameZh));
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});
