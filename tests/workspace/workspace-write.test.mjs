import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';

test('正式模式编辑一条档案只更新这一条旧记录，保留来源并登记审计', async () => {
  const initialAdmin = { username: 'qa67-admin', name: '验收管理员' };
  const app = createApp({ filename: ':memory:', initialAdmin, initialPassword: randomBytes(18).toString('base64url') });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const headers = { Cookie: 'rd_session=' + app.store.createSession({ id: initialAdmin.username }), 'Content-Type': 'application/json' };
    const id = 'REQ-WORK-67';
    const creation = await fetch(base + '/api/records', {
      method: 'POST', headers, body: JSON.stringify({ type: 'Requirement', data: { entityId: id, nameZh: '验收需求' } }),
    });
    const created = await creation.json();
    assert.equal(creation.status, 201, JSON.stringify(created));
    const before = created.record;
    assert.ok(before.data.sourcedFrom?.length);
    const { db } = app.store;
    db.exec(`
      CREATE TEMP TABLE updated_rows (id TEXT NOT NULL);
      CREATE TEMP TRIGGER count_record_updates AFTER UPDATE ON main.records BEGIN
        INSERT INTO updated_rows VALUES (NEW.id);
      END;
    `);
    const response = await fetch(base + '/api/records/' + id, {
      method: 'PUT', headers,
      body: JSON.stringify({ version: before.version, data: { ...before.data, description: '已核对修改' } }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.record.version, before.version + 1);
    assert.deepEqual(db.prepare('SELECT id FROM updated_rows').all().map(row => row.id), [id]);
    const saved = app.store.records();
    assert.equal(saved.find(row => row.id === id).data.description, '已核对修改');
    assert.deepEqual(saved.find(row => row.id === id).data.sourcedFrom, before.data.sourcedFrom);
    assert.ok(saved.some(row => row.id === result.executionId && row.type === 'ActionExecution' && row.data.sourcedFrom?.length));
    assert.ok(saved.some(row => row.type === 'AuditRecord' && row.data.auditFor.includes(result.executionId) && row.data.sourcedFrom?.length));
  } finally {
    await app.close();
  }
});
