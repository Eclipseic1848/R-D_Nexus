import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeWenceRole } from '../../server/wence/wence-role-policy.ts';
import { personnelView } from '../../server/wence/wence-metrics.ts';
import { applicationReminders } from '../../server/applications/application-reminders.ts';
import { testRequestProgress } from '../../shared/quality/test-request.ts';

const row = (id, type, data = {}, extra = {}) => ({ id, type, data: { nameZh: id, ...data }, ...extra });
const state = (id, nameZh) => row(id, 'ControlledConcept', { nameZh });
const department = id => row(id, 'OrganizationalUnit', { orgUnitOf: 'center' });
const person = (id, org, manager) => row(id, 'Person', { belongsToOrg: [org], ...(manager && { ownedBy: manager }) });
const common = [
  row('center', 'OrganizationalUnit'), department('research1'), department('research2'), department('product'),
  department('test'), department('algorithm'), department('ip'), department('office'),
  row('outside', 'OrganizationalUnit'), person('lead1', 'research1'), person('lead2', 'research2'),
  person('staff1', 'research1'), person('staff2', 'research2'), person('product1', 'product'), person('product2', 'product'),
  person('worker1', 'product', 'product1'), person('worker2', 'product', 'product2'), person('tester', 'test'),
  person('algorithm-lead', 'algorithm'), person('legal', 'ip'), person('knowledge-lead', 'office'),
  state('accepted', '已确认'), state('enabled', '已生效'), state('draft', '草稿'),
  state('published', '已发布'), state('completed', '已完成'), state('reported', '已提交'), state('ended', '已结束'),
];
const run = (profile, actor, records, hidden = []) => {
  const all = common.concat(records);
  return new Map(scopeWenceRole(profile, { id: actor + '-login', role: 'manager', personId: actor },
    all.filter(row => !hidden.includes(row.id)), 'center', all).map(row => [row.id, row]));
};

test('获准问策的部门岗位可读已发布知识，范围沿用知识与原件读权', () => {
  const knowledge = (id, organizationId, status) => row(id, 'KnowledgeItem', {
    ownedBy: 'staff1', belongsToOrg: [organizationId], securityLevel: 'restricted', answerText: `${id} 的正文`,
  }, { knowledgeLibrary: { status, organizationId, seriesId: id, revision: 1 } });
  const rows = [knowledge('department-published', 'research1', 'published'), knowledge('center-published', 'center', 'published'),
    knowledge('reviewing', 'research1', 'submitted'), knowledge('withdrawn', 'research1', 'withdrawn'),
    knowledge('other-department', 'research2', 'published'), knowledge('source-no-longer-readable', 'research1', 'published')];
  const scoped = run('project', 'lead1', rows, ['other-department', 'source-no-longer-readable']);
  for (const id of ['department-published', 'center-published']) {
    assert.equal(scoped.get(id)?.wenceEvidence, 'record');
    assert.equal(scoped.get(id)?.data.answerText, `${id} 的正文`);
  }
  for (const id of ['reviewing', 'withdrawn', 'other-department', 'source-no-longer-readable']) assert.ok(!scoped.has(id), id);
});

test('项目主责和正式任命可查跨部工作，本部协作只查承担任务和直接依赖', () => {
  const records = [
    row('owned', 'Project', { ownedBy: 'lead1' }), row('participating', 'Project', { ownedBy: 'lead2', participatedBy: ['lead1'] }),
    row('appointed', 'Project', { belongsToOrg: ['research2'] }), row('expired', 'Project', { belongsToOrg: ['research2'] }),
    row('outside-project', 'Project', { ownedBy: 'lead1', belongsToOrg: ['outside'] }),
    row('pm', 'RoleDefinition', { nameZh: '项目经理' }),
    row('appointment', 'RoleAssignment', { assignmentAgent: 'lead1', assignmentScope: 'appointed', assignmentRole: 'pm', currentStatus: 'enabled' }),
    row('old-appointment', 'RoleAssignment', { assignmentAgent: 'lead1', assignmentScope: 'expired', assignmentRole: 'pm',
      currentStatus: 'enabled', effectiveTo: '2000-01-01' }),
    row('cross-task', 'Task', { taskInProject: 'owned', ownedBy: 'staff2' }),
    row('cross-milestone', 'Milestone', { milestoneOf: 'owned' }),
    row('worked', 'Task', { taskInProject: 'participating', ownedBy: 'staff1', dependsOn: ['dependency'] }),
    row('dependency', 'Task', { taskInProject: 'participating', ownedBy: 'staff2', dependsOn: ['private-task'], description: '外部方案' }),
    row('private-task', 'Task', { taskInProject: 'participating', ownedBy: 'staff2' }),
    row('salary', 'CompensationRecord', { amountFor: 'staff1', amount: 30000 }),
    row('leave', 'LeaveRequest', { nameZh: '私人就诊', description: '个人就诊情况', ownedBy: 'staff1', effectiveFrom: '2026-11-21' }),
    row('reported-hours', 'WorkLog', { nameZh: '设备维护具体内容', workFor: 'cross-task', workAssignee: 'staff2',
      effortValue: 8, effortUnit: '小时', currentStatus: 'reported' }),
    row('allocation', 'WorkAllocation', { workFor: 'cross-task', workAssignee: 'staff2', currentStatus: 'ended' }),
    row('ended-state', 'StateRecord', { stateOf: 'allocation', stateDimension: '业务办理',
      stateValue: 'ended', recordedAt: '2026-11-27T03:00:00+08:00' }),
    row('draft-hours', 'WorkLog', { workFor: 'cross-task', currentStatus: 'draft' }),
    row('budget', 'Budget', { amountFor: 'owned', amount: 50000, currency: 'CNY', currentStatus: 'accepted' }, { frozen: true }),
    row('cost', 'CostRecord', { amountFor: 'appointed', amount: 40000, currency: 'CNY', currentStatus: 'accepted' }, { frozen: true }),
    row('other-budget', 'Budget', { amountFor: 'participating', amount: 99000, currentStatus: 'accepted' }, { frozen: true }),
    row('pending-cost', 'CostRecord', { amountFor: 'owned', amount: 77800, currentStatus: 'accepted' }, { frozen: false }),
  ];
  const a = run('project', 'lead1', records);
  const b = run('project', 'lead2', records);
  assert.equal(a.get('owned').wenceProjectDuty, '本人负责');
  assert.equal(a.get('appointed').wenceProjectDuty, '本人负责');
  assert.equal(a.get('participating').wenceProjectDuty, '本部协作');
  assert.equal(b.get('participating').wenceProjectDuty, '本人负责');
  for (const id of ['owned', 'appointed', 'cross-task', 'cross-milestone', 'worked', 'dependency', 'reported-hours']) assert.ok(a.has(id), id);
  for (const id of ['expired', 'outside-project', 'private-task', 'salary', 'draft-hours', 'other-budget', 'pending-cost']) assert.ok(!a.has(id), id);
  assert.ok(b.has('private-task'));
  assert.ok(!b.has('budget'));
  assert.ok(!run('project', 'lead1', records, ['cost']).has('cost'));
  assert.equal(a.get('budget').data.amount, 50000);
  assert.equal(a.get('reported-hours').data.effortValue, 8);
  assert.equal(a.get('allocation').allocationEndedAt, Date.parse('2026-11-27T03:00:00+08:00'));
  assert.deepEqual(a.get('staff2').data, { nameZh: 'staff2' });
  assert.equal(a.get('dependency').data.description, undefined);
  assert.equal(a.get('leave').data.nameZh, '请假占用');
  assert.equal(a.get('leave').data.description, undefined);
});

test('项目岗位统计本部下级小组和已授权的跨部培训占用，保留原件权限', () => {
  const trainingId = 'joint-training-original';
  const trainingName = '保密客户培训方案';
  const records = [
    row('group', 'Team', { orgUnitOf: 'research1' }),
    row('subgroup', 'Team', { orgUnitOf: 'group' }),
    person('subgroup-member', 'subgroup'),
    ...[['lead1', 'research1'], ['subgroup-member', 'subgroup'], ['staff2', 'research2']].map(([id, org]) =>
      row(id + '-employment', 'Employment', { assignmentAgent: id, employmentUnit: org, effectiveFrom: '2026-01-01', currentStatus: 'accepted' })),
    row('attendance', 'AttendanceSummary', { aboutEntity: 'lead1', effectiveFrom: '2026-11-23', effectiveTo: '2026-11-28',
      recordBasis: ' 应出勤工时 ', isComplete: true, effortValue: 40, effortUnit: 'person-hour', currentStatus: 'accepted' }),
    row('staffing-project', 'Project', { ownedBy: 'lead1', belongsToOrg: 'research1' }),
    row('staffing-task', 'Task', { taskInProject: 'staffing-project' }),
    row('confirmed-allocation', 'WorkAllocation', { workFor: 'staffing-task', workAssignee: 'lead1', effectiveFrom: '2026-11-23',
      effectiveTo: '2026-11-26', effortValue: 24, effortUnit: 'person-hour', currentStatus: 'enabled' }),
    state('scheduled', '已安排'),
    row(trainingId, 'TrainingActivity', { nameZh: trainingName, participatedBy: ['lead1', 'staff2'],
      plannedStart: '2026-11-26T09:00:00+08:00', plannedEnd: '2026-11-26T12:00:00+08:00', currentStatus: 'scheduled' }),
  ];
  for (const [hidden, expectedHours] of [[[], [40, 27, 13]], [[trainingId], [40, 24, 16]]]) {
    const scoped = [...run('project', 'lead1', records, hidden).values()];
    const report = personnelView(scoped, '2026-11-25', '2026-11-23', '2026-11-27', undefined, 'research1');
    const lead = report.staffing.find(item => item.id === 'lead1');
    assert.deepEqual([lead.availableHours, lead.bookedHours, lead.candidateGapHours], expectedHours);
    assert.equal(report.confirmedPeople, 2);
    assert.deepEqual(report.staff.map(item => item.id).sort(), ['lead1', 'subgroup-member']);
    assert.deepEqual(lead.affectedProjects.map(item => item.id), ['staffing-project']);
    assert.ok(!report.references.includes(trainingId));
    const serialized = JSON.stringify({ scoped, report });
    for (const confidential of [trainingId, trainingName, 'staff2', 'research2']) assert.ok(!serialized.includes(confidential), confidential);
  }
});

test('两个产品总监各看自己的产品，明确共管的产品可共享，同客户不传递范围', () => {
  const records = [
    row('p1', 'Product', { ownedBy: 'product1' }), row('p2', 'Product', { ownedBy: 'product2' }),
    row('shared', 'Product', { belongsToOrg: ['product'], ownedBy: 'product1' }), row('unassigned', 'Product', { belongsToOrg: ['product'] }),
    row('product-role', 'RoleDefinition', { nameZh: '共同产品负责人' }),
    row('product-lead-role', 'RoleDefinition', { nameZh: '产品负责人' }),
    row('p1-exclusive-role', 'RoleAssignment', { assignmentAgent: 'product1', assignmentScope: 'p1',
      assignmentRole: 'product-lead-role', currentStatus: 'accepted' }),
    row('p2-exclusive-role', 'RoleAssignment', { assignmentAgent: 'product2', assignmentScope: 'p2',
      assignmentRole: 'product-lead-role', currentStatus: 'accepted' }),
    row('product-lead', 'RoleAssignment', { assignmentAgent: 'product1', assignmentScope: 'shared',
      assignmentRole: 'product-lead-role', currentStatus: 'accepted' }),
    row('joint', 'RoleAssignment', { assignmentAgent: 'product2', assignmentScope: 'shared', assignmentRole: 'product-role',
      currentStatus: 'enabled', effectiveFrom: '2024-01-01', description: '姓名职责以业务任命为准' }),
    row('joint-draft', 'RoleAssignment', { assignmentAgent: 'worker2', assignmentScope: 'shared',
      assignmentRole: 'product-role', currentStatus: 'draft' }),
    row('joint-expired', 'RoleAssignment', { assignmentAgent: 'worker2', assignmentScope: 'shared', assignmentRole: 'product-role',
      currentStatus: 'enabled', effectiveTo: '2000-01-01' }),
    row('v1', 'ProductVersion', { versionOf: 'p1' }), row('v2', 'ProductVersion', { versionOf: 'p2' }),
    row('r1', 'CustomerRequirement', { targetsVersion: ['v1'], unitPrice: 5000 }),
    row('r2', 'CustomerRequirement', { targetsVersion: ['v2'] }),
    row('customer', 'Organization', { contactReference: '13800000000', supportedBy: ['other-brief'], sourcedFrom: ['client-data'] }),
    row('other-brief', 'Document', { aboutEntity: ['p2'], description: '其他产品材料' }),
    row('client-data', 'SourceRecord', { description: '客户原始资料' }),
    row('feedback1', 'Feedback', { feedbackAbout: 'r1', requestedBy: 'customer' }),
    row('feedback2', 'Feedback', { feedbackAbout: 'r2', requestedBy: 'customer' }),
    row('external-plan', 'WorkAllocation', { nameZh: '另一个产品线的保密项目', workFor: 'v2', workAssignee: 'worker1' }),
    row('contract', 'Contract', { hasCustomer: 'customer', amount: 640000 }),
  ];
  const a = run('product', 'product1', records);
  const b = run('product', 'product2', records);
  assert.ok(a.has('r1') && a.has('feedback1') && a.has('shared') && a.has('customer') && a.has('worker1'));
  assert.ok(b.has('r2') && b.has('feedback2') && b.has('shared') && b.has('worker2'));
  for (const id of ['p2', 'p2-exclusive-role', 'feedback2', 'unassigned', 'worker2', 'contract']) assert.ok(!a.has(id), id);
  for (const id of ['p1', 'p1-exclusive-role', 'feedback1', 'unassigned', 'worker1', 'contract']) assert.ok(!b.has(id), id);
  for (const view of [a, b]) {
    assert.equal(view.get('shared').data.ownedBy, 'product1');
    assert.equal(view.get('product-lead').data.assignmentAgent, 'product1');
    assert.equal(view.get('product-lead').data.assignmentRole, 'product-lead-role');
    assert.equal(view.get('joint').data.assignmentAgent, 'product2');
    assert.equal(view.get('joint').data.assignmentRole, 'product-role');
    assert.equal(view.get('joint').data.assignmentScope, 'shared');
    assert.equal(view.get('joint').data.description, undefined);
    assert.equal(view.get('product-role').data.nameZh, '共同产品负责人');
    assert.ok(!view.has('joint-draft') && !view.has('joint-expired'));
  }
  assert.ok(a.has('p1-exclusive-role') && b.has('p2-exclusive-role'));
  assert.deepEqual(a.get('product2').data, { nameZh: 'product2' });
  assert.deepEqual(b.get('product1').data, { nameZh: 'product1' });
  assert.equal(a.get('r1').data.unitPrice, undefined);
  assert.equal(a.get('customer').data.contactReference, undefined);
  assert.ok(!a.has('other-brief') && !a.has('client-data'));
  assert.equal(a.get('external-plan').data.nameZh, '已排工作');
  assert.equal(a.get('external-plan').data.workFor, undefined);
  assert.ok(!run('product', 'product2', records.filter(row => row.id !== 'joint')).has('shared'));
  assert.ok(!run('product', 'product1', records, ['product2']).has('joint'));
});

test('测试和算法从同一版本取不同工作范围，保留已有受限知识授权', () => {
  const records = [
    row('version', 'ProductVersion'),
    row('plan', 'TestPlan', { targetsVersion: ['version'], ownedBy: 'tester' }),
    row('request', 'TestRequest', { targetsVersion: ['version'], requestPlan: 'plan' }),
    row('test-execution', 'TestExecution', { targetsVersion: ['version'], executionRequest: 'request', executionPlan: 'plan',
      executesCase: ['outside-case'] }),
    row('algorithm-task', 'Task', { ownedBy: 'algorithm-lead', targetsVersion: ['version'], usesResource: ['device'] }),
    row('evaluation', 'TestExecution', { participatedBy: ['algorithm-lead'], targetsVersion: ['version'] }),
    row('test-result', 'TestResult', { resultOfExecution: 'test-execution', revealsDefect: ['defect'] }),
    row('algorithm-result', 'TestResult', { resultOfExecution: 'evaluation' }),
    row('defect', 'Defect', { blocks: ['version'] }), row('device', 'Equipment', { macAddress: '硬件地址' }),
    row('algorithm-booking', 'ResourceAllocation', { allocatedTo: 'algorithm-task', allocatedResource: 'device' }),
    row('file', 'DocumentVersion', { aboutEntity: ['evaluation'] }),
    row('manual', 'KnowledgeItem', { securityLevel: 'restricted', answerText: '该账号授权的手册' }),
    row('POLICY-KNOWLEDGE-READ', 'PermissionPolicy'),
    row('grant', 'AccessGrant', { assignmentAgent: 'algorithm-lead', assignmentScope: 'manual',
      policyOfGrant: ['POLICY-KNOWLEDGE-READ'], currentStatus: 'enabled' }),
  ];
  const testView = run('quality', 'tester', records, ['manual']);
  const algorithmView = run('algorithm', 'algorithm-lead', records);
  for (const id of ['request', 'test-execution', 'test-result', 'defect', 'version']) assert.ok(testView.has(id), id);
  for (const id of ['algorithm-task', 'evaluation', 'algorithm-result', 'device', 'algorithm-booking', 'manual', 'version']) assert.ok(algorithmView.has(id), id);
  for (const id of ['algorithm-task', 'algorithm-result', 'manual', 'file']) assert.ok(!testView.has(id), id);
  for (const id of ['test-result', 'defect', 'file']) assert.ok(!algorithmView.has(id), id);
  assert.equal(algorithmView.get('device').data.macAddress, undefined);
  assert.equal(algorithmView.get('manual').wenceEvidence, 'record');
});

test('提测、执行及失败缺陷保留实际工作流证据关系，外部测试和原件保持隔离', () => {
  const records = [
    row('version', 'ProductVersion'), row('environment', 'Environment'),
    row('case', 'TestCase', { nameZh: '验收场景', coversRequirement: 'revision' }, { frozen: true }),
    row('revision', 'RequirementRevision', { targetsVersion: ['version'], acceptanceCriteria: '校验保存结果' }, { frozen: true }),
    row('plan', 'TestPlan', { ownedBy: 'tester', targetsVersion: ['version'], plannedEnvironment: ['environment'],
      planCase: ['case'], planRequirement: ['revision'] }, { frozen: true }),
    row('request', 'TestRequest', { ownedBy: 'tester', requestPlan: 'plan', targetsVersion: ['version'],
      plannedEnvironment: ['environment'], aboutEntity: ['revision', 'case'] }, { frozen: true }),
    row('execution', 'TestExecution', { executionRequest: 'request', executionPlan: 'plan', targetsVersion: 'version',
      executesCase: 'case', testedIn: 'environment', actualEnd: '2026-11-27', produces: ['failure'] }, { frozen: true }),
    row('failure', 'TestResult', { resultOfExecution: 'execution', resultForCase: 'case', resultCode: 'Fail',
      revealsDefect: ['defect'], supportedBy: ['execution-doc', 'private-material'] }, { frozen: true }),
    row('defect', 'Defect', { affects: ['case'], blocks: ['version'], supportedBy: 'failure', severityCode: '严重', currentStatus: 'draft' }),
    row('execution-doc', 'DocumentVersion', { aboutEntity: ['case', 'plan', 'request'], description: '保存后结果不一致。' }, { frozen: true }),
    row('private-material', 'DocumentVersion', { nameZh: '未经授权的原件' }),
    row('external-plan', 'TestPlan', { ownedBy: 'algorithm-lead', targetsVersion: ['version'] }),
    row('external-request', 'TestRequest', { requestPlan: 'external-plan', targetsVersion: ['version'] }),
    row('external-execution', 'TestExecution', { executionRequest: 'external-request', executionPlan: 'external-plan', targetsVersion: 'version',
      executesCase: 'case', testedIn: 'environment', actualEnd: '2026-11-27', produces: ['external-result'] }, { frozen: true }),
    row('external-result', 'TestResult', { resultOfExecution: 'external-execution', resultForCase: 'case', resultCode: 'Pass' }, { frozen: true }),
  ];
  const view = run('quality', 'tester', records, ['private-material']);
  assert.deepEqual(testRequestProgress([...view.values()], view.get('request')).counts, { Pass: 0, Fail: 1, Blocked: 0, pending: 0 });
  assert.deepEqual(view.get('plan').data.planRequirement, ['revision']);
  assert.deepEqual(view.get('plan').data.planCase, ['case']);
  assert.equal(view.get('defect').data.severityCode, '严重');
  assert.deepEqual(view.get('failure').data.supportedBy, ['execution-doc']);
  assert.equal(view.get('execution-doc').wenceEvidence, 'record');
  assert.equal(view.get('execution-doc').data.description, '保存后结果不一致。');
  for (const id of ['external-plan', 'external-request', 'external-execution', 'external-result', 'private-material']) assert.ok(!view.has(id), id);
});

test('共用设备只汇总原权限可读的外组占用时间，不带预订明细和无关设备', () => {
  const records = [
    row('algorithm-task', 'Task', { ownedBy: 'algorithm-lead', usesResource: ['device'] }),
    row('device', 'Equipment'), row('unrelated-device', 'Equipment'),
    row('other-task', 'Task', { ownedBy: 'staff2' }),
    row('private-task', 'Task', { ownedBy: 'staff2' }),
    state('reserved', '已分配'),
    row('other-use-a', 'ResourceAllocation', { allocatedTo: 'other-task', allocatedResource: 'device',
      effectiveFrom: '2026-11-27', effectiveTo: '2026-12-01', currentStatus: 'reserved', quantity: 8 }),
    row('other-use-b', 'ResourceAllocation', { allocatedTo: 'other-task', allocatedResource: 'device',
      effectiveFrom: '2026-11-29', effectiveTo: '2026-12-03', currentStatus: 'reserved' }),
    row('unreadable-use', 'ResourceAllocation', { allocatedTo: 'other-task', allocatedResource: 'device',
      effectiveFrom: '2026-12-09', effectiveTo: '2026-12-10', currentStatus: 'reserved' }),
    row('private-use', 'ResourceAllocation', { allocatedTo: 'private-task', allocatedResource: 'device',
      effectiveFrom: '2026-12-12', effectiveTo: '2026-12-14', currentStatus: 'reserved' }),
    row('unconfirmed-use', 'ResourceAllocation', { allocatedTo: 'other-task', allocatedResource: 'device',
      effectiveFrom: '2026-12-15', effectiveTo: '2026-12-17', currentStatus: 'draft' }),
  ];
  const visible = run('algorithm', 'algorithm-lead', records, ['unreadable-use', 'private-task']);
  assert.deepEqual(visible.get('device').wenceOccupiedWindows, [{ from: '2026-11-27', to: '2026-12-02' }]);
  assert.equal(visible.get('device').wenceEvidence, 'limited');
  for (const id of ['other-use-a', 'other-use-b', 'other-task', 'private-task', 'unrelated-device']) assert.ok(!visible.has(id), id);
  const revoked = run('algorithm', 'algorithm-lead', records, ['other-task', 'private-task']);
  assert.equal(revoked.get('device').wenceOccupiedWindows, undefined);
});

test('知识官只查已获准的知识和复盘，知产经理按申报取回执和补正，附件仍依原权限', () => {
  const records = [
    row('knowledge', 'KnowledgeItem', { belongsToOrg: ['research2'] },
      { knowledgeLibrary: { status: 'published', organizationId: 'center', seriesId: 'versions', revision: 2 } }),
    row('private-draft', 'KnowledgeItem', { belongsToOrg: ['office'] },
      { knowledgeLibrary: { status: 'draft', organizationId: 'office', seriesId: 'drafts', revision: 1 } }),
    row('retro', 'Retrospective', { currentStatus: 'completed', capturesKnowledge: ['knowledge'] }),
    row('case', 'ApplicationCase', { ownedBy: 'legal', applicationSubject: 'patent', internalDueOn: '2026-12-10',
      supportedBy: ['public-note', 'secret-note'] }),
    row('patent', 'PatentRecord', { protects: ['product-underlying'] }),
    row('product-underlying', 'Product'), row('other-case', 'ApplicationCase', { ownedBy: 'staff2' }),
    row('filing', 'FilingSubmission', { submissionFor: 'case', receiptNumber: 'REC-0111' }),
    row('reply', 'ExaminationRound', { examinationCase: 'case', replyDueOn: '2026-12-20', noticeVersion: 'public-note' }),
    row('public-note', 'DocumentVersion', { aboutEntity: ['case'] }), row('secret-note', 'DocumentVersion', { aboutEntity: ['case'] }),
    row('other-note', 'DocumentVersion', { aboutEntity: ['other-case', 'product-underlying'] }),
  ];
  const cko = run('knowledge', 'knowledge-lead', records, ['secret-note']);
  const ip = run('ip', 'legal', records, ['secret-note']);
  assert.equal(cko.get('knowledge').knowledgeLibrary.revision, 2);
  assert.ok(cko.has('retro'));
  for (const id of ['private-draft', 'case', 'secret-note']) assert.ok(!cko.has(id), id);
  for (const id of ['case', 'patent', 'filing', 'reply', 'public-note']) assert.ok(ip.has(id), id);
  for (const id of ['other-case', 'secret-note', 'other-note']) assert.ok(!ip.has(id), id);
  assert.equal(ip.get('filing').data.receiptNumber, 'REC-0111');
  assert.equal(ip.get('reply').data.replyDueOn, '2026-12-20');
  assert.deepEqual(ip.get('case').data.supportedBy, ['public-note']);
  assert.equal(ip.get('public-note').wenceEvidence, 'record');
});

test('资金申报和软著保留各自期限口径，通知文档与关联版本可读且不串到其他案件', () => {
  const records = [
    state('waiting-amendment', '待补正'), state('waiting-reply', '待答复'), state('closed-application', '已办结'),
    row('program', 'FundingProgram', { programDeadline: '2026-12-10' }),
    row('software', 'SoftwareCopyright'),
    row('funding-case', 'ApplicationCase', { ownedBy: 'legal', applicationKind: '资金荣誉', applicationSubject: 'program',
      currentStatus: 'waiting-amendment', supportedBy: 'single-receipt-v' }),
    row('software-case', 'ApplicationCase', { ownedBy: 'legal', applicationKind: '软件著作权', applicationSubject: 'software',
      currentStatus: 'waiting-amendment', internalDueOn: '2026-12-02' }),
    row('finished-case', 'ApplicationCase', { ownedBy: 'legal', applicationKind: '资金荣誉', applicationSubject: 'program',
      currentStatus: 'closed-application' }),
    row('other-case', 'ApplicationCase', { ownedBy: 'staff2', applicationKind: '资金荣誉', applicationSubject: 'program' }),
    row('receipt', 'FilingSubmission', { submissionFor: 'funding-case', receiptNumber: 'LOCAL-FUND-01', submittedAt: '2026-11-24T14:00:00+08:00',
      supportedBy: ['single-receipt-v'] }, { frozen: true }),
    row('amendment', 'ExaminationRound', { examinationCase: 'funding-case', currentStatus: 'waiting-reply', roundNumber: 1,
      noticeKind: '补正通知', noticeReceivedOn: '2026-11-25', internalDueOn: '2026-12-02', replyDueOn: '2026-12-04',
      noticeVersion: 'notice-v' }),
    row('notice', 'Document', { aboutEntity: ['funding-case'] }),
    row('notice-v', 'DocumentVersion', { documentVersionOf: 'notice', description: '第 2 页签章需与版本表一致。' }),
    row('other-notice-v', 'DocumentVersion', { documentVersionOf: 'notice', aboutEntity: ['other-case'] }),
    row('single-receipt', 'Document'),
    row('single-receipt-v', 'DocumentVersion', { documentVersionOf: 'single-receipt', aboutEntity: ['funding-case'] }),
  ];
  const ip = run('ip', 'legal', records);
  const { followUp, replyDue, receipt, program, internalDue } = applicationReminders([...ip.values()])
    .find(item => item.application.id === 'funding-case');
  assert.deepEqual({ followUp, replyDue, receipt: receipt.data.receiptNumber, deadline: program.data.programDeadline, internalDue },
    { followUp: true, replyDue: '2026-12-04', receipt: 'LOCAL-FUND-01', deadline: '2026-12-10', internalDue: false });
  assert.equal(applicationReminders([...ip.values()]).some(item => item.application.id === 'finished-case'), false);
  const software = applicationReminders([...ip.values()]).find(item => item.application.id === 'software-case');
  assert.equal(software.followUp, false);
  assert.equal(software.internalDue, true);
  assert.equal(ip.get('notice-v').wenceEvidence, 'record');
  assert.equal(ip.get('notice-v').data.description, '第 2 页签章需与版本表一致。');
  assert.equal(ip.get('single-receipt').wenceEvidence, 'record');
  assert.ok(!ip.has('other-notice-v'));
  assert.ok(!run('ip', 'legal', records, ['single-receipt']).has('single-receipt'));
  assert.ok(!run('ip', 'legal', [...records, row('multi-v', 'DocumentVersion', { documentVersionOf: 'single-receipt' })]).has('single-receipt'));
});
