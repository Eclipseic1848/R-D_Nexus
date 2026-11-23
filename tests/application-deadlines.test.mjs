import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply } from '../server/assistant.mjs';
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
const ask = contextId => assistantReply({
  records, user, capabilityId: 'application.deadlines', contextId, message: '查看申报期限',
  canRead: () => true, canWrite: () => true,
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
