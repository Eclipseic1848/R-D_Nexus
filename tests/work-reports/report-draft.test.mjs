import assert from 'node:assert/strict';
import test from 'node:test';
import { readDraft, resolveWorkReportDate, writeDraft } from '../../src/work-reports/report-draft.ts';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
    key: () => data.keys(),
  };
}

test('本地草稿可读写并按业务键隔离', () => {
  globalThis.sessionStorage = memoryStorage();
  writeDraft('["work-report","u1","2026-11-23"]', { sourceText: '改接口', rows: [] });
  assert.deepEqual(readDraft('["work-report","u1","2026-11-23"]'), { sourceText: '改接口', rows: [] });
  assert.equal(readDraft('["work-report","u1","2026-11-24"]'), undefined);
});

test('清除草稿、损坏内容和浏览器禁用暂存都不影响继续编辑', () => {
  globalThis.sessionStorage = memoryStorage();
  writeDraft('k', '正文');
  writeDraft('k', undefined);
  assert.equal(readDraft('k'), undefined);
  globalThis.sessionStorage.setItem('bad', '{');
  assert.equal(readDraft('bad'), undefined);
  globalThis.sessionStorage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); },
  };
  assert.equal(readDraft('k'), undefined);
  assert.doesNotThrow(() => writeDraft('k', '正文'));
});

test('日报日期优先原记录，其次本账号最近查看的日期', () => {
  const state = { workReport: { accountId: 'u1', date: '2026-11-20' } };
  assert.equal(resolveWorkReportDate('2026-07-01', state, 'u1', '2026-11-23'), '2026-07-01');
  assert.equal(resolveWorkReportDate(undefined, state, 'u1', '2026-11-23'), '2026-11-20');
  assert.equal(resolveWorkReportDate(undefined, state, 'u2', '2026-11-23'), '2026-11-23');
  assert.equal(resolveWorkReportDate(undefined, null, 'u1', '2026-11-23'), '2026-11-23');
});
