import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createKnowledgeReview } from '../../server/knowledge/knowledge-review.ts';
import { nextCalendarDate, shanghaiDate } from '../../shared/time/time.mjs';

const posted = { id: '知识-第1版', seriesId: '知识系列', ownerId: '起草人' };
const next = { id: '知识-第2版', seriesId: '知识系列', ownerId: '修订人' };
const reader = { canSetReview: false, canManage: false, canGiveFeedback: true };
const manager = { canSetReview: true, canManage: true, canGiveFeedback: true };
const name = id => id;

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return createKnowledgeReview(db);
}

test('反馈定位到提交时的版本，只有维护岗和反馈者可查看内容', t => {
  const reviews = fixture(t);
  const inquiry = reviews.feedback(posted, '同事甲', '建议补充回归范围说明', '第 2 页');
  const unseen = reviews.feedback(posted, '同事乙', '链接指向旧版');
  const own = reviews.describe(posted, '同事甲', reader, name).feedback;
  assert.deepEqual(own.map(({ id, location, status }) => [id, location, status]), [[inquiry.id, '第 2 页', 'open']]);
  assert.equal(reviews.describe(posted, '起草人', manager, name).feedback.length, 2);
  assert.equal(reviews.describe(next, '起草人', manager, name).feedback.length, 0);

  reviews.complete(posted, '起草人', 'revise', '按照反馈补充说明', [inquiry.id], undefined, next.id);
  const accepted = reviews.describe(posted, '同事甲', reader, name);
  assert.deepEqual(accepted.feedback.map(({ status, decision }) => [status, decision]), [['closed', 'revise']]);
  assert.equal(accepted.lastReview, undefined);
  const internal = reviews.describe(posted, '起草人', manager, name);
  assert.equal(internal.lastReview.revisionId, next.id);
  assert.equal(internal.lastReview.reason, '按照反馈补充说明');
  assert.equal(internal.lastReview.actorName, '起草人');
  assert.equal(internal.feedback.find(item => item.id === unseen.id).status, 'open');
});

test('复审按上海日期判断，交接沿用同一知识系列，日期和反馈随原版本保留', t => {
  const reviews = fixture(t);
  assert.equal(reviews.currentOwner(posted), '起草人');
  assert.throws(() => reviews.setDate(posted, '2026-02-30'), { status: 422 });
  const today = shanghaiDate();
  const tomorrow = nextCalendarDate(today);
  reviews.setDate(posted, today);
  assert.equal(reviews.describe(posted, '起草人', manager, name).due, true);
  const { id } = reviews.feedback(posted, '同事甲', '需要核对适用范围');
  const beforeTransfer = reviews.describe(next, '起草人', manager, name).version;

  reviews.transfer(posted, '部门负责人', '接手人');
  assert.throws(() => reviews.checkVersion(next, beforeTransfer), { status: 409 });
  assert.equal(reviews.currentOwner(posted), '接手人');
  assert.equal(reviews.currentOwner(next), '接手人');
  const transferred = reviews.describe(posted, '接手人', manager, name);
  assert.equal(transferred.due, true);
  assert.equal(transferred.feedback[0].status, 'open');

  reviews.complete(posted, '接手人', 'continue', '当前仍然适用', [id], tomorrow);
  const scheduled = reviews.describe(posted, '接手人', manager, name);
  assert.equal(scheduled.dueOn, tomorrow);
  assert.equal(scheduled.due, false);
  assert.equal(scheduled.feedback[0].status, 'closed');
  reviews.setDate(posted, '');
  assert.equal(reviews.describe(posted, '接手人', manager, name).dueOn, undefined);
  assert.equal(reviews.describe(next, '接手人', manager, name).dueOn, undefined);
});
