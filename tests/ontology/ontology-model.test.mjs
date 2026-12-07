import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, isA } from '../../server/ontology/catalog.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { validateAll, validateRecord } from '../../server/ontology/validate.mjs';

const get = (records, type) => records.find((item) => item.type === type);
const rejects = (code, change) => {
  const records = seedRecords();
  change(records);
  assert.throws(() => validateAll(records), (error) => error.code === code && /[\u4e00-\u9fff]/u.test(error.message));
};

test('完整模型与种子覆盖160类、189关系、154属性，且所有记录通过校验', () => {
  assert.equal(Object.keys(catalog.classes).length, 160);
  assert.equal(Object.keys(catalog.relations).length, 189);
  assert.equal(Object.keys(catalog.attributes).length, 154);
  assert.equal(catalog.rules.length, 27);
  assert.equal(catalog.prechecks.length, 15);
  const records = seedRecords();
  assert.equal(new Set(records.map((item) => item.type)).size, 160);
  assert.deepEqual(validateAll(records).warnings, []);
  assert.equal(validateAll(records).businessRulesFullyVerified, false);
  for (const record of records) {
    assert.ok(record.data.nameZh);
    assert.doesNotMatch(record.data.nameZh, /示例|演示|结构测试|测试数据/u);
    assert.equal(record.data.isSynthetic, true);
    assert.deepEqual(new Set(catalog.effectiveSlots[record.type]), new Set(Object.keys(catalog.schema.$defs[record.type].properties)));
  }
});

test('继承关系与单记录更新保持完整记录集，更新不会修改原集合', () => {
  assert.equal(isA('DeploymentActivity', 'Task'), true);
  assert.equal(isA('Task', 'Entity'), true);
  assert.equal(isA('Person', 'Project'), false);
  const records = seedRecords();
  const task = structuredClone(get(records, 'Task'));
  task.data.nameZh = '完成需求追溯接口';
  const result = validateRecord(task, records);
  assert.equal(result.recordCount, records.length);
  assert.notEqual(get(records, 'Task').data.nameZh, task.data.nameZh);
});

test('结构校验拦截必填缺失、未知字段、无效币种、非法日期及非有限数值', () => {
  rejects('结构检查', (records) => { delete get(records, 'Task').data.taskInProject; });
  rejects('结构检查', (records) => { get(records, 'Task').data.不存在的字段 = '值'; });
  rejects('结构检查', (records) => { get(records, 'Budget').data.currency = '万元'; });
  rejects('结构检查', (records) => { get(records, 'Task').data.plannedStart = '2026-02-30'; });
  rejects('结构检查', (records) => { get(records, 'Budget').data.amount = Infinity; });
  rejects('结构检查', (records) => { get(records, 'WorkLog').data.recordedAt = '2026-11-10T25:00:00Z'; });
});

test('保留规范中的正则转义，正确接受ISO时长并拒绝错误格式', () => {
  const records = seedRecords();
  get(records, 'Risk').data.trackingInterval = 'P7D';
  assert.doesNotThrow(() => validateAll(records));
  get(records, 'Risk').data.trackingInterval = '每周';
  assert.throws(() => validateAll(records), (error) => error.code === '结构检查');
});

test('C01：拒绝重复标识及外层ID与entityId不一致', () => {
  rejects('C01', (records) => { records.push(structuredClone(records[0])); });
  rejects('C01', (records) => { get(records, 'Task').data.entityId = 'OTHER-ID'; });
  const records = seedRecords();
  const task = get(records, 'Task');
  records.push(structuredClone(task));
  assert.throws(() => validateRecord(task, records), (error) => error.code === 'C01');
});

test('C02：拒绝丢失引用、错误类型、重复关联及用状态名称代替概念ID', () => {
  rejects('C02', (records) => { get(records, 'Task').data.taskInProject = 'PRJ-MISSING'; });
  rejects('C02', (records) => { get(records, 'Task').data.taskInProject = 'PERSON-CHEN'; });
  rejects('C02', (records) => { const row = get(records, 'Contract').data; row.hasParty = [row.hasParty[0], row.hasParty[0]]; });
  rejects('C02', (records) => { get(records, 'Task').data.currentStatus = '进行中'; });
});

test('C03：产品与版本的已填写逆关系必须一致', () => {
  rejects('C03', (records) => { get(records, 'Platform').data.hasVersion = ['VER-012']; });
});

test('C04：日期顺序与期间开闭边界正确', () => {
  rejects('C04', (records) => { get(records, 'Task').data.plannedEnd = '2026-01-01'; });
  rejects('C04', (records) => { const row = get(records, 'TimePeriod').data; row.periodEnd = row.periodStart; });
});

test('C05：含当日有效期转换为次日失效边界', () => {
  rejects('C05', (records) => { get(records, 'CertificateRecord').data.effectiveTo = '2026-12-31'; });
});

test('C06：工时和单位配套，采购数量为正', () => {
  rejects('C06', (records) => { delete get(records, 'WorkLog').data.effortUnit; });
  rejects('C06', (records) => { Object.assign(get(records, 'ProcurementLine').data, { quantity: 0, unitCode: '块' }); });
});

test('C07：一次指标观测不可同时填写数值与文本结果', () => {
  rejects('C07', (records) => { get(records, 'MetricObservation').data.textValue = '良好'; });
});

test('C08：父子任务必须属于同一项目', () => {
  rejects('C08', (records) => { Object.assign(records.find((item) => item.id === 'TASK-032').data, { parentTask: 'TASK-031', taskInProject: 'PRJ-B' }); });
});

test('C09：测试结果只能引用本次执行内的用例', () => {
  rejects('C09', (records) => {
    const testCase = structuredClone(get(records, 'TestCase'));
    testCase.id = testCase.data.entityId = 'CASE-OTHER';
    records.push(testCase);
    get(records, 'TestResult').data.resultForCase = 'CASE-OTHER';
  });
});

test('C10：审查答复材料不可串申报', () => {
  rejects('C10', (records) => {
    const application = structuredClone(get(records, 'ApplicationCase'));
    application.id = application.data.entityId = 'APP-OTHER';
    records.push(application);
    get(records, 'FilingSubmission').data.submissionFor = 'APP-OTHER';
  });
});

test('C11：应缴费用的金额归属与申报一致', () => {
  rejects('C11', (records) => { get(records, 'FeeObligation').data.amountFor = 'PRJ-A'; });
});

test('C12：验收数量不超过批次，单位不可比时保留待核对提示', () => {
  rejects('C12', (records) => { get(records, 'AcceptanceRecord').data.acceptedQuantity = 9; });
  const records = seedRecords();
  delete get(records, 'AcceptanceRecord').data.unitCode;
  assert.equal(validateAll(records).warnings.some((item) => item.code === 'C12'), true);
});

test('C13：检查IPv4和IPv6网络段边界', () => {
  rejects('C13', (records) => { get(records, 'NetworkResource').data.cidr = '10.26.12.7/24'; });
  const records = seedRecords();
  get(records, 'NetworkResource').data.cidr = '2001:db8::/32';
  assert.doesNotThrow(() => validateAll(records));
  get(records, 'NetworkResource').data.cidr = '2001:db8::1/32';
  assert.throws(() => validateAll(records), (error) => error.code === 'C13');
});

test('C14：非合成记录必须有来源，未表明来源的记录仅提示', () => {
  rejects('C14', (records) => { get(records, 'Task').data.isSynthetic = false; });
  const records = seedRecords();
  get(records, 'Task').data.isSynthetic = false;
  get(records, 'Task').data.sourcedFrom = ['SRC-RD-001'];
  assert.doesNotThrow(() => validateAll(records));
  delete get(records, 'Task').data.isSynthetic;
  delete get(records, 'Task').data.sourcedFrom;
  assert.equal(validateAll(records).warnings.some((item) => item.code === 'C14'), true);
});

test('C15：拒绝父任务自指与组织层级循环', () => {
  rejects('C15', (records) => { get(records, 'Task').data.parentTask = 'TASK-031'; });
  rejects('C15', (records) => {
    get(records, 'OrganizationalUnit').data.orgUnitOf = get(records, 'Team').id;
  });
});

test('PRD04：任务依赖拒绝自指和双向循环，合法前置链可以保存', () => {
  rejects('PRD04', records => { get(records, 'Task').data.dependsOn = [get(records, 'Task').id]; });
  rejects('PRD04', records => {
    records.find(item => item.id === 'TASK-031').data.dependsOn = ['TASK-032'];
    records.find(item => item.id === 'TASK-032').data.dependsOn = ['TASK-031'];
  });
  const records = seedRecords();
  records.find(item => item.id === 'TASK-031').data.dependsOn = [];
  records.find(item => item.id === 'TASK-032').data.dependsOn = ['TASK-031'];
  assert.doesNotThrow(() => validateAll(records));
  assert.ok(validateAll(records).checkedBusinessConstraints.includes('PRD04'));
});
