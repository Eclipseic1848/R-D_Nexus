import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationPreparation, canPrepareApplication } from '../../server/applications/application-preparation.ts';

const row = (type, id, data = {}, flags = {}) => ({ type, id, version: 1, data: { nameZh: id, ...data }, ...flags });
const user = { role: 'member', personId: 'OWNER' };
const canRead = (_user, record) => !record.data.restricted;
const canWrite = (currentUser, record) => currentUser.personId === record.data.ownedBy;

test('成果申报按本案规则版本定位材料和原件，并按实际通知显示期限', () => {
  const records = [
    row('ApplicationCase', 'CASE-A', { applicationSubject: 'RESULT', applicationKind: '软件著作权登记',
      procedureKind: '登记', applicationOffice: 'OFFICE', applicationProject: ['PROJECT'], internalDueOn: '2026-11-30',
      governedBy: ['RULE', 'POLICY'], supportedBy: ['DIRECT'], ownedBy: 'OWNER' }),
    row('ApplicationCase', 'CASE-B', { applicationSubject: 'RESULT' }),
    row('SoftwareCopyright', 'RESULT', { protects: ['RELEASE-2'] }),
    row('ProductVersion', 'RELEASE-2'), row('Organization', 'OFFICE'), row('Project', 'PROJECT'),
    row('EvaluationRule', 'RULE', { versionLabel: 'R2', description: '申请表及对应版本的用户手册。', supportedBy: ['RULE-GUIDE'] }),
    row('PermissionPolicy', 'POLICY'),
    row('DocumentVersion', 'RULE-GUIDE', { aboutEntity: ['RULE'] }),
    row('Document', 'MANUAL', { aboutEntity: ['RELEASE-2'], governedBy: ['RULE'] }),
    row('DocumentVersion', 'MANUAL-V1', { documentVersionOf: 'MANUAL', versionLabel: '1' }),
    row('DocumentVersion', 'MANUAL-V2', { documentVersionOf: 'MANUAL', versionLabel: '2', supportedBy: ['MANUAL-SOURCE'] }, { version: 4 }),
    row('DocumentVersion', 'OTHER-CASE', { documentVersionOf: 'MANUAL', aboutEntity: ['CASE-B', 'RULE'] }),
    row('DocumentVersion', 'RESTRICTED', { documentVersionOf: 'MANUAL', restricted: true }),
    row('DocumentVersion', 'REMOVED', { documentVersionOf: 'MANUAL' }, { archived: true }),
    row('Document', 'PRIVATE-DOC', { restricted: true }),
    row('DocumentVersion', 'PRIVATE-REVISION', { documentVersionOf: 'PRIVATE-DOC', aboutEntity: ['CASE-A', 'RULE'] }),
    row('Document', 'MANUAL-SOURCE'), row('DocumentVersion', 'DIRECT'),
    row('DocumentVersion', 'NOTICE', { aboutEntity: ['CASE-A'] }),
    row('ExaminationRound', 'ROUND', { examinationCase: 'CASE-A', noticeVersion: 'NOTICE', roundNumber: 1,
      noticeKind: '补正通知', noticeReceivedOn: '2026-11-20', replyDueOn: '2026-12-20', internalDueOn: '2026-12-15', currentStatus: 'OPEN' }),
    row('DocumentVersion', 'RECEIPT', { aboutEntity: ['CASE-A'] }),
    row('FilingSubmission', 'SUBMISSION', { submissionFor: 'CASE-A', supportedBy: ['RECEIPT'] }),
    row('DocumentVersion', 'INTERNAL-APPROVAL', { aboutEntity: ['CASE-A', 'RULE'] }),
    row('Decision', 'SHARED-DECISION', { decisionAbout: ['CASE-B', 'CASE-A'], supportedBy: ['INTERNAL-APPROVAL'] }),
    row('Decision', 'OTHER-DECISION', { decisionAbout: ['CASE-B'], supportedBy: ['DIRECT'] }),
    row('ControlledConcept', 'OPEN', { nameZh: '待答复' }),
    row('RoleAssignment', 'PARTY', { assignmentScope: 'CASE-A', assignmentAgent: 'OFFICE',
      assignmentRole: 'APPLICANT', supportedBy: ['MANUAL-SOURCE', 'PRIVATE-DOC'] }),
    row('RoleDefinition', 'APPLICANT'),
  ];
  const result = applicationPreparation({ caseId: 'CASE-A', records, user, canRead, canWrite });
  assert.equal(result.application.internalDueOn, '2026-11-30');
  assert.equal(result.application.status, '草稿');
  assert.equal(result.canSave, true);
  assert.deepEqual(result.requirements.map(item => item.id), ['RULE']);
  assert.equal(result.requirements[0].revision, 'R2');
  assert.equal(result.requirements[0].evidence[0].id, 'RULE-GUIDE');
  assert.deepEqual(result.requirements[0].materialIds, ['MANUAL-V1', 'MANUAL-V2']);
  assert.deepEqual(result.materials.map(item => item.id), ['MANUAL-V1', 'MANUAL-V2', 'DIRECT']);
  assert.equal(result.materials[1].document.id, 'MANUAL');
  assert.equal(result.materials[1].version, 4);
  assert.equal(result.materials[1].evidence[0].id, 'MANUAL-SOURCE');
  assert.equal(result.rounds[0].notice.id, 'NOTICE');
  assert.deepEqual(result.rounds.map(item => [item.replyDueOn, item.internalDueOn, item.status]), [['2026-12-20', '2026-12-15', '待答复']]);
  assert.deepEqual(result.roles[0].evidence.map(item => item.id), ['MANUAL-SOURCE']);
  assert.deepEqual(result.conditions, []);
});

test('缺少规则和材料时可登记内部待办，正式截止只来自计划，结束及只读申报不再产生待办', () => {
  const draft = row('ApplicationCase', 'CASE', { applicationSubject: 'PROGRAM', ownedBy: 'OWNER' });
  const records = [draft, row('FundingProgram', 'PROGRAM', { programDeadline: '2026-12-10' }),
    row('ControlledConcept', 'COMPLETE', { nameZh: '已完成' })];
  const source = { caseId: draft.id, records, user, canRead, canWrite };
  const result = applicationPreparation(source);
  assert.equal(result.canSave, true);
  assert.equal(result.programDeadline, '2026-12-10');
  assert.equal(result.application.internalDueOn, '');
  assert.ok(result.conditions.includes('关联本案适用的申报要求及版本'));
  assert.equal(applicationPreparation({ ...source, user: { ...user, role: 'viewer' } }).canSave, false);
  assert.equal(canPrepareApplication({ ...draft, data: { ...draft.data, currentStatus: 'COMPLETE' } }, records, user, canWrite), false);
  assert.throws(() => applicationPreparation({ ...source, canRead: (_user, record) => record.id !== 'PROGRAM' }), { status: 404 });
});
