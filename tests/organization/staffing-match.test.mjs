import assert from 'node:assert/strict';
import test from 'node:test';
import { staffingMatch, staffingTasks } from '../../server/organization/staffing-match.ts';

const row = (type, id, data = {}) => ({ type, id, version: 1, archived: false, frozen: false, data: { nameZh: id, ...data } });
const concept = label => row('ControlledConcept', label);
const people = (...ids) => ids.map(id => row('Person', id));
const assessment = (id, person, fields = {}) => row('CapabilityAssessment', id, { assessesAgent: person, assessesCapability: 'SKILL',
  effectiveFrom: '2026-10-01', effectiveTo: '2026-12-01', supportedBy: ['DOC'], currentStatus: '已确认', resultCode: 'Pass', ...fields });
const booking = (id, person, from, to, fields = {}) => row('WorkAllocation', id, { workAssignee: person, workFor: 'OTHER',
  effortValue: 6, effortUnit: 'person-hour', currentStatus: '已生效', effectiveFrom: from, effectiveTo: to, ...fields });
const leave = (id, person, from, to, fields = {}) => row('LeaveRequest', id, { ownedBy: person, currentStatus: '已批准',
  effectiveFrom: from, effectiveTo: to, ...fields });
const fixture = () => [
  ...['进行中', '已完成', '已确认', '已生效', '已批准', '草稿'].map(concept),
  ...people('陆玥', '沈程', '周妍', '陈帆', '刘卓', '韩栋'),
  row('Project', 'PRJ', { ownedBy: 'LEAD', participatedBy: ['陆玥', '沈程', '周妍', '陈帆', '刘卓'] }),
  row('Project', 'FOREIGN', { ownedBy: 'OTHER-LEAD' }),
  row('Task', 'TASK', { taskInProject: 'PRJ', targetsSkill: ['SKILL'], plannedStart: '2026-11-10', plannedEnd: '2026-11-20',
    effortValue: 8, effortUnit: 'person-hour', currentStatus: '进行中' }),
  row('Task', 'OTHER', { taskInProject: 'FOREIGN' }),
  row('Task', 'DONE', { taskInProject: 'PRJ', currentStatus: '已完成' }),
  row('Skill', 'SKILL', { nameZh: '视觉标注' }),
  row('Document', 'DOC', { nameZh: '标注实操记录' }),
  assessment('ASSESS-LU', '陆玥'),
  assessment('ASSESS-SHEN', '沈程', { resultCode: '熟练' }),
  assessment('ASSESS-ZHOU', '周妍'),
  assessment('ASSESS-CHEN', '陈帆', { effectiveTo: '2026-11-13' }),
  assessment('ASSESS-LIU', '刘卓', { private: true }),
  assessment('ASSESS-HAN', '韩栋'),
  booking('BOOK-LU', '陆玥', '2026-11-10', '2026-11-14'),
  booking('BOOK-LU-PRIVATE', '陆玥', '2026-11-12', '2026-11-18', { private: true, nameZh: '受限项目名称' }),
  booking('BOOK-HAN-LATER', '韩栋', '2026-11-16', '2026-11-20'),
  leave('LEAVE-HAN-BEFORE', '韩栋', '2026-11-11', '2026-11-13'),
  leave('LEAVE-ZHOU', '周妍', '2026-11-15', '2026-11-17', { nameZh: '不宜公开的请假原因' }),
];
const manager = { role: 'manager', personId: 'LEAD' };
const query = { taskId: 'TASK', start: '2026-11-13', end: '2026-11-15', hours: 8 };
const args = { user: manager, canRead: (_user, record) => !record.data.private,
  canWrite: (user, record) => user.role === 'manager' && record.data.taskInProject === 'PRJ' };

test('能力评价、确认安排及已批准请假共同决定候选排序，区间边界和隐私同时生效', () => {
  const records = fixture();
  const source = { ...args, records };
  assert.deepEqual(staffingTasks(source).map(item => [item.id, item.hours, item.end]), [['TASK', 8, '2026-11-20']]);
  const result = staffingMatch({ ...source, query });
  assert.deepEqual(result.requiredSkills.map(skill => skill.title), ['视觉标注']);
  assert.equal(result.candidates[0].person.id, '韩栋');
  const candidates = Object.fromEntries(result.candidates.map(candidate => [candidate.person.id, candidate]));
  assert.equal(candidates['韩栋'].status, 'recommended');
  assert.equal(candidates['韩栋'].assessments[0].evidence[0].id, 'DOC');
  assert.equal(candidates['韩栋'].allocations.length, 0);
  assert.equal(candidates['韩栋'].unavailablePeriods.length, 0);
  assert.equal(candidates['陆玥'].status, 'review');
  assert.equal(candidates['陆玥'].hiddenAllocations, 1);
  assert.deepEqual(candidates['陆玥'].allocations.map(({ id, start, end, hours }) => ({ id, start, end, hours })), [
    { id: 'BOOK-LU', start: '2026-11-10', end: '2026-11-13', hours: 6 },
  ]);
  assert.equal(candidates['沈程'].assessments[0].result, '熟练');
  assert.match(candidates['沈程'].missing.join(' '), /核对.+评价结论/);
  assert.equal(candidates['周妍'].status, 'unavailable');
  assert.equal(candidates['周妍'].unavailablePeriods[0].end, '2026-11-16');
  assert.match(candidates['陈帆'].missing.join(' '), /有效期未覆盖安排期间/);
  assert.equal(candidates['刘卓'].assessments.length, 0);
  assert.match(candidates['刘卓'].missing.join(' '), /缺少.+已确认能力评价/);
  assert.doesNotMatch(JSON.stringify(result), /受限项目名称|BOOK-LU-PRIVATE|不宜公开的请假原因|ASSESS-LIU/);
});

test('以最新适用评价为准，允许单日安排并提示待补条件，限制项目范围与岗位', () => {
  const records = fixture();
  records.push(assessment('NEW-ASSESS-HAN', '韩栋', { effectiveFrom: '2026-11-14', resultCode: 'Fail' }));
  const result = staffingMatch({ ...args, records, query: { ...query, start: '2026-11-14', end: '2026-11-14' } });
  const han = result.candidates.find(candidate => candidate.person.id === '韩栋');
  assert.equal(han.assessments[0].id, 'NEW-ASSESS-HAN');
  assert.equal(han.status, 'review');
  assert.match(han.missing.join(' '), /评价未达标/);
  assert.throws(() => staffingMatch({ ...args, records, query: { ...query, taskId: 'OTHER' } }), /所属项目/);
  assert.throws(() => staffingMatch({ ...args, records, query: { ...query, hours: 0 } }), /大于 0 人时/);
  assert.throws(() => staffingMatch({ ...args, records, query: { ...query, start: '2026-11-31' } }), /有效/);
  assert.throws(() => staffingMatch({ ...args, records, user: { role: 'viewer' }, query }), /项目主管/);
  records.find(record => record.id === 'TASK').data.targetsSkill = [];
  assert.match(staffingMatch({ ...args, records, query }).conditions.join(' '), /尚未登记所需技能/);
});
