import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply, visibleThread } from '../server/assistant.mjs';
import { shanghaiDate } from '../server/time.mjs';

const user = { id: 'ip', role: 'manager', personId: 'PERSON-IP', managementOrgId: 'ORG-IP' };
const today = new Date(shanghaiDate() + 'T00:00:00Z').getTime();
const offset = days => new Date(today + days * 86400000).toISOString().slice(0, 10);
const record = (id, type, data) => ({ id, type, version: 1, frozen: true, data: { entityId: id, nameZh: id, ...data } });
const records = [
  record('STATUS-ACTIVE', 'ControlledConcept', { nameZh: '进行中' }),
  record('STATUS-DONE', 'ControlledConcept', { nameZh: '已完成' }),
  record('APP-1', 'ApplicationCase', { currentStatus: 'STATUS-ACTIVE', internalDueOn: offset(5) }),
  record('APP-2', 'ApplicationCase', { currentStatus: 'STATUS-ACTIVE', internalDueOn: offset(-2) }),
  record('APP-3', 'ApplicationCase', { currentStatus: 'STATUS-ACTIVE', internalDueOn: offset(60) }),
  record('APP-4', 'ApplicationCase', { currentStatus: 'STATUS-DONE', internalDueOn: offset(3) }),
];
const ask = (contextId, source = records, canRead = () => true) => assistantReply({
  records: source, user, capabilityId: 'application.deadlines', contextId, message: '查看申报期限',
  canRead, canWrite: () => true,
});

test('列出逾期和 30 天内到期的未完成申报', () => {
  const reply = ask();
  assert.match(reply.content, /逾期 1 项、30 天内到期 1 项/u);
  assert.match(reply.content, /APP-1.*剩余 5 天/u);
  assert.match(reply.content, /APP-2.*逾期 2 天/u);
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['APP-1', 'APP-2']));
});

test('指定申报时只返回该申报', () => {
  const reply = ask('APP-1');
  assert.deepEqual(reply.references.map(item => item.id), ['APP-1']);
  assert.doesNotMatch(reply.content, /APP-2/u);
});

test('审查轮次单列正式答复截止日，仅提醒可见申报的待答复轮次', () => {
  const round = (id, application, status, days) => record(id, 'ExaminationRound', {
    examinationCase: application, currentStatus: status, replyDueOn: offset(days), internalDueOn: offset(days - 2),
  });
  const source = [
    ...records,
    record('STATUS-PENDING', 'ControlledConcept', { nameZh: '待答复' }),
    record('STATUS-REPLIED', 'ControlledConcept', { nameZh: '已答复' }),
    record('STATUS-WITHDRAWN', 'ControlledConcept', { nameZh: '已撤回' }),
    record('APP-WITHDRAWN', 'ApplicationCase', { currentStatus: 'STATUS-WITHDRAWN' }),
    round('ROUND-TODAY', 'APP-1', 'STATUS-PENDING', 0),
    round('ROUND-OVERDUE', 'APP-1', 'STATUS-PENDING', -1),
    round('ROUND-FUTURE', 'APP-1', 'STATUS-PENDING', 31),
    round('ROUND-REPLIED', 'APP-1', 'STATUS-REPLIED', 0),
    round('ROUND-HIDDEN', 'APP-1', 'STATUS-PENDING', 0),
    round('ROUND-OTHER', 'APP-2', 'STATUS-PENDING', 0),
    round('ROUND-FINISHED-CASE', 'APP-4', 'STATUS-PENDING', 0),
    round('ROUND-WITHDRAWN', 'APP-WITHDRAWN', 'STATUS-PENDING', 0),
  ];
  const canRead = (_, item) => item.id !== 'ROUND-HIDDEN';
  const reply = ask('APP-1', source, canRead);
  assert.match(reply.content, /内部截止.*剩余 5 天/u);
  assert.match(reply.content, /正式答复截止日：逾期 1 轮、30 天内到期 1 轮/u);
  assert.match(reply.content, /ROUND-TODAY.*今天到期/u);
  assert.match(reply.content, /ROUND-OVERDUE.*逾期 1 天/u);
  assert.deepEqual(reply.references.map(item => item.id), ['APP-1', 'ROUND-OVERDUE', 'ROUND-TODAY']);
  assert.ok(!ask(undefined, source, canRead).references.some(item => ['ROUND-FINISHED-CASE', 'ROUND-WITHDRAWN'].includes(item.id)));
});

test('仅正式期限命中时引用父申报，权限变更后不展示原申报名', () => {
  const source = [
    ...records,
    record('STATUS-PENDING', 'ControlledConcept', { nameZh: '待答复' }),
    record('ROUND-FORMAL', 'ExaminationRound', { examinationCase: 'APP-3', currentStatus: 'STATUS-PENDING', replyDueOn: offset(1) }),
  ];
  const original = ask(undefined, source);
  assert.match(original.content, /APP-3 · ROUND-FORMAL/u);
  const updated = visibleThread({ messages: [original] }, source, user, (_, item) => item.id !== 'APP-3');
  assert.match(updated.messages[0].content, /访问权限已变更/u);
  assert.doesNotMatch(updated.messages[0].content, /APP-3|ROUND-FORMAL/u);
});
