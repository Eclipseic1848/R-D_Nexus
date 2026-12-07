import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createWeKnoraLibrary } from '../../server/knowledge/weknora-library.ts';
import { WeKnoraError } from '../../server/knowledge/weknora.ts';

function libraryFixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE files (id TEXT PRIMARY KEY,recordId TEXT,name TEXT,sha256 TEXT,content BLOB)');
  const put = db.prepare('INSERT INTO files VALUES (?,?,?,?,?)');
  const remove = db.prepare('DELETE FROM files WHERE id=?');
  const documents = new Map(), published = new Map();
  const uploads = [], searches = [], repairs = [], removed = [];
  let onSearch = () => {}, onDocument = () => {}, unavailable = false, textReads = 0;
  const library = createWeKnoraLibrary(db, {
    async upload(name, bytes) {
      uploads.push(name);
      if (unavailable) throw new WeKnoraError(0);
      const id = '文档-' + Buffer.from(bytes).toString('utf8');
      if (!documents.has(id)) documents.set(id, { id, status: 'processing' });
      return documents.get(id);
    },
    async document(id) {
      await onDocument(id);
      if (!documents.has(id)) throw new WeKnoraError(404);
      return documents.get(id);
    },
    async reparse(id) {
      repairs.push(id);
      documents.set(id, { id, status: 'pending' });
    },
    async search(query, ids) {
      searches.push({ query, ids });
      await onSearch();
      return [...ids, '上游意外返回的文档'].map(id => ({
        id: '片段-' + id, documentId: id, content: '提交测试用例清单', locations: [{ label: '第 2 页', page: 2 }],
      }));
    },
    async remove(id) {
      removed.push(id);
      documents.delete(id);
    },
  }, ids => {
    textReads++;
    return new Map(ids.filter(id => published.has(id)).map(id => [id, published.get(id)]));
  });
  return {
    library, uploads, searches, repairs, removed,
    textReads: () => textReads,
    add: (id, recordId, bytes, name = '版本提测材料清单.pdf') => put.run(id, recordId, name, bytes, Buffer.from(bytes)),
    remove: id => remove.run(id),
    fileIds: id => db.prepare('SELECT id FROM files WHERE recordId=? ORDER BY rowid').all(id).map(file => file.id),
    publish: (id, text) => published.set(id, text),
    withdraw: id => published.delete(id),
    status: (id, status, message) => documents.set(id, { id, status, message }),
    forget: id => documents.delete(id),
    onSearch: fn => { onSearch = fn; },
    onDocument: fn => { onDocument = fn; },
    setUnavailable: value => { unavailable = value; },
  };
}

test('WeKnora 附件按业务版本保留映射，失败后可用上游解析重试', async t => {
  const f = libraryFixture(t);
  f.add('附件1', '首版', 'A');
  f.add('附件2', '首版', 'B', '笔记.txt');
  assert.deepEqual((await f.library.list('首版')).map(item => item.status), ['pending']);
  f.setUnavailable(true);
  await f.library.sync(['首版']);
  assert.equal((await f.library.list('首版'))[0].status, 'failed');
  f.setUnavailable(false);
  await f.library.sync(['首版']);
  assert.equal(f.uploads.length, 1);
  assert.equal(await f.library.retry('首版', '附件1'), true);
  await Promise.all([f.library.sync(['首版']), f.library.sync(['首版'])]);
  assert.equal(f.uploads.length, 2);
  assert.equal((await f.library.list('首版'))[0].status, 'processing');
  f.status('文档-A', 'failed', '无法读取第 2 页');
  assert.equal((await f.library.list('首版'))[0].message, '无法读取第 2 页');
  assert.equal(await f.library.retry('另一版本', '附件1'), false);
  assert.equal(await f.library.retry('首版', '附件1'), true);
  assert.deepEqual(f.repairs, ['文档-A']);
  f.status('文档-A', 'completed');
  assert.equal((await f.library.list('首版'))[0].status, 'ready');
  f.forget('文档-A');
  assert.equal((await f.library.list('首版'))[0].status, 'failed');
  assert.equal(await f.library.retry('首版', '附件1'), true);
  assert.equal((await f.library.list('首版'))[0].status, 'processing');
});

test('WeKnora 只向上游发送可见文档，回查授权和同一文档的引用', async t => {
  const f = libraryFixture(t);
  f.add('附件1', '初版', 'A');
  f.add('附件2', '新版', 'A');
  f.add('附件3', '限阅', 'B');
  await f.library.sync(['初版', '新版', '限阅']);
  f.status('文档-A', 'completed');
  f.status('文档-B', 'completed');
  assert.deepEqual(await f.library.search('送测前交什么？', () => []), []);
  assert.equal(f.searches.length, 0);
  assert.deepEqual((await f.library.search('送测前交什么？', () => ['新版'])).map(hit => ({
    fileId: hit.fileId, recordId: hit.recordId, page: hit.locations[0].page,
  })), [{ fileId: '附件2', recordId: '新版', page: 2 }]);
  assert.deepEqual(f.searches[0].ids, ['文档-A']);
  let visible = ['新版'];
  f.onSearch(() => { visible = []; });
  assert.deepEqual(await f.library.search('送测前交什么？', () => visible), []);

  f.remove('附件1');
  await f.library.prune();
  assert.deepEqual(f.removed, []);
  f.remove('附件2');
  f.add('附件4', '旧版修订', 'A');
  await f.library.prune();
  assert.deepEqual(f.removed, []);
  await f.library.sync(['旧版修订']);
  f.remove('附件4');
  await f.library.prune();
  assert.deepEqual(f.removed, ['文档-A']);
});

test('WeKnora 只索引生效的纯正文，修订后的引用指向新业务版本', async t => {
  const f = libraryFixture(t);
  await f.library.sync(['初版', '新版']);
  assert.deepEqual(f.uploads, []);
  assert.deepEqual(await f.library.search('送测前交什么？', () => ['初版', '新版']), []);

  f.publish('初版', 'V1 版本提测材料清单');
  await f.library.sync(['初版', '新版']);
  assert.deepEqual(f.uploads, ['初版.txt']);
  f.status('文档-V1 版本提测材料清单', 'completed');
  assert.deepEqual((await f.library.search('送测前交什么？', () => ['初版'])).map(hit => [
    hit.recordId, hit.fileId, hit.name,
  ]), [['初版', undefined, '正文']]);
  assert.deepEqual(await f.library.list('初版'), []);
  f.forget('文档-V1 版本提测材料清单');
  await f.library.sync(['初版']);
  assert.deepEqual(f.uploads, ['初版.txt']);
  await f.library.sync(['初版'], { verify: true });
  assert.deepEqual(f.uploads, ['初版.txt', '初版.txt']);

  f.publish('新版', 'V2 版本提测材料清单，附回归范围说明');
  f.withdraw('初版');
  await f.library.sync(['新版']);
  f.status('文档-V2 版本提测材料清单，附回归范围说明', 'completed');
  const answers = await f.library.search('送测前交什么？', () => ['新版']);
  assert.deepEqual(answers.map(hit => hit.recordId), ['新版']);
  await f.library.prune();
  assert.deepEqual(f.removed, ['文档-V1 版本提测材料清单']);
});

test('知识正文检索每轮只读取一次，异步查询后仍核对授权和正文变更', async t => {
  const f = libraryFixture(t);
  const ids = Array.from({ length: 12 }, (_, index) => '清单-' + index);
  for (const id of ids) f.publish(id, id + '原文');
  await f.library.sync(ids);
  for (const id of ids) f.status('文档-' + id + '原文', 'completed');
  let visible = ids;
  f.onSearch(() => { visible = ids.slice(1); });
  f.onDocument(() => { f.publish(ids[1], ids[1] + '新内容'); });

  const before = f.textReads();
  const hits = await f.library.search('送测前交什么？', () => visible);
  assert.equal(f.textReads() - before, 3);
  assert.deepEqual(new Set(hits.map(hit => hit.recordId)), new Set(ids.slice(2)));
  assert.equal(f.searches[0].ids.length, 12);
});

test('索引回执合计附件和正文，修复运行后重新解析失败和已取消的文档', async t => {
  const f = libraryFixture(t);
  f.add('附件1', '清单', 'A');
  f.add('附件2', '清单', 'B');
  f.publish('清单', '清单正文');
  assert.deepEqual(await f.library.status(['清单']), { failed: 0, pending: 3, ready: 0 });
  await f.library.sync(['清单']);
  f.status('文档-A', 'cancelled');
  f.status('文档-B', 'completed');
  f.status('文档-清单正文', 'failed');
  assert.deepEqual(await f.library.status(['清单']), { failed: 2, pending: 0, ready: 1 });
  await f.library.sync(['清单'], { verify: true });
  assert.deepEqual(f.repairs, ['文档-A', '文档-清单正文']);
  assert.deepEqual(await f.library.status(['清单']), { failed: 0, pending: 2, ready: 1 });
});

test('撤回归档清理远端索引，原件和当前草稿共用索引继续保留', async t => {
  const f = libraryFixture(t);
  f.add('附件1', '撤回版', 'A');
  f.add('附件2', '归档版', 'A');
  f.add('附件3', '归档版', 'B');
  f.add('附件4', '新草稿', 'A');
  await f.library.sync(['撤回版', '归档版']);
  const retired = () => ['撤回版', '归档版'];
  await f.library.prune(retired);
  assert.deepEqual(f.removed, ['文档-B']);
  assert.deepEqual(f.fileIds('归档版'), ['附件2', '附件3']);

  await f.library.sync(['新草稿']);
  await f.library.prune(retired);
  assert.deepEqual(f.removed, ['文档-B']);
  f.status('文档-A', 'completed');
  assert.deepEqual((await f.library.search('送测前交什么？', () => ['新草稿'])).map(hit => hit.fileId), ['附件4']);
  await f.library.prune(() => [...retired(), '新草稿']);
  assert.deepEqual(f.removed, ['文档-B', '文档-A']);
  assert.deepEqual(f.fileIds('新草稿'), ['附件4']);
  assert.deepEqual(f.fileIds('撤回版'), ['附件1']);
});
