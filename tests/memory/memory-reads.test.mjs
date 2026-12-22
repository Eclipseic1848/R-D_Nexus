import assert from 'node:assert/strict';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { createPersonalMemory } from '../../server/memory/personal-memory.ts';
import { createSharedMemory } from '../../server/memory/shared-memory.ts';
import { openStore } from '../../server/storage/store.mjs';
import { inMemoryTestBackend } from '../fixtures/memory-backend.mjs';

test('个人列表一次读取本人的偏好及同步状态，其他账号回执不生效', t => {
  const store = openStore(':memory:', undefined, 'memory-read-test-password', { username: 'owner', name: '经办人' });
  t.after(() => store.close());
  const memory = createPersonalMemory(store.db);
  store.db.prepare('INSERT INTO users(username) VALUES (?)').run('other');
  const insert = store.db.prepare('INSERT INTO personal_memories(id, username, text, matchKey, updatedAt) VALUES (?,?,?,?,?)');
  for (const id of ['A', 'B', 'C', 'D', 'E']) insert.run(id, id === 'E' ? 'other' : 'owner', '先核对' + id, id, '2026-12-01');
  const mark = store.db.prepare('INSERT INTO personal_memory_hindsight(id, username, version, synced) VALUES (?,?,?,?)');
  mark.run('A', 'owner', '1', 1);
  mark.run('B', 'owner', '1', 0);
  mark.run('C', 'other', '1', 1);
  const get = t.mock.method(StatementSync.prototype, 'get');
  const all = t.mock.method(StatementSync.prototype, 'all');
  const list = memory.list('owner');
  assert.deepEqual(list.map(item => [item.id, item.pending]), [['D', true], ['C', true], ['B', true], ['A', undefined]]);
  assert.deepEqual(Object.keys(list.at(-1)).sort(), ['id', 'kind', 'text', 'updatedAt']);
  assert.equal(all.mock.callCount() + get.mock.callCount(), 1);
});

test('共享记忆每次核对只读取一次记录，召回期间撤回的知识不再返回', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const backend = inMemoryTestBackend();
  const rows = ['A', 'B'].map(id => ({ id, type: 'KnowledgeItem', version: 1,
    data: { nameZh: id, answerText: '需求验收' + id },
    knowledgeLibrary: { scope: 'center', organizationId: 'org', seriesId: id, revision: 1, status: 'published' } }));
  let reads = 0;
  const store = { db, records() { reads++; return structuredClone(rows); } };
  const memory = createSharedMemory(store, { ...backend, async recall(...args) {
    rows[1].knowledgeLibrary.status = 'withdrawn';
    return backend.recall(...args);
  } });
  await memory.sync();
  reads = 0;
  const hits = await memory.search('需求验收', (records = store.records()) => records);
  assert.deepEqual(hits.map(hit => hit.item.id), ['A']);
  assert.equal(reads, 2);
});
