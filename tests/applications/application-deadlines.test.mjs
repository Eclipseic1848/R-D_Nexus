import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply, visibleThread } from '../../server/assistants/assistant.mjs';
import { shanghaiDate } from '../../shared/time/time.mjs';
import { readApplicationDeadlines } from '../../server/applications/application-discussion.mjs';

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

test('从全局期限追问本案，读取已登记回执、待补材料及通知期限', () => {
  const source = [record('AWARD', 'FundingProgram', { programDeadline: offset(4), programIssuer: ['OFFICE'] }),
    record('OFFICE', 'Organization', { nameZh: '内部项目受理组' }),
    record('PENDING', 'ControlledConcept', { nameZh: '待答复' }),
    record('CASE', 'ApplicationCase', { applicationSubject: 'AWARD', governedBy: ['RULE'] }),
    record('SECRET', 'ApplicationCase', { applicationSubject: 'AWARD' }),
    record('RULE', 'EvaluationRule', { description: '随申请附盖章说明。' }),
    record('RECEIPT', 'FilingSubmission', { submissionFor: 'CASE', submittedAt: offset(-1), receiptNumber: '受理2686' }),
    record('ROUND', 'ExaminationRound', { examinationCase: 'CASE', currentStatus: 'PENDING', replyDueOn: offset(2), noticeVersion: 'NOTICE' }),
    record('NOTICE', 'DocumentVersion', { nameZh: '补正原件', versionLabel: '1.0', description: '补交带日期的材料清单。' })];
  const read = (fields, id) => readApplicationDeadlines(user, source, fields, (_, item) => item.id !== 'SECRET', () => true, id);
  assert.deepEqual(read({}).在办申报.map(item => item.id), ['CASE']);
  const facts = read({ caseId: 'CASE' });
  assert.match(facts.办理提醒, /跟进主办方办理进度/u);
  assert.match(facts.办理提醒, /受理2686/u);
  assert.deepEqual(facts.本案已登记回执.map(item => item.编号), ['受理2686']);
  assert.equal(facts.审查轮次[0].replyDueOn, offset(2));
  assert.equal(facts.审查轮次[0].notice.通知修订号, '1.0');
  assert.equal(facts.审查轮次[0].notice.版本内容与变更说明, '补交带日期的材料清单。');
  assert.equal(facts.计划发布机构[0].title, '内部项目受理组');
  assert.ok(facts.申报办理流程.some(action => action.操作 === '登记资金入选与核定'));
  assert.equal(facts.申报要求[0].description, '随申请附盖章说明。');
  assert.ok(facts.待核对.includes('关联本案拟使用的材料修订'));
  for (const id of ['ROUND', 'NOTICE', 'RECEIPT', 'RULE']) assert.ok(facts.references.some(ref => ref.id === id));
  assert.doesNotMatch(JSON.stringify(facts), /SECRET/u);
  assert.deepEqual(read({ caseId: 'SECRET' }, 'CASE').references, []);
  assert.throws(() => read({ caseId: 'SECRET' }), { status: 404 });
});

test('查询回执入口区分草稿、待提交和本人办理权限，并只读取本案可见的回执', () => {
  const source = [record('DRAFT', 'ControlledConcept', { nameZh: '草稿' }), record('READY', 'ControlledConcept', { nameZh: '待提交' }),
    record('CASE', 'ApplicationCase', { currentStatus: 'DRAFT' }), record('OTHER', 'ApplicationCase', { currentStatus: 'READY' }),
    record('HIDDEN', 'FilingSubmission', { submissionFor: 'CASE', submittedAt: offset(-1), receiptNumber: '隐藏回执' }),
    record('ANOTHER', 'FilingSubmission', { submissionFor: 'OTHER', submittedAt: offset(-1), receiptNumber: '别案回执' })];
  const read = writable => readApplicationDeadlines(user, source, {}, (_, item) => item.id !== 'HIDDEN', () => writable, 'CASE');
  const submit = facts => facts.申报办理流程.find(item => item.操作 === '登记外部提交与接收凭据');
  const draft = read(true);
  assert.equal(draft.操作入口, '申报详情 → 办理操作');
  assert.equal(submit(draft).当前可办理, false);
  assert.ok(submit(draft).适用状态.includes('待提交'));
  assert.deepEqual(draft.本案已登记回执, []);
  assert.doesNotMatch(JSON.stringify(draft), /隐藏回执|别案回执/u);
  source.find(item => item.id === 'CASE').data.currentStatus = 'READY';
  assert.equal(submit(read(true)).当前可办理, true);
  assert.equal(submit(read(false)).当前可办理, false);
  assert.ok(submit(read(true)).需填写.includes('接收凭据编号'));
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

test('申报详情引用可见计划登记的批次截止日，查询其他申报及撤权后不展示', () => {
  const source = [
    ...records,
    record('PROGRAM', 'FundingProgram', { nameZh: '年度专项', programDeadline: offset(45), plannedEnd: offset(90) }),
    record('APPLICATION', 'ApplicationCase', { applicationSubject: 'PROGRAM' }),
  ];
  const reply = ask('APPLICATION', source);
  assert.match(reply.content, new RegExp('年度专项.*' + offset(45), 'u'));
  assert.ok(!reply.content.includes(offset(90)));
  assert.deepEqual(reply.references.map(item => item.id), ['APPLICATION', 'PROGRAM']);
  assert.doesNotMatch(ask('APP-1', source).content, /年度专项/u);
  const canRead = (_, item) => item.id !== 'PROGRAM';
  assert.doesNotMatch(ask('APPLICATION', source, canRead).content, /年度专项/u);
  const after = visibleThread({ messages: [reply] }, source, user, canRead);
  assert.doesNotMatch(JSON.stringify(after), new RegExp('年度专项|' + offset(45), 'u'));
});

test('批次截止提醒在登记回执后改为跟进主办方，补正按轮次提醒，办结后退出', () => {
  const subject = 'PROGRAM';
  const application = (id, status) => record(id, 'ApplicationCase', { applicationSubject: subject, currentStatus: status, internalDueOn: offset(-1) });
  const receipt = (id, caseId) => record(id, 'FilingSubmission', { submissionFor: caseId, receiptNumber: '回执' + id, submittedAt: offset(-3) + 'T02:00:00Z' });
  const source = [
    ...records,
    record('TO-FILE', 'ControlledConcept', { nameZh: '待提交' }),
    record('FILED', 'ControlledConcept', { nameZh: '已提交' }),
    record('RECTIFY', 'ControlledConcept', { nameZh: '待补正' }),
    record('PENDING', 'ControlledConcept', { nameZh: '待答复' }),
    record(subject, 'FundingProgram', { nameZh: '年度奖项', programDeadline: offset(-2) }),
    application('待交项目', 'TO-FILE'), application('已取得回执项目', 'FILED'),
    application('补正项目', 'RECTIFY'), application('已完成项目', 'STATUS-DONE'),
    receipt('完成回执', '已完成项目'), receipt('提交回执', '已取得回执项目'), receipt('补正回执', '补正项目'),
    { ...receipt('预填回执', '待交项目'), frozen: false },
    record('第三轮', 'ExaminationRound', { examinationCase: '补正项目', currentStatus: 'PENDING', roundNumber: 3, replyDueOn: offset(4) }),
  ];
  const all = ask(undefined, source);
  assert.match(all.content, /待交项目.*批次申报截止.*逾期 2 天/u);
  assert.match(all.content, /跟进主办方办理进度/u);
  assert.match(all.content, /补正项目 · 第 3 轮.*剩余 4 天/u);
  assert.doesNotMatch(all.content, /已完成项目|完成回执|预填回执/u);
  const filed = ask('已取得回执项目', source);
  assert.match(filed.content, /跟进主办方办理进度/u);
  assert.doesNotMatch(filed.content, /批次申报截止|内部截止|逾期 [12] 天/u);
  assert.deepEqual(new Set(filed.references.map(item => item.id)), new Set(['已取得回执项目', subject, '提交回执']));
  const later = receipt('第二次提交', '已取得回执项目');
  later.data.submittedAt = offset(-1) + 'T02:00:00Z';
  const updated = ask('已取得回执项目', [later, ...source]);
  assert.match(updated.content, /回执编号 回执第二次提交/u);
  assert.doesNotMatch(updated.content, /回执编号 回执提交回执/u);
  const hidden = ask('已取得回执项目', source, (_, row) => row.id !== '提交回执');
  assert.match(hidden.content, /跟进主办方办理进度/u);
  assert.doesNotMatch(JSON.stringify(hidden), /提交回执|批次申报截止|逾期 [12] 天/u);
  const revoked = visibleThread({ messages: [filed] }, source, user, (_, item) => item.id !== '提交回执');
  assert.doesNotMatch(JSON.stringify(revoked), /跟进主办方办理进度|提交回执/u);
  assert.doesNotMatch(ask('已完成项目', source).content, /跟进主办方办理进度|年度奖项/u);
});

test('批次总览按通知日期选取今天至第 30 天，保留逾期，排除不可见与未定日期', () => {
  const programs = [[-1, '逾期批次'], [0, '当日批次'], [30, '第30天批次'], [31, '第31天批次'], [0, '隐去批次']];
  const source = programs.flatMap(([days, label]) => [
    record(label, 'FundingProgram', { programDeadline: offset(days) }),
    record(label + '申报', 'ApplicationCase', { applicationSubject: label }),
  ]);
  source.push(record('日期未定', 'FundingProgram', { plannedEnd: offset(1) }),
    record('日期未定申报', 'ApplicationCase', { applicationSubject: '日期未定' }));
  const reply = ask(undefined, source, (_, item) => item.id !== '隐去批次');
  assert.match(reply.content, /逾期批次申报.*逾期 1 天[\s\S]*当日批次申报.*今天到期[\s\S]*第30天批次申报.*剩余 30 天/u);
  assert.doesNotMatch(JSON.stringify(reply), /第31天批次|隐去批次|日期未定/u);
});

test('批次被隐藏时已提交的申报仍按可见类型跟进，部分到账停止所有申报提醒', () => {
  const source = [
    record('隐藏批次', 'FundingProgram', { programDeadline: offset(-2) }),
    record('提交状态', 'ControlledConcept', { nameZh: '已提交' }),
    record('部分到账状态', 'ControlledConcept', { nameZh: '部分到账' }),
    ...[['已提交项目', '提交状态'], ['部分到账项目', '部分到账状态']].map(([id, status]) => record(id, 'ApplicationCase', {
      applicationKind: '资金荣誉', applicationSubject: '隐藏批次', currentStatus: status, internalDueOn: offset(-3) })),
    record('隐藏回执', 'FilingSubmission', { submissionFor: '已提交项目', receiptNumber: '私有回执', submittedAt: offset(-3) }),
  ];
  const result = ask(undefined, source, (_, item) => !['隐藏批次', '隐藏回执'].includes(item.id));
  assert.match(result.content, /跟进主办方办理进度：[\s\S]*已提交项目/u);
  assert.deepEqual(result.references.map(item => item.id), ['已提交项目']);
  assert.doesNotMatch(result.content, /批次申报截止|内部截止|逾期 3 天|部分到账项目|隐藏|私有/u);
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
