import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { openStore } from '../../server/storage/store.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { createPersonalMemory } from '../../server/memory/personal-memory.ts';
import { memoryTestBackend } from '../fixtures/memory-backend.mjs';

test('撤回只删除本人选定的原记忆，模型判断期间已更正的内容须重新核对', async t => {
  const store = openStore(':memory:', seedRecords, randomUUID());
  t.after(() => store.close());
  const backend = memoryTestBackend();
  const memory = createPersonalMemory(store.db, backend);
  const original = '周会先写结论';
  const { savedPreferenceId: id } = await memory.savePreference('member', original);
  t.after(() => backend.forget(backend.bank('personal', 'member'), id));
  await assert.rejects(memory.forgetPreference('manager', id, original), { status: 404 });
  const revised = '周会先写交接事项';
  await memory.apply('member', { action: 'update', id, text: revised });
  await assert.rejects(memory.forgetPreference('member', id, original), { status: 409 });
  assert.equal(memory.list('member')[0].text, revised);
  assert.equal((await memory.forgetPreference('member', id, revised)).message, '已忘掉「' + revised + '」。');
  assert.deepEqual(memory.list('member'), []);
  assert.deepEqual(await backend.recall(backend.bank('personal', 'member'), revised, [id]), []);
});
