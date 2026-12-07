import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { memoryTestBackend } from '../fixtures/memory-backend.mjs';

test('恢复对账用当前工作库重投条目并重放遗忘', async t => {
  const memoryBackend = memoryTestBackend();
  const app = createApp({ seed: seedRecords, filename: ':memory:', initialPassword: randomUUID(), memoryBackend });
  t.after(() => app.close());
  const bank = memoryBackend.bank('personal', 'member');
  const id = randomUUID();
  const query = '准备下次例会提纲';
  const source = '准备周会材料时，先列需要我拍板的事项。';
  const db = app.store.db;
  db.prepare('INSERT INTO personal_memories VALUES (?,?,?,?,?)').run(id, 'member', source, source, new Date().toISOString());
  assert.deepEqual(await app.syncMemory(), { personal: 1, shared: 0 });
  assert.deepEqual(await app.syncMemory(), { personal: 0, shared: 0 });
  assert.ok((await memoryBackend.recall(bank, query, [id])).some(hit => hit.id === id));
  db.prepare('DELETE FROM personal_memories WHERE id=?').run(id);
  assert.equal((await app.syncMemory()).personal, 1);
  assert.deepEqual(await memoryBackend.recall(bank, query, [id]), []);
  // 用旧版本文档模拟 Hindsight 快照恢复后带回已遗忘内容。
  await memoryBackend.retain(bank, id, source, 'old-backup');
  assert.ok((await memoryBackend.recall(bank, query, [id])).some(hit => hit.version === 'old-backup'));
  assert.equal((await app.syncMemory({ force: true })).personal, 1);
  assert.deepEqual(await memoryBackend.recall(bank, query, [id]), []);
});
