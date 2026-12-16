import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openStore } from '../../server/storage/store.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { validateAll } from '../../server/ontology/validate.mjs';
import { isA } from '../../server/ontology/catalog.mjs';
import { reviewDelivery } from '../../server/quality/delivery-check.ts';
import { formalDeliveryAcceptance, workflowCatalog, getActions, runAction, versionReleaseCheck } from '../../server/workflows/workflows.mjs';

const manager = { id: 'manager', name: '周经理', role: 'manager', personId: 'PERSON-ZHOU' };
const member = { id: 'member', name: '陈工', role: 'member', personId: 'PERSON-CHEN' };
const record = (records, id) => records.find(item => item.id === id);
const state = (records, id) => record(records, record(records, id)?.data.currentStatus)?.data.nameZh || '草稿';
function add(records, type, id, data) {
  const item = { id, type, data: { entityId: id, nameZh: id, ...data }, version: 1, archived: false, frozen: false, createdAt: '2026-11-11T00:00:00Z', updatedAt: '2026-11-11T00:00:00Z' };
  records.push(item); return item;
}
function setStatus(records, item, label) {
  let concept = records.find(row => row.type === 'ControlledConcept' && row.data.nameZh === label);
  if (!concept) concept = add(records, 'ControlledConcept', `TEST-STATUS-${records.length}`, { nameZh: label });
  item.data.currentStatus = concept.id;
}
function act(records, id, action, input = {}, user = manager) {
  const result = runAction(records, id, action, input, user);
  validateAll(result.records);
  return result;
}
function ready(records = seedRecords()) {
  records = act(records, 'BASELINE-012', 'baseline.freeze', { reason: '确认本次版本需求与测试计划范围。' }).records;
  records = act(records, 'CASE-017-1', 'test.execute', { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT', resultCode: 'Pass', evidence: '正式重新验证需求证据查询功能。' }).records;
  const result = act(records, 'CASE-017-2', 'test.execute', { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT', resultCode: 'Pass', evidence: '回归验证跨版本证据查询和结果定位均通过。' });
  records = act(result.records, 'DEFECT-017', 'defect.close', { resultId: result.details.resultId, evidence: '复核对应缺陷已被回归结果覆盖。' }).records;
  records = act(records, 'PLAN-017', 'test.report', { evidence: '按冻结计划和截止时点汇编正式测试结果。' }).records;
  return records;
}

test('动作定义具有唯一编号、输入和规则，覆盖全部27条业务规则', () => {
  assert.equal(new Set(workflowCatalog.map(item => item.id)).size, workflowCatalog.length);
  for (let index = 1; index <= 27; index++) assert.ok(workflowCatalog.some(item => item.rules.includes(`R${String(index).padStart(2, '0')}`)));
  assert.ok(workflowCatalog.length >= 60);
});

test('任职和完整应出勤须补齐日期与统计对象才能复核冻结', () => {
  const records = seedRecords();
  const evidence = add(records, 'Document', 'PERSONNEL-EVIDENCE', { nameZh: '任职与出勤依据' });
  const job = add(records, 'Employment', 'PERSONNEL-JOB', {
    assignmentAgent: 'PERSON-CHEN', employmentUnit: 'ORG-RD', supportedBy: [evidence.id],
  });
  const attendance = add(records, 'AttendanceSummary', 'PERSONNEL-ATTENDANCE', {
    recordBasis: ' 应出勤工时 ', isComplete: true, effortValue: 40, effortUnit: 'person-hour', supportedBy: [evidence.id],
  });
  const review = item => act(records, item.id, 'people.review', { reason: '已核对原始依据' });
  assert.throws(() => review(job), /任职生效日期/);
  job.data.effectiveFrom = '2026-11-23';
  job.data.effectiveTo = job.data.effectiveFrom;
  assert.throws(() => review(job), /结束日期必须晚于开始日期/);
  delete job.data.effectiveTo;
  assert.equal(record(review(job).records, job.id).frozen, true);

  assert.throws(() => review(attendance), /出勤对象/);
  attendance.data.aboutEntity = ['PERSON-CHEN'];
  assert.throws(() => review(attendance), /起止日期/);
  const period = add(records, 'TimePeriod', 'PERSONNEL-WEEK', { periodStart: '2026-11-23', periodEnd: '2026-11-28' });
  attendance.data.inPeriod = period.id;
  attendance.data.effortUnit = 'person-day';
  assert.throws(() => review(attendance), /人时/);
  attendance.data.effortUnit = 'person-hour';
  assert.equal(record(review(attendance).records, attendance.id).frozen, true);
});

test('缺证与未关闭缺陷禁止发布，失败不改变原始对象', () => {
  const records = seedRecords(); const snapshot = JSON.stringify(records);
  assert.throws(() => runAction(records, 'VER-012', 'version.review', { reason: '申请评审' }, manager), /证据|缺陷/);
  assert.equal(JSON.stringify(records), snapshot);
  const actions = getActions(record(records, 'VER-012'), records, manager);
  const review = actions.find(item => item.id === 'version.review');
  assert.equal(review.applicable, true);
  assert.equal(review.enabled, false);
  assert.match(review.reason, /证据|缺陷/);
  assert.equal(actions.find(item => item.id === 'version.release').applicable, false);
});

test('项目结项从同一条件给出未完成任务和未验收成果，齐备后可办理', () => {
  const records = seedRecords();
  const project = record(records, 'PRJ-A');
  const action = () => getActions(project, records, manager).find(item => item.id === 'project.close');
  const tasks = records.filter(item => isA(item.type, 'Task') && item.data.taskInProject === project.id);
  const deliverables = records.filter(item => isA(item.type, 'Deliverable') && (item.data.deliverableOf || []).includes(project.id));
  assert.ok(action().blockers.some(item => item.recordIds.length && item.label.includes('未完成任务')));
  assert.throws(() => runAction(records, project.id, 'project.close', { reason: '核对结项' }, manager), /未完成任务/);
  for (const item of tasks) setStatus(records, item, '已完成');
  assert.ok(action().blockers.some(item => item.recordIds.length && item.label.includes('尚未全部验收')));
  for (const item of deliverables) setStatus(records, item, '已验收');
  assert.equal(action().enabled, true);
  assert.deepEqual(action().blockers, []);
  assert.equal(state(act(records, project.id, 'project.close', { reason: '任务和成果均已核对' }).records, project.id), '已结项');
});

test('测试、缺陷复核、评审、批准、实际发布是独立状态和证据', () => {
  let records = ready();
  assert.equal(state(records, 'VER-012'), '验证中');
  records = act(records, 'VER-012', 'version.review', { reason: '当前基线与测试范围完整。' }).records;
  assert.equal(state(records, 'VER-012'), '待批准');
  records = act(records, 'VER-012', 'version.approve', { reason: '按当前版本与证据批准。' }).records;
  assert.equal(state(records, 'VER-012'), '已批准发布');
  const approved = records;
  const failed = act(records, 'VER-012', 'version.release', { outcome: '失败', evidence: '人工登记：发布窗口执行失败，回执编号REL-ERR-001。' }).records;
  assert.equal(state(failed, 'VER-012'), '发布失败');
  records = act(approved, 'VER-012', 'version.release', { outcome: '成功', evidence: '人工登记：已核对执行结果和回执REL-001。' }).records;
  assert.equal(state(records, 'VER-012'), '已发布');
  assert.ok(records.some(item => item.type === 'Release' && item.data.targetsVersion.includes('VER-012')));
  assert.ok(records.some(item => item.type === 'StateRecord' && item.data.stateOf === 'VER-012'));
});

test('待核实沿同一发布补登回执，失败后按新证据重新评审', () => {
  const versionId = 'VER-012';
  let records = act(ready(), versionId, 'version.review', { reason: '核对本次发布材料' }).records;
  records = act(records, versionId, 'version.approve', { reason: '批准本次发布' }).records;
  const pending = act(records, versionId, 'version.release', { outcome: '待核实', evidence: '部署已经执行，等待回执' });
  const releaseId = pending.details.releaseId;
  const originalRelease = record(pending.records, releaseId);
  const originalApproval = record(pending.records, originalRelease.data.aboutEntity[0]);
  const originalReceipt = record(pending.records, originalRelease.data.supportedBy[0]);
  const originalHistory = pending.records.find(item => item.type === 'StateRecord' && item.data.stateOf === releaseId);
  assert.equal(state(pending.records, versionId), '结果待核实');
  assert.equal(getActions(record(pending.records, versionId), pending.records, manager).find(item => item.id === 'version.release.confirm').enabled, true);
  assert.throws(() => runAction(pending.records, versionId, 'version.release.confirm', { outcome: '待核实', evidence: '结果待定' }, manager), /允许的选项/);
  // 既有待核实执行未显式保存批准关系，补登时仍须找到原回执和批准依据。
  delete originalRelease.data.aboutEntity;
  originalRelease.frozen = false;
  const final = act(pending.records, versionId, 'version.release.confirm', { outcome: '失败', evidence: '收到失败回执' });
  assert.equal(final.details.releaseId, releaseId);
  assert.equal(state(final.records, releaseId), '失败');
  assert.equal(state(final.records, versionId), '发布失败');
  assert.deepEqual(record(final.records, originalReceipt.id), originalReceipt);
  assert.deepEqual(record(final.records, originalApproval.id), originalApproval);
  assert.equal(record(final.records, releaseId).data.supportedBy.length, 2);
  assert.deepEqual(record(final.records, releaseId).data.aboutEntity, [originalApproval.id]);
  assert.ok(record(final.records, originalHistory.id).data.effectiveTo);
  const newReport = act(final.records, 'PLAN-017', 'test.report', { evidence: '按本次修正情况形成新报告' });
  let next = act(newReport.records, versionId, 'version.review', { reason: '按新报告重新评审' }).records;
  next = act(next, versionId, 'version.approve', { reason: '按新报告重新批准' }).records;
  const retried = act(next, versionId, 'version.release', { outcome: '成功', evidence: '第二次发布完成' });
  const newRelease = record(retried.records, retried.details.releaseId);
  assert.notEqual(newRelease.id, releaseId);
  assert.equal(state(retried.records, releaseId), '失败');
  assert.equal(state(retried.records, versionId), '已发布');
  assert.ok(record(retried.records, newRelease.data.aboutEntity[0]).data.supportedBy.includes(newReport.details.reportId));
});

test('旧版单计划审批只读出摘要，仍能沿用原评审批准且不回写冻结原件', t => {
  const records = act(ready(), 'VER-012', 'version.review', { reason: '核对单计划发布依据' }).records;
  const review = records.find(item => item.type === 'Decision' && item.data.recordBasis === '发布评审');
  const data = id => record(records, id).data;
  const baseline = data('BASELINE-012'), plan = data('PLAN-017');
  const report = records.find(item => item.id === review.data.supportedBy[1]).data;
  const snapshot = JSON.stringify({ baseline, plan, report,
    revisions: baseline.baselineContains.filter(id => record(records, id).type === 'RequirementRevision').map(data),
    cases: plan.planCase.map(data), evidence: [...report.reportEvidence].sort().map(data) });
  const digest = review.data.description;
  review.data.description = snapshot;
  const store = openStore(':memory:', () => records, randomUUID());
  t.after(() => store.close());
  const loaded = store.records();
  assert.match(digest, /^sha256:[0-9a-f]{64}$/u);
  assert.equal(record(loaded, review.id).data.description, digest);
  const approved = act(loaded, 'VER-012', 'version.approve', { reason: '按原材料批准' });
  assert.equal(state(approved.records, 'VER-012'), '已批准发布');
  assert.equal(JSON.parse(store.db.prepare('SELECT json FROM records WHERE id=?').get(review.id).json).data.description, snapshot);
});

test('同一冻结基线的两份计划分别核对执行、报告和批准依据', () => {
  const base = seedRecords();
  const other = add(base, 'TestPlan', 'PLAN-SECOND', {
    ...structuredClone(record(base, 'PLAN-017').data), entityId: 'PLAN-SECOND',
    nameZh: '另一部门的技术验证', planCase: ['CASE-017-1'],
  });
  // 两个计划共用一条用例，已完成的计划排在最后，不能代替另一计划的验证。
  base.unshift(base.pop());
  record(base, 'BASELINE-012').data.baselineContains.push(other.id, 'PLAN-017');
  let records = ready(base);
  const check = (canRead = () => true) => versionReleaseCheck(record(records, 'VER-012'), records, manager, canRead, () => true);
  const review = () => act(records, 'VER-012', 'version.review', { reason: '核对两份计划' });
  assert.equal(check().versionRelease.ready, false);
  assert.throws(review, /缺少有效测试证据/);
  const restricted = check((_, row) => row.id !== other.id);
  assert.equal(restricted.versionRelease.tests.length, 2);
  assert.ok(!JSON.stringify(restricted).includes(other.id));
  assert.ok(!JSON.stringify(restricted).includes(other.data.nameZh));
  const execute = () => act(records, 'CASE-017-1', 'test.execute', {
    planId: other.id, versionId: 'VER-012', environmentId: 'ENV-UAT', resultCode: 'Pass', evidence: '按当前计划复测通过',
  }).records;
  records = execute();
  assert.throws(review, /冻结测试报告/);
  const newReport = () => act(records, other.id, 'test.report', { evidence: '汇总该计划的有效执行' }).records;
  records = newReport();
  const { versionRelease } = check();
  assert.equal(versionRelease.ready, true);
  assert.deepEqual(versionRelease.plans.map(item => item.plan.id).sort(), ['PLAN-017', other.id]);
  assert.equal(new Set(versionRelease.tests.map(item => item.result.id)).size, 3);
  const reports = versionRelease.plans.map(item => item.report.id);
  assert.equal(new Set(reports).size, 2);
  assert.ok(!JSON.stringify(check((_, row) => row.id !== other.id)).includes(
    versionRelease.plans.find(item => item.plan.id === other.id).report.id));
  records = review().records;
  const decision = record(records, check().versionRelease.review.decision.id);
  assert.ok(reports.every(id => decision.data.supportedBy.includes(id)));
  assert.match(decision.data.description, /^sha256:[0-9a-f]{64}$/u);
  const approve = () => act(records, 'VER-012', 'version.approve', { reason: '复核发布范围' });
  const reviewed = records;
  records = execute();
  assert.throws(approve, /冻结测试报告/);
  records = newReport();
  assert.throws(approve, /已变化/);
  records = reviewed;
  records = approve().records;
  assert.equal(state(act(records, 'VER-012', 'version.release', { outcome: '成功', evidence: '已完成部署' }).records, 'VER-012'), '已发布');
});

test('测试报告按绝对时点核对上海零点前后的测试证据', () => {
  const records = ready();
  const report = records.findLast(item => item.data.reportPlan === 'PLAN-017');
  report.data.reportCutoff = '2026-11-18T16:01:00.000Z';
  for (const id of report.data.reportEvidence) record(records, id).data.recordedAt = '2026-11-19T00:00:00+08:00';
  const review = () => getActions(record(records, 'VER-012'), records, manager).find(action => action.id === 'version.review');
  assert.equal(review().enabled, true);
  record(records, report.data.reportEvidence[0]).data.recordedAt = '2026-11-19T00:02:00+08:00';
  assert.equal(review().enabled, false);
});

test('管理员不具备业务批准权限，普通成员不能越权办理他人任务', () => {
  const records = ready();
  assert.throws(() => runAction(records, 'VER-012', 'version.review', { reason: '越权申请' }, { ...manager, role: 'admin' }), /权限/);
  const task = add(records, 'Task', 'TASK-OTHER', { taskInProject: 'PRJ-A', ownedBy: 'PERSON-ZHOU' }); setStatus(records, task, '待处理');
  assert.throws(() => runAction(records, task.id, 'task.start', {}, member), /负责人/);
});

test('变更创建独立修订、用例与计划，旧测试不能使新要求通过', () => {
  let records = ready(); const old = structuredClone(record(records, 'REV-017-2'));
  const request = act(records, 'REQ-017', 'requirement.change', { acceptanceCriteria: '全部证据定位耗时低于1秒且保留版本上下文。', reason: '客户对检索性能提出更严格要求。' });
  records = act(request.records, request.details.createdId, 'change.approve', { reason: '确认变更影响及重新验证范围。' }).records;
  assert.deepEqual(record(records, 'REV-017-2'), old);
  assert.ok(records.filter(item => item.type === 'RequirementRevision').length > 1);
  assert.throws(() => runAction(records, 'VER-012', 'version.review', { reason: '尝试沿用旧结果。' }, manager), /缺少有效测试证据/);
  assert.ok(records.some(item => item.type === 'TestResult' && item.id === 'RESULT-017-1'));
});

test('测试版本、计划或环境不匹配时原子拒绝', () => {
  const records = seedRecords(); const snapshot = structuredClone(records);
  add(records, 'Environment', 'OTHER-ENV', { environmentKind: '测试', networkZone: '内网' });
  assert.throws(() => runAction(records, 'CASE-017-2', 'test.execute', { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'OTHER-ENV', resultCode: 'Pass', evidence: '不匹配环境' }, manager), /环境不在计划范围/);
  assert.deepEqual(records.slice(0, snapshot.length), snapshot);
});

test('日报只能汇总实际工时，不自动完成任务或工单', () => {
  const records = seedRecords();
  const task = add(records, 'Task', 'DAILY-TASK', { taskInProject: 'PRJ-A', ownedBy: member.personId }); setStatus(records, task, '进行中');
  const log = add(records, 'WorkLog', 'DAILY-LOG', { workAssignee: member.personId, workFor: task.id, effortValue: 3, effortUnit: 'person-hour', reportedDate: '2026-11-11', description: '完成实现并提交代码，尚待独立测试。' });
  const next = act(records, log.id, 'worklog.submit', {}, member).records;
  assert.equal(state(next, task.id), '进行中'); assert.equal(state(next, log.id), '已提交');
  assert.equal(record(next, log.id).data.description, log.data.description);
  assert.throws(() => runAction(next, log.id, 'worklog.confirm', { reason: '自行确认' }, member), /权限/);
});

test('人员可承接部分日期重叠的工作安排，已批准请假仍阻止安排', () => {
  const records = seedRecords();
  const fields = { workAssignee: member.personId, workFor: 'TASK-031', effortUnit: 'person-hour' };
  const ongoing = add(records, 'WorkAllocation', 'ALLOC-ONGOING', { ...fields, effortValue: 20, effectiveFrom: '2026-11-12', effectiveTo: '2026-11-16' });
  setStatus(records, ongoing, '已生效');
  const upcoming = add(records, 'WorkAllocation', 'ALLOC-UPCOMING', { ...fields, effortValue: 3, effectiveFrom: '2026-11-15', effectiveTo: '2026-11-16' });
  const input = { reason: '负责人已核对本次安排。' };
  const result = act(records, upcoming.id, 'work.assign', input);
  assert.equal(state(result.records, upcoming.id), '已生效');
  const leave = add(records, 'LeaveRequest', 'ALLOC-LEAVE', { ownedBy: member.personId, effectiveFrom: '2026-11-15', effectiveTo: '2026-11-17' });
  setStatus(records, leave, '已批准');
  assert.throws(() => runAction(records, upcoming.id, 'work.assign', input, manager), /已批准请假/);
});

test('交付重复范围与超量验收均被阻止', () => {
  let records = seedRecords();
  const deliverable = add(records, 'Deliverable', 'DEL-TEST', { deliverableOf: ['PRJ-A'], quantity: 100, unitCode: 'each' });
  const batch = add(records, 'DeliveryBatch', 'BATCH-TEST', { batchOf: deliverable.id, scopeKey: '批次A', quantity: 100, unitCode: 'each' }); setStatus(records, batch, '待验收');
  records = act(records, batch.id, 'delivery.accept', { quantity: '80', scopeKey: 'A-001至A-080', reason: '该80项逐项通过。' }).records;
  assert.equal(state(records, batch.id), '部分通过');
  assert.throws(() => runAction(records, batch.id, 'delivery.accept', { quantity: 80, scopeKey: 'A-001至A-080', reason: '重复确认。' }, manager), /重复确认/);
  assert.throws(() => runAction(records, batch.id, 'delivery.accept', { quantity: 30, scopeKey: 'A-081至A-110', reason: '超额确认。' }, manager), /不能超过/);
  records = act(records, batch.id, 'delivery.accept', { quantity: 20, scopeKey: 'A-081至A-100', reason: '剩余20项通过。' }).records;
  assert.equal(state(records, batch.id), '已验收'); assert.equal(state(records, deliverable.id), '已验收');
});

test('资源重叠预约按相同单位检查容量', () => {
  const records = seedRecords();
  const resource = add(records, 'ComputeNode', 'GPU-TEST', {});
  const first = add(records, 'ResourceAllocation', 'ALLOC-FIRST', { allocatedResource: resource.id, allocatedTo: 'TASK-031', quantity: 1, unitCode: 'each', effectiveFrom: '2026-11-12', effectiveTo: '2026-11-14' }); setStatus(records, first, '已分配');
  const next = add(records, 'ResourceAllocation', 'ALLOC-NEXT', { allocatedResource: resource.id, allocatedTo: 'TASK-031', quantity: 1, unitCode: 'each', effectiveFrom: '2026-11-13', effectiveTo: '2026-11-15' });
  assert.throws(() => runAction(records, next.id, 'resource.reserve', { capacity: 1, reason: '申请独占资源' }, manager), /超出确认容量/);
  const result = act(records, next.id, 'resource.reserve', { capacity: 2, reason: '确认资源允许2份共享容量。' });
  assert.equal(state(result.records, next.id), '已分配');
});

test('价值计算保留输入，10000框价格差减40元得到160元且确认独立', () => {
  const records = seedRecords();
  const period = records.find(item => item.type === 'TimePeriod');
  const rule = records.find(item => item.type === 'EvaluationRule');
  const baseline = add(records, 'PriceRecord', 'PRICE-BASE', { priceFor: 'PRJ-A', currency: 'CNY', scopeKey: '测试可比范围', unitPrice: 0.10, unitCode: 'box', taxBasis: '不含税' });
  const actual = add(records, 'PriceRecord', 'PRICE-ACT', { priceFor: 'PRJ-A', currency: 'CNY', scopeKey: '测试可比范围', unitPrice: 0.08, unitCode: 'box', taxBasis: '不含税' });
  const calculation = add(records, 'ValueCalculation', 'VALUE-TEST', { calculationFor: 'PRJ-A', calculationRule: rule.id, calculationInput: [baseline.id, actual.id], currency: 'CNY', scopeKey: '测试可比范围', inputBindings: '待计算', calculationStatus: '待计算', baselinePrice: baseline.id, actualPrice: actual.id, costCategory: '测试标注', inPeriod: period.id });
  const result = act(records, calculation.id, 'value.calculate', { method: '价格差法', quantity: 10000, actualQuantity: 10000, quantityUnit: 'box', incrementalCost: 40, evidence: '同质量范围同工作量，新增投入40元未计入实际成本。' });
  assert.equal(record(result.records, calculation.id).data.calculatedSaving, 160);
  assert.equal(result.records.filter(item => item.type === 'ValueClaim').length, records.filter(item => item.type === 'ValueClaim').length);
  assert.equal(state(result.records, calculation.id), '已测算');
});

test('跨申报审查答复被拒绝，证书含当日到期转为次日排他边界', () => {
  let records = seedRecords();
  const application = records.find(item => item.type === 'ApplicationCase');
  const submission = records.find(item => item.type === 'FilingSubmission');
  const round = records.find(item => item.type === 'ExaminationRound');
  const other = add(records, 'ApplicationCase', 'OTHER-APPLICATION', { applicationSubject: application.data.applicationSubject, applicationKind: '软件著作权', procedureKind: '登记' });
  submission.data.submissionFor = other.id; setStatus(records, round, '待答复');
  assert.throws(() => runAction(records, round.id, 'examination.reply', { submissionId: submission.id, evidence: '跨申报答复' }, manager), /同一申报/);
  records = seedRecords();
  const certificate = records.find(item => item.type === 'CertificateRecord');
  certificate.data.issuedOn = '2026-01-01'; certificate.data.validThrough = '2026-10-31'; certificate.data.certificateScope = '指定产品与范围'; setStatus(records, certificate, '待核对');
  records = act(records, certificate.id, 'certificate.confirm', { evidence: '核对原文有效截止日含2026年10月31日。' }).records;
  assert.equal(record(records, certificate.id).data.effectiveTo, '2026-11-01');
});

test('费用分笔付款不会重复计量，应缴与付款独立', () => {
  let records = seedRecords(); const fee = records.find(item => item.type === 'FeeObligation');
  fee.data.amount = 83.8; setStatus(records, fee, '待缴费');
  checkSplitSettlement(records, fee, 'fee.pay', '部分缴付', '已缴清', '实际付款');
});

test('任务提交成果后必须由经理独立验收，退回后可以返工重提', () => {
  let records = seedRecords();
  const task = add(records, 'Task', 'ACCEPT-TASK', { taskInProject: 'PRJ-A', ownedBy: member.personId }); setStatus(records, task, '进行中');
  records = act(records, task.id, 'task.complete', { evidence: '提交第一版实现与文档。' }, member).records;
  assert.equal(state(records, task.id), '待验收');
  assert.throws(() => runAction(records, task.id, 'task.accept', { reason: '自行通过' }, member), /权限/);
  records = act(records, task.id, 'task.return', { reason: '补充异常输入处理说明。' }).records;
  assert.equal(state(records, task.id), '待返工');
  records = act(records, task.id, 'task.complete', { evidence: '提交补充异常处理后的成果。' }, member).records;
  records = act(records, task.id, 'task.accept', { reason: '核对任务成果已符合完成条件。' }).records;
  assert.equal(state(records, task.id), '已完成');
});

test('冻结用例不被测试动作修改，伪造结果不能覆盖正式测试结论', () => {
  let records = ready();
  const before = structuredClone(record(records, 'CASE-017-2'));
  const fail = act(records, 'CASE-017-2', 'test.execute', { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT', resultCode: 'Fail', evidence: '最新正式执行发现问题。' });
  records = fail.records;
  assert.deepEqual(record(records, 'CASE-017-2'), before);
  const fake = add(records, 'TestResult', 'FAKE-PASS', { resultOfExecution: fail.details.executionId, resultForCase: 'CASE-017-2', resultCode: 'Pass' }); fake.frozen = true;
  assert.throws(() => runAction(records, 'VER-012', 'version.review', { reason: '试图使用伪造结果' }, manager), /未通过/);
  assert.equal(record(records, fail.details.executionId).frozen, true);
  assert.deepEqual(record(records, fail.details.executionId).data.produces, [fail.details.resultId]);
});

test('同版本其他用例通过不能关闭不相关缺陷', () => {
  let records = seedRecords();
  records = act(records, 'BASELINE-012', 'baseline.freeze', { reason: '冻结测试范围。' }).records;
  const result = act(records, 'CASE-017-1', 'test.execute', { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT', resultCode: 'Pass', evidence: '只验证第一条用例。' });
  assert.throws(() => runAction(result.records, 'DEFECT-017', 'defect.close', { resultId: result.details.resultId, evidence: '错误选择其他用例。' }, manager), /明确影响的用例/);
});

test('评审后同编号内容变化使原审批依据失效', () => {
  let records = ready();
  records = act(records, 'VER-012', 'version.review', { reason: '审核当时的完整证据。' }).records;
  record(records, 'PLAN-017').data.testScope += '新增范围';
  assert.throws(() => runAction(records, 'VER-012', 'version.approve', { reason: '继续批准' }, manager), /已变化/);
  const { versionRelease, references } = versionReleaseCheck(record(records, 'VER-012'), records, manager, (user, item) => !!item, () => true);
  assert.equal(versionRelease.ready, true);
  assert.equal(versionRelease.review.applicable, false);
  const missingReview = versionRelease.issues.find(item => item.code === 'version.approve');
  assert.ok(missingReview.sourceIds.includes(versionRelease.review.decision.id));
  assert.ok(references.some(item => item.id === versionRelease.review.activity.id));
});

test('正式成本分摊冻结并以分币对平，不能超额或降低已确认金额', () => {
  let records = seedRecords(); const period = records.find(item => item.type === 'TimePeriod');
  const cost = add(records, 'CostRecord', 'COST-CENTS', { amountFor: 'PRJ-A', amount: 0.3, currency: 'CNY', amountKind: '实际成本', inPeriod: period.id, taxBasis: '不含税', accountingBasis: '权责' }); setStatus(records, cost, '已确认'); cost.frozen = true;
  const first = act(records, cost.id, 'cost.allocate', { targetId: 'PRJ-A', amount: 0.1, reason: '第一次分摊。' });
  assert.equal(record(first.records, first.details.allocationId).frozen, true);
  records = act(first.records, cost.id, 'cost.allocate', { targetId: 'PRJ-A', amount: 0.2, reason: '第二次分摊。' }).records;
  assert.throws(() => runAction(records, cost.id, 'cost.allocate', { targetId: 'PRJ-A', amount: 0.01, reason: '再次分摊。' }, manager), /不得超过/);
});

test('新需求可建立初始修订、送审、批准并安排版本', () => {
  let records = seedRecords();
  const requirement = add(records, 'CustomerRequirement', 'NEW-REQ', { ownedBy: member.personId, requestedBy: ['PERSON-VIEWER'] });
  const draft = act(records, requirement.id, 'requirement.revise', { acceptanceCriteria: '批量导出100条记录且字段保持一致。', versionId: 'VER-012', evidence: '客户访谈原文确定范围与可验收条件。' }, member);
  const actions = getActions(record(draft.records, requirement.id), draft.records, member);
  assert.equal(actions.find(action => action.id === 'requirement.revise').applicable, false);
  const nextAction = actions.find(action => action.applicable && action.enabled);
  assert.equal(nextAction.id, 'requirement.submit');
  records = act(draft.records, requirement.id, 'requirement.submit', { evidence: '确认验收条件与来源，提交评审。' }, member).records;
  assert.equal(state(records, draft.details.revisionId), '待评审');
  records = act(records, draft.details.revisionId, 'requirement.approve', { reason: '产品与研发确认范围可实现。' }).records;
  records = act(records, requirement.id, 'requirement.plan', { versionId: 'VER-012', reason: '纳入本次版本计划。' }).records;
  assert.equal(state(records, requirement.id), '已纳入版本'); assert.equal(record(records, draft.details.revisionId).frozen, true);
});

test('材料审核、外部回执、审查与答复保留独立批次及冻结文本', () => {
  let records = seedRecords();
  const application = records.find(item => item.type === 'ApplicationCase');
  application.data.applicationOffice = 'ORG-HUASU'; setStatus(records, application, '草稿');
  const role = records.find(item => item.type === 'RoleAssignment');
  role.data.assignmentScope = application.id; role.data.supportedBy = ['DOC-012-2'];
  records = act(records, application.id, 'application.prepare', { materialIds: 'DOC-012-2', evidence: '按本次机构规则核对材料和申报主体。' }).records;
  records = act(records, application.id, 'application.approve', { reason: '核对材料范围与权属依据。' }).records;
  const submitted = act(records, application.id, 'application.submit', { receiptNumber: 'TEST-RECEIPT-1', materialIds: 'DOC-012-2', evidence: '人工登记接收凭据。' });
  const examined = act(submitted.records, application.id, 'application.examine', { noticeId: 'DOC-012-2', receivedOn: '2026-11-11', replyDueOn: '2026-12-10', internalDueOn: '2026-12-01', noticeKind: '补正通知' });
  const reply = act(examined.records, application.id, 'application.submit', { receiptNumber: 'TEST-RECEIPT-2', materialIds: 'DOC-012-2', evidence: '人工登记补正批次接收凭据。' });
  records = act(reply.records, examined.details.examinationId, 'examination.reply', { submissionId: reply.details.submissionId, evidence: '确认本次答复对应本轮补正通知。' }).records;
  assert.equal(state(records, application.id), '审查中');
  assert.equal(record(records, submitted.details.submissionId).frozen, true);
  assert.equal(record(records, reply.details.submissionId).frozen, true);
  assert.notEqual(submitted.details.submissionId, reply.details.submissionId);
});

test('资金核定不会产生到账，到账按独立流水计量', () => {
  let records = seedRecords(); const program = records.find(item => item.type === 'FundingProgram');
  const application = add(records, 'ApplicationCase', 'FUND-CASE', { applicationSubject: program.id, applicationKind: '资金荣誉', procedureKind: '申报' }); setStatus(records, application, '已提交');
  records = act(records, application.id, 'funding.approve', { programId: program.id, amount: 83.8, currency: 'CNY', reason: '核对入选通知和核定金额。' }).records;
  assert.equal(records.filter(item => item.data.amountFor === application.id && item.data.amountKind === '实际到账').length, 0);
  checkSplitSettlement(records, application, 'funding.receive', '部分到账', '已到账', '实际到账');
});

function checkSplitSettlement(records, target, actionId, partial, settled, kind) {
  const input = (amount, paymentReference) => ({ amount, paymentReference, paymentOn: '2026-11-11', evidence: '核对该笔银行凭证。' });
  assert.throws(() => runAction(records, target.id, actionId, input(0.001, 'BANK-BELOW-CENT'), manager), /两位小数/);
  records = act(records, target.id, actionId, input(19.1, 'BANK-TEST-1')).records;
  assert.equal(state(records, target.id), partial);
  assert.throws(() => runAction(records, target.id, actionId, input(64.7, 'BANK-TEST-1'), manager), /已登记/);
  assert.throws(() => runAction(records, target.id, actionId, input(64.71, 'BANK-TEST-2'), manager), /超过/);
  const almost = act(records, target.id, actionId, input(64.69, 'BANK-TEST-2')).records;
  assert.equal(state(almost, target.id), partial);
  assert.equal(state(act(almost, target.id, actionId, input(0.01, 'BANK-TEST-3')).records, target.id), settled);
  const exact = act(records, target.id, actionId, input(64.7, 'BANK-TEST-2')).records;
  assert.equal(state(exact, target.id), settled);
  const receipts = exact.filter(item => item.type === 'FinancialRecord' && item.data.amountKind === kind && /^BANK-TEST-[12]$/.test(item.data.paymentReference));
  assert.deepEqual(receipts.map(item => item.data.amount), [19.1, 64.7]);
  assert.equal(8380 - receipts.reduce((sum, item) => sum + Math.round(item.data.amount * 100), 0), 0);
  assert.ok(receipts.every(item => item.frozen && item.data.supportedBy.some(id => record(exact, id)?.type === 'DocumentVersion')));
}

test('采购审批、分批验收入库和订单完成可连续办理', () => {
  let records = seedRecords();
  const order = records.find(item => item.type === 'ProcurementOrder'); const line = records.find(item => item.type === 'ProcurementLine');
  const lot = records.find(item => item.type === 'MaterialLot'); const place = records.find(item => item.type === 'Place');
  records = act(records, order.id, 'procurement.submit', { evidence: '核对8块主控板规格与预算。' }).records;
  records = act(records, order.id, 'procurement.approve', { reason: '同意按明细采购。' }).records;
  records = act(records, line.id, 'procurement.receive', { quantity: 3, lotId: lot.id, locationId: place.id, evidence: '首批3块主控板经检验入库。' }).records;
  assert.equal(state(records, order.id), '部分到货');
  records = act(records, line.id, 'procurement.receive', { quantity: 5, lotId: lot.id, locationId: place.id, evidence: '余下5块主控板经检验入库。' }).records;
  assert.equal(state(records, order.id), '已完成');
});

test('合同签约、交付提交、验收和范围对账保持独立结论', () => {
  let records = seedRecords(); const contract = records.find(item => item.type === 'Contract'); const obligation = records.find(item => item.type === 'ContractObligation');
  const deliverable = records.find(item => item.type === 'Deliverable'); const batch = records.find(item => item.type === 'DeliveryBatch');
  batch.data.batchOf = deliverable.id;
  records = act(records, contract.id, 'contract.activate', { evidence: '合同双方签约依据已核对。' }).records;
  records = act(records, batch.id, 'delivery.submit', { evidence: '提交8项功能及冻结验证材料。' }).records;
  records = act(records, batch.id, 'delivery.accept', { quantity: 8, scopeKey: 'PRJ-A-TEST-全部8项', reason: '8项功能逐项核对通过。' }).records;
  records = act(records, obligation.id, 'contract.reconcile', { deliverableId: deliverable.id, reason: '实际交付范围与合同8项功能一致。' }).records;
  assert.equal(state(records, contract.id), '已生效'); assert.equal(state(records, obligation.id), '已对齐');
});

test('合同对账按范围去重并精确累计小数批次，保留真实差异', () => {
  const records = seedRecords();
  const obligation = records.find(item => item.type === 'ContractObligation');
  const batch = records.find(item => item.type === 'DeliveryBatch');
  const input = { deliverableId: batch.data.batchOf, reason: '按吨复核交付量' };
  const reconcile = () => act(records, obligation.id, 'contract.reconcile', input);
  Object.assign(obligation.data, { quantity: 0.3, unitCode: '吨' });
  Object.assign(batch.data, { quantity: 0.1, unitCode: '吨' });
  const more = (id, quantity, scopeKey = id) => add(records, 'DeliveryBatch', id, { batchOf: input.deliverableId, quantity, unitCode: '吨', scopeKey });
  const second = more('BATCH-2', 0.2);
  assert.equal(state(reconcile().records, obligation.id), '已对齐');
  more('BATCH-2-RETRY', 0.2, second.data.scopeKey);
  more('BATCH-3', 0.005);
  for (const total of [0.304, 0.306]) {
    obligation.data.quantity = total;
    assert.throws(reconcile, /阶段合计0\.305与合同总量/);
  }
  obligation.data.quantity = 0.305;
  assert.equal(state(reconcile().records, obligation.id), '已对齐');
  second.data.unitCode = '千克';
  assert.throws(reconcile, /计量单位不一致/);
});

test('分批收货和交付验收按十进制累计小数，只有真正超量才拒绝', () => {
  let records = seedRecords();
  const order = records.find(item => item.type === 'ProcurementOrder');
  const line = records.find(item => item.type === 'ProcurementLine');
  const lot = records.find(item => item.type === 'MaterialLot');
  const place = records.find(item => item.type === 'Place');
  const contract = records.find(item => item.type === 'Contract');
  const obligation = records.find(item => item.type === 'ContractObligation');
  const deliverable = records.find(item => item.type === 'Deliverable');
  const batch = records.find(item => item.type === 'DeliveryBatch');
  const sample = records.find(item => item.type === 'AcceptanceRecord');
  for (const item of [line, obligation, deliverable, batch]) Object.assign(item.data, { quantity: 0.3, unitCode: 'kg' });
  Object.assign(sample.data, { acceptedQuantity: 0.15, unitCode: 'kg' });
  batch.data.batchOf = deliverable.id;
  records = act(records, order.id, 'procurement.submit', { evidence: '核对 0.3 kg 的采购需求。' }).records;
  records = act(records, order.id, 'procurement.approve', { reason: '按明细分批到货。' }).records;
  const receiving = quantity => ({ quantity, lotId: lot.id, locationId: place.id, evidence: '核对本次到货质量。' });
  const inventory = rows => rows.filter(item => item.type === 'InventoryRecord' && [item.data.aboutEntity].flat().includes(line.id));
  records = act(records, line.id, 'procurement.receive', receiving(0.1)).records;
  assert.equal(state(records, line.id), '部分到货');
  assert.equal(state(records, order.id), '部分到货');
  assert.throws(() => runAction(records, line.id, 'procurement.receive', receiving(0.20000000000000004), manager), /不能超过/);
  assert.deepEqual(inventory(records).map(item => item.data.quantity), [0.1]);
  records = act(records, line.id, 'procurement.receive', receiving(0.2)).records;
  assert.equal(state(records, line.id), '已收货');
  assert.equal(state(records, order.id), '已完成');
  assert.deepEqual(inventory(records).map(item => item.data.quantity), [0.1, 0.2]);

  records = act(records, contract.id, 'contract.activate', { evidence: '合同签约证据已核对。' }).records;
  records = act(records, batch.id, 'delivery.submit', { evidence: '已提交 0.3 kg 及验证依据。' }).records;
  const acceptance = (quantity, scopeKey) => ({ quantity, scopeKey, reason: '核对本次独立验收范围。' });
  records = act(records, batch.id, 'delivery.accept', acceptance(0.1, '首批')).records;
  assert.equal(state(records, batch.id), '部分通过');
  assert.throws(() => runAction(records, batch.id, 'delivery.accept', acceptance(0.20000000000000004, '尾批'), manager), /不能超过/);
  const accepted = rows => formalDeliveryAcceptance(rows, record(rows, batch.id));
  const remaining = rows => reviewDelivery({ contextId: batch.id, records: rows, user: manager,
    canRead: () => true, canWrite: () => true, filesForRecord: () => [] }).deliveryCheck.remainingQuantity;
  assert.equal(accepted(records).quantity, 0.1);
  assert.equal(accepted(records).acceptances.length, 1);
  assert.equal(remaining(records), 0.2);
  records = act(records, batch.id, 'delivery.accept', acceptance(0.2, '尾批')).records;
  assert.equal(state(records, batch.id), '已验收');
  assert.equal(state(records, deliverable.id), '已验收');
  assert.equal(accepted(records).quantity, 0.3);
  assert.equal(accepted(records).acceptances.length, 2);
  assert.equal(remaining(records), 0);
});

test('指标从项目事实计算，复核后发布可追溯快照', () => {
  let records = seedRecords(); const metric = records.find(item => item.type === 'MetricDefinition'); const period = records.find(item => item.type === 'TimePeriod');
  const calculated = act(records, metric.id, 'metric.calculate', { scopeId: 'PRJ-A', periodId: period.id, method: '任务完成率', evidence: '按项目任务ID去重，只有已验收完成任务计入分子。' });
  assert.ok(calculated.details.denominator > 0); assert.equal(calculated.details.numerator, 1);
  records = act(calculated.records, calculated.details.observationId, 'metric.publish', { reason: '核对统计范围与任务验收状态。' }).records;
  const observation = record(records, calculated.details.observationId);
  assert.equal(observation.frozen, true); assert.ok(observation.data.supportedBy.length); assert.equal(state(records, observation.id), '已发布');
});

test('工单按计划关单日和统计截至日归期，冻结业务日期和九成关单率', () => {
  let records = seedRecords();
  const period = add(records, 'TimePeriod', 'TICKET-NOVEMBER', { periodStart: '2024-11-01', periodEnd: '2024-12-01' });
  const empty = add(records, 'TimePeriod', 'TICKET-DECEMBER', { periodStart: '2024-12-01', periodEnd: '2025-01-01' });
  const metric = add(records, 'MetricDefinition', 'TICKET-METRIC', { versionLabel: '1.0', formulaText: '按时关单数/到期工单数' });
  const customer = records.find(item => isA(item.type, 'Organization'));
  setStatus(records, record(records, 'TASK-031'), '已完成');
  const ticket = (id, code, data) => add(records, 'ExternalWorkOrder', id, {
    externalTicketCode: code, hasCustomer: [customer.id], ticketProject: 'PRJ-A', plannedEnd: '2024-11-24',
    ticketTask: ['TASK-031'], ...data,
  });
  const first = ticket('TICKET-01', 'XJ-001');
  const historical = ticket('TICKET-02', 'XJ-002');
  setStatus(records, historical, '已关闭');
  for (let i = 3; i <= 9; i++) setStatus(records, ticket(`TICKET-0${i}`, `XJ-00${i}`, { actualEnd: '2024-11-23' }), '已关闭');
  setStatus(records, ticket('TICKET-01-COPY', 'XJ-001', { actualEnd: '2024-11-24' }), '已关闭');
  setStatus(records, ticket('TICKET-10', 'XJ-010', { actualEnd: '2024-11-25' }), '已关闭');
  ticket('TICKET-FUTURE', 'XJ-011', { plannedEnd: '2024-11-25' });
  ticket('TICKET-NEXT-MONTH', 'XJ-012', { plannedEnd: '2024-12-01' });
  ticket('TICKET-OTHER-PROJECT', 'XJ-013', { ticketProject: 'PRJ-B', ticketTask: [] });
  const input = { scopeId: 'PRJ-A', periodId: period.id, method: '工单按时关单率', asOf: '2024-11-24', evidence: '核对客户关单回执及到期工单。' };
  assert.throws(() => runAction(records, first.id, 'ticket.close', { closedOn: '2999-01-01', evidence: '客户回执。' }, manager), /不能晚于今天/);
  records = act(records, first.id, 'ticket.close', { closedOn: '2024-11-24', evidence: '客户确认已按原日期关单。' }).records;
  const firstClosed = record(records, first.id);
  assert.equal(firstClosed.data.actualEnd, '2024-11-24');
  assert.equal(state(records, first.id), '已关闭');
  const closureEvidence = record(records, firstClosed.data.supportedBy.at(-1));
  assert.equal(closureEvidence.frozen, true);
  assert.equal(closureEvidence.data.reportedDate, '2024-11-24');
  const closureState = records.findLast(item => item.type === 'StateRecord' && item.data.stateOf === first.id);
  assert.ok(closureState.data.effectiveFrom > firstClosed.data.actualEnd);
  assert.match(closureState.data.recordedAt, /T.*Z$/u);

  const incomplete = act(records, metric.id, 'metric.calculate', input);
  const pending = record(incomplete.records, incomplete.details.observationId);
  assert.equal(state(incomplete.records, pending.id), '待补数据');
  assert.equal(pending.data.numericValue, undefined);
  assert.match(incomplete.message, /补录实际关单日/);
  records = act(records, historical.id, 'ticket.record-closed-on', { closedOn: '2024-11-23', evidence: '补录历史客户确认单中的关单日期。' }).records;
  assert.equal(state(records, historical.id), '已关闭');
  assert.throws(() => runAction(records, historical.id, 'ticket.record-closed-on',
    { closedOn: '2024-11-24', evidence: '重复补录。' }, manager), /已登记实际关单日/);

  const calculated = act(records, metric.id, 'metric.calculate', input);
  const observation = record(calculated.records, calculated.details.observationId);
  assert.deepEqual([calculated.details.numerator, calculated.details.denominator, calculated.details.value], [9, 10, 0.9]);
  assert.equal(state(calculated.records, observation.id), '待复核');
  assert.equal(observation.data.unitCode, 'ratio');
  const snapshot = record(calculated.records, observation.data.supportedBy[0]);
  const { cutoff, numerator, denominator, sources } = JSON.parse(snapshot.data.description);
  assert.deepEqual([cutoff, numerator, denominator], ['2024-11-24', 9, 10]);
  assert.equal(snapshot.frozen, true);
  assert.equal(sources.find(item => item.id === 'TICKET-10').data.actualEnd, '2024-11-25');
  assert.ok(!sources.some(item => ['TICKET-FUTURE', 'TICKET-NEXT-MONTH', 'TICKET-OTHER-PROJECT'].includes(item.id)));
  records = act(calculated.records, observation.id, 'metric.publish', { reason: '与截止日工单清单核对相符。' }).records;
  assert.equal(state(records, observation.id), '已发布');
  assert.equal(record(records, observation.id).frozen, true);

  const noTickets = act(records, metric.id, 'metric.calculate', { ...input, scopeId: 'PRJ-B', periodId: empty.id, asOf: '2024-12-02' });
  const noRate = record(noTickets.records, noTickets.details.observationId);
  assert.equal(noTickets.details.denominator, 0);
  assert.equal(noRate.data.missingReason, 'NotApplicable');
  assert.equal(noRate.data.numericValue, undefined);
  assert.throws(() => runAction(records, metric.id, 'metric.calculate', { ...input, asOf: '2024-10-31' }, manager), /统计开始日/);
});

test('测试指标按期间取结果，并保留计划用例供核对分母', () => {
  const records = ready();
  const metric = add(records, 'MetricDefinition', 'PASS-INDICATOR', { versionLabel: '1.0', formulaText: '通过用例数/计划用例数' });
  const period = add(records, 'TimePeriod', 'PASS-PERIOD', { periodStart: '2026-11-01', periodEnd: '2026-12-01' });
  const first = records.findLast(item => item.type === 'TestResult' && item.data.resultForCase === 'CASE-017-1');
  const second = records.findLast(item => item.type === 'TestResult' && item.data.resultForCase === 'CASE-017-2');
  first.data.recordedAt = '2026-11-30T15:59:59Z';
  second.data.recordedAt = '2026-11-30T16:00:00Z';
  const calculated = act(records, metric.id, 'metric.calculate', { scopeId: 'PLAN-017', periodId: period.id, method: '测试通过率', evidence: '按月份核对计划和结果' });
  const observation = record(calculated.records, calculated.details.observationId);
  assert.equal(calculated.details.denominator, 2);
  assert.equal(calculated.details.numerator, 1);
  assert.ok(observation.data.aboutEntity.includes('CASE-017-2'));
  assert.ok(!observation.data.aboutEntity.includes(second.id));
});

test('实际成本指标只汇总当期已确认的实际记录', () => {
  const records = seedRecords();
  const metric = add(records, 'MetricDefinition', 'COST-INDICATOR', { versionLabel: '1.0', formulaText: '同期间已确认实际成本求和' });
  const period = records.find(item => item.type === 'TimePeriod');
  const project = add(records, 'Project', 'COST-SCOPE', { ownedBy: manager.personId });
  const fields = { amountFor: project.id, inPeriod: period.id, currency: 'CNY', amountKind: '设备费用', taxBasis: '不含税' };
  const actual = add(records, 'CostRecord', 'COST-ACTUAL-SOURCE', { ...fields, recordBasis: 'Actual', amount: 320.5 });
  const forecast = add(records, 'CostRecord', 'COST-FORECAST-SOURCE', { ...fields, recordBasis: 'Forecast', amount: 420 });
  for (const item of [actual, forecast]) setStatus(records, item, '已确认');
  const calculated = act(records, metric.id, 'metric.calculate', { scopeId: project.id, periodId: period.id, method: '实际成本合计', evidence: '按当期核算凭证统计' });
  assert.equal(calculated.details.value, 320.5);
  assert.deepEqual(record(calculated.records, calculated.details.observationId).data.aboutEntity, [actual.id]);
});

test('治理可登记授权与撤销依据，但不改变账户实际权限', () => {
  let records = seedRecords(); const grant = records.find(item => item.type === 'AccessGrant'); const admin = { ...manager, id: 'admin', role: 'admin', personId: 'PERSON-ADMIN' };
  const authorized = act(records, grant.id, 'governance.authorize', { reason: '登记经核对的项目协作授权依据，账号另行配置。' }, admin);
  assert.match(authorized.message, /登记授权依据/); assert.equal(admin.role, 'admin');
  records = act(authorized.records, grant.id, 'governance.revoke', { reason: '登记授权撤销依据，账号权限另行配置。' }, admin).records;
  assert.equal(state(records, grant.id), '已撤销');
});

test('草稿验收和草稿付款不进入正式累计', () => {
  let records = seedRecords();
  const deliverable = add(records, 'Deliverable', 'FAKE-DEL', { deliverableOf: ['PRJ-A'] });
  const batch = add(records, 'DeliveryBatch', 'FAKE-BATCH', { batchOf: deliverable.id, scopeKey: '独立100项', quantity: 100, unitCode: 'each' }); setStatus(records, batch, '待验收');
  add(records, 'AcceptanceRecord', 'DRAFT-ACCEPT', { acceptanceOf: batch.id, acceptedQuantity: 80, acceptanceScopeKey: '尚未确认的范围', resultCode: 'Pass' });
  records = act(records, batch.id, 'delivery.accept', { quantity: 20, scopeKey: '正式20项', reason: '本次只核验20项。' }).records;
  assert.equal(state(records, batch.id), '部分通过');
  const fee = records.find(item => item.type === 'FeeObligation'); fee.data.amount = 100; setStatus(records, fee, '待缴费');
  add(records, 'FinancialRecord', 'DRAFT-PAY', { amountFor: fee.data.feeCase, amount: 80, currency: fee.data.currency, amountKind: '实际付款', paymentFor: fee.id });
  records = act(records, fee.id, 'fee.pay', { amount: 20, paymentReference: 'OFFICIAL-PAY-20', paymentOn: '2026-11-11', evidence: '实际付款20元凭据。' }).records;
  assert.equal(state(records, fee.id), '部分缴付');
});

test('同一用例覆盖多个需求修订时报告按用例去重', () => {
  const records = seedRecords();
  add(records, 'Requirement', 'SHARED-REQ', {});
  const revision = add(records, 'RequirementRevision', 'SHARED-REV', { revisionOfRequirement: 'SHARED-REQ', acceptanceCriteria: '共享用例同时证明关联要求。', targetsVersion: ['VER-012'] }); setStatus(records, revision, '已批准');
  record(records, 'BASELINE-012').data.baselineContains.push(revision.id);
  record(records, 'PLAN-017').data.planRequirement.push(revision.id);
  for (const id of ['CASE-017-1', 'CASE-017-2']) record(records, id).data.coversRequirement.push(revision.id);
  const result = act(ready(records), 'VER-012', 'version.review', { reason: '按用例修订去重核对两条需求的共同证据。' });
  assert.equal(state(result.records, 'VER-012'), '待批准');
});

test('同日小数工时恰好24可提交，超过上限仍拒绝', () => {
  let records = seedRecords();
  const task = add(records, 'Task', 'DECIMAL-DAILY-TASK', { taskInProject: 'PRJ-A', ownedBy: member.personId });
  const newLog = (id, effortValue) => add(records, 'WorkLog', id, {
    workAssignee: member.personId, workFor: task.id, effortValue, effortUnit: 'person-hour',
    reportedDate: '2026-11-12', description: '完成联调并核对日报工时。',
  });
  for (const [id, hours] of [['DLOG-1', 12.8], ['DLOG-2', 9.9]]) {
    newLog(id, hours);
    records = act(records, id, 'worklog.submit', {}, member).records;
  }
  const boundary = newLog('DLOG-3', 1.299);
  assert.equal(state(act(records, boundary.id, 'worklog.submit', {}, member).records, boundary.id), '已提交');
  boundary.data.effortValue = 1.301;
  assert.throws(() => runAction(records, boundary.id, 'worklog.submit', {}, member), /当日累计工时不得超过24小时/u);
  boundary.data.effortValue = 1.3;
  assert.equal(state(act(records, boundary.id, 'worklog.submit', {}, member).records, boundary.id), '已提交');
});

test('待评审日报计入同人同日上限，存量超额需先退回再确认', () => {
  let records = seedRecords();
  const previous = record(records, 'LOG-CHEN-1110');
  const log = add(records, 'WorkLog', 'REVIEW-18H', {
    workAssignee: member.personId, workFor: previous.data.workFor, reportedDate: previous.data.reportedDate,
    effortValue: 18, effortUnit: 'person-hour',
  });
  assert.throws(() => act(records, log.id, 'worklog.submit', {}, member), /累计工时/);
  setStatus(records, log, '已提交');
  const reason = { reason: '核实同一天的工时' };
  for (const item of [log, previous]) {
    assert.throws(() => act(records, item.id, 'worklog.confirm', reason), /累计工时/);
    assert.equal(item.frozen, false);
  }
  records = act(records, log.id, 'worklog.return', reason).records;
  assert.equal(state(act(records, previous.id, 'worklog.confirm', reason).records, previous.id), '已确认');
});
