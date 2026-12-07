import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createRequire } from 'node:module';
import { catalog } from '../../server/ontology/catalog.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { linkInspectionRectification, runAction } from '../../server/workflows/workflows.mjs';
import { formatQuoteDuration, parseQuoteDuration } from '../../src/sales/quote-duration.ts';

const built = await build({ entryPoints: ['src/records/BusinessDetail.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'], loader: { '.css': 'empty' } });
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { BusinessDetail, buildBusinessDetail, businessInitialData } = module.exports;
const user = { role: 'manager', personId: 'PERSON-MANAGER' };
const seed = () => seedRecords().map(record => ({ ...record, canEdit: true }));
const render = (record, records, extra = {}) => renderToString(createElement(BusinessDetail, { record, records, catalog, user, open() {}, create() {}, edit() {}, runAction() {}, actions: [], ...extra }));

test('外部标识映射详情显示来源、当前对象和治理核对依据', () => {
  const records = seed();
  const mapping = records.find(record => record.type === 'EntityReference');
  const evidence = { id: 'GOV-BASIS', type: 'DocumentVersion', frozen: true, data: { nameZh: '治理核对依据 · 1.0', aboutEntity: [mapping.id] } };
  records.push(evidence);
  Object.assign(mapping.data, { sourceNamespace: 'ERP', sourceKey: 'PRJ-0040', mappingStatus: 'Confirmed', mapsToEntity: 'PRJ-A', supportedBy: [evidence.id] });
  const detail = buildBusinessDetail(mapping, records, catalog, user);
  assert.equal(detail.sections.find(section => section.id === 'governance-basis')?.rows[0].id, evidence.id);
  const html = render(mapping, records);
  assert.match(html, /外部编号[\s\S]*PRJ-0040/u);
  assert.match(html, /映射对象[\s\S]*映射状态[\s\S]*已确认/u);
  assert.match(html, /aria-label="治理核对依据"/u);
  assert.doesNotMatch(html, /Confirmed/u);
});

test('需求详情通过具体修订关联验收用例，归档记录不进入详情列表', () => {
  const records = seed(); const requirement = records.find(record => record.id === 'REQ-017');
  const archived = structuredClone(records.find(record => record.id === 'TASK-031'));
  archived.id = 'ARCHIVED-TASK'; archived.data.entityId = archived.id; archived.data.nameZh = '已归档任务不应出现'; archived.archived = true; records.push(archived);
  const unrelated = structuredClone(records.find(record => record.id === 'CASE-017-1'));
  unrelated.id = 'OTHER-CASE'; unrelated.data.entityId = unrelated.id; unrelated.data.coversRequirement = ['OTHER-REV']; unrelated.data.tracesRequirement = []; records.push(unrelated);
  const detail = buildBusinessDetail(requirement, records, catalog, user);
  assert.deepEqual(detail.sections.find(section => section.id === 'cases').rows.map(record => record.id).sort(), ['CASE-017-1', 'CASE-017-2']);
  assert.ok(detail.sections.find(section => section.id === 'revisions').rows.some(record => record.id === 'REV-017-2'));
  assert.ok(!detail.sections.find(section => section.id === 'tasks').rows.some(record => record.archived));
  const html = render(requirement, records);
  for (const title of ['需求描述', '需求修订', '所属产品版本', '实现与交付任务', '验收用例']) assert.ok(html.includes(title));
  assert.ok(!html.includes('已归档任务不应出现'));
  assert.ok(!html.includes('<h1'));
});

test('业务信息可打开来源记录，名称只显示一次', () => {
  const records = seed();
  const source = records.find(item => item.id === 'SRC-RD-001');
  const requirement = records.find(item => item.id === 'REQ-017');
  requirement.data.sourcedFrom = [source.id];
  const html = render(requirement, records);
  assert.match(html, /<dt>业务来源<\/dt>/u);
  assert.equal(html.split(source.data.nameZh).length - 1, 1);
  const opened = [];
  const tree = BusinessDetail({ record: requirement, records, catalog, user, open: id => opened.push(id) });
  findInTree(tree, node => node.type === 'button' && node.props?.children?.[0] === source.data.nameZh).props.onClick();
  assert.deepEqual(opened, [source.id]);
});

test('任务与正式工作安排相互回查，日期显示包含结束当日', () => {
  const records = seed();
  const task = records.find(record => record.id === 'TASK-031');
  const allocation = { id: 'ALLOC-SCHEDULE', type: 'WorkAllocation', data: {
    nameZh: '联调人员安排', workAssignee: 'PERSON-CHEN', workFor: task.id,
    effectiveFrom: '2026-12-07', effectiveTo: '2026-12-08', effortValue: 6, effortUnit: 'person-hour',
  } };
  records.push(allocation);
  assert.match(render(task, records), /aria-label="工作安排"[\s\S]*联调人员安排[\s\S]*6 人时/u);
  const html = render(allocation, records);
  assert.match(html, /<dt>结束日期<\/dt><dd><span>2026-12-07<\/span>/u);
  assert.ok(html.includes(task.data.nameZh));
  assert.match(render({ ...task, type: 'DeploymentActivity' }, records), /aria-label="工作安排"[\s\S]*联调人员安排/u);
});

test('从价值测算回查价格时，原价格档案显示实际有效的最后一天', () => {
  const records = seed();
  const price = records.find(item => item.type === 'PriceRecord');
  Object.assign(price.data, { effectiveFrom: '2026-10-31', effectiveTo: '2026-11-01' });
  const html = render(price, records);
  assert.match(html, /<dt>生效日期<\/dt><dd><span>2026-10-31<\/span>/u);
  assert.match(html, /<dt>有效截止日<\/dt><dd><span>2026-10-31<\/span>/u);
  assert.equal(price.data.effectiveTo, '2026-11-01');
});

test('设备与任务详情回查资源预约和校准资料，预约日期以结束当日展示', () => {
  const records = seed();
  const equipment = records.find(item => item.id === 'REC-EQUIPMENT-001');
  const task = records.find(item => item.id === 'TASK-031');
  const calibration = records.find(item => item.id === 'REC-CALIBRATION-RECORD-001');
  const reservation = { id: 'RESERVATION-SCOPE', type: 'ResourceAllocation', data: {
    nameZh: '示波器验收预约', allocatedResource: equipment.id, allocatedTo: task.id,
    effectiveFrom: '2026-12-07', effectiveTo: '2026-12-08', quantity: 1, unitCode: '台', supportedBy: [calibration.id],
  } };
  records.push(reservation);
  const equipmentHtml = render(equipment, records);
  assert.match(equipmentHtml, /aria-label="资源预约"[\s\S]*示波器验收预约/u);
  assert.match(equipmentHtml, /aria-label="校准记录"[\s\S]*数字示波器年度校准/u);
  assert.match(render(task, records), /aria-label="资源预约"[\s\S]*示波器验收预约/u);
  const reservationHtml = render(reservation, records);
  assert.match(reservationHtml, /<dt>结束日期<\/dt><dd><span>2026-12-07<\/span>/u);
  assert.match(reservationHtml, /<dt>预约数量<\/dt><dd><span>1 台<\/span>/u);
  for (const item of [equipment, task, calibration]) assert.ok(reservationHtml.includes(item.data.nameZh));
});

test('采购申请详情沿原明细显示采购标的、数量和预算，并回查询价依据', () => {
  const records = seed();
  const order = records.find(item => item.type === 'ProcurementOrder');
  const source = records.find(item => item.type === 'MaterialSpec');
  const line = records.find(item => item.type === 'ProcurementLine' && item.data.procurementLineOf === order.id);
  line.data.supportedBy = [source.id];
  const html = render(order, records);
  assert.match(html, /aria-label="采购明细"[\s\S]*8 each[\s\S]*100 CNY[\s\S]*800 CNY/u);
  assert.ok(html.includes(source.data.nameZh));
  assert.ok(render(line, records).includes(order.data.nameZh));
  const section = buildBusinessDetail(order, records, catalog, user).sections.find(item => item.id === 'procurement-lines');
  assert.deepEqual([section.initialData.procurementLineOf, section.initialData.amountFor], [order.id, order.id]);
});

test('商机与报价回查方案、明细费用和有效期，服务期限沿用中文填写', () => {
  const records = seed();
  const opportunity = records.find(item => item.type === 'Opportunity');
  const quote = records.find(item => item.type === 'Quote');
  const line = records.find(item => item.type === 'QuoteLine' && item.data.quoteLineOf === quote.id);
  const plan = records.find(item => item.type === 'DocumentVersion');
  const cost = records.find(item => item.type === 'CostRecord');
  Object.assign(quote.data, { forOpportunity: [opportunity.id], supportedBy: [plan.id], effectiveTo: '2026-12-08' });
  Object.assign(line.data, { quantity: 2, unitCode: '套', unitPrice: 500, amount: 1000, currency: 'CNY',
    taxBasis: '含税', serviceTerm: 'P1Y6M', supportedBy: [cost.id], description: '按两套实施工作量测算' });
  assert.ok(buildBusinessDetail(opportunity, records, catalog, user).sections.find(section => section.id === 'opportunity-quotes').rows.includes(quote));
  const html = render(quote, records);
  assert.match(html, /<dt>报价有效截止日<\/dt><dd><span>2026-12-07<\/span>/u);
  assert.match(html, /aria-label="报价明细"[\s\S]*含税[\s\S]*1,000 CNY[\s\S]*2 套 × 500 CNY[\s\S]*按两套实施工作量测算/u);
  for (const source of [opportunity, plan, cost]) assert.ok(html.includes(source.data.nameZh));
  assert.ok(render(line, records).includes('1年6个月'));
  assert.equal(parseQuoteDuration('1 年 6 个月'), 'P1Y6M');
  assert.equal(parseQuoteDuration(formatQuoteDuration('P2DT3H4M')), 'P2DT3H4M');
  assert.equal(parseQuoteDuration('长期'), null);
});

test('指标观测及快照以业务口径回查百分数、分子分母与统计期间', () => {
  const records = seed();
  const observation = records.find(record => record.type === 'MetricObservation');
  const period = records.find(record => record.type === 'TimePeriod');
  const source = records.find(record => record.id === 'TASK-031');
  Object.assign(period.data, { periodStart: '2026-11-01', periodEnd: '2026-12-01', timeZone: 'Asia/Shanghai' });
  const parent = { id: 'INDICATOR-DOC', type: 'Document', data: { nameZh: '指标计算输入快照' } };
  const snapshot = { id: 'INDICATOR-SNAPSHOT', type: 'DocumentVersion', frozen: true, data: {
    nameZh: '指标计算输入快照 · 1.0', documentVersionOf: parent.id, aboutEntity: [source.id],
    description: JSON.stringify({ method: '任务完成率', formula: '已验收完成任务数 / 项目任务总数', formulaVersion: '1.1',
      period: period.data, sources: [{ id: source.id, data: source.data }], explanation: '依据本期原任务' }),
  } };
  records.push(parent, snapshot);
  Object.assign(observation.data, { numericValue: 0.6, unitCode: 'ratio', inPeriod: period.id, supportedBy: [snapshot.id], aboutEntity: [source.id],
    description: JSON.stringify({ method: '任务完成率', formulaVersion: '1.1', numerator: 3, denominator: 5, cutoff: '2026-11-30T06:00:00Z' }) });
  const observationHtml = render(observation, records);
  assert.match(observationHtml, /分子与分母[\s\S]*3 \/ 5[\s\S]*观测结果[\s\S]*60%/u);
  assert.ok(observationHtml.includes(source.data.nameZh));
  assert.doesNotMatch(observationHtml, /formulaVersion|numerator/u);
  const snapshotHtml = render(snapshot, records);
  assert.match(snapshotHtml, /口径版本[\s\S]*1\.1[\s\S]*计算公式[\s\S]*已验收完成任务数[\s\S]*2026-11-01 至 2026-11-30/u);
  assert.ok(snapshotHtml.includes(source.data.nameZh));
  assert.doesNotMatch(snapshotHtml, /formulaVersion|entityId/u);
  const periodHtml = render(period, records);
  assert.match(periodHtml, /统计截止日[\s\S]*2026-11-30/u);
  assert.doesNotMatch(periodHtml, /Asia\/Shanghai/u);
});

test('成果申报与待办相互回查，办理依据和期限可见', () => {
  const records = seed();
  const application = records.find(item => item.type === 'ApplicationCase');
  const material = records.find(item => item.type === 'DocumentVersion');
  const requirement = records.find(item => item.type === 'EvaluationRule');
  const followUp = { id: 'APPLICATION-FOLLOW-UP', type: 'Issue', data: {
    nameZh: '补齐成果主体证明', recordBasis: 'ApplicationMaterialFollowUp', affects: [application.id],
    governedBy: [requirement.id], supportedBy: [material.id], plannedEnd: '2026-12-08',
  } };
  records.push(followUp);
  const html = render(application, records);
  assert.match(html, /aria-label="申报待办"[\s\S]*补齐成果主体证明[\s\S]*2026-12-08/u);
  const detail = render(followUp, records);
  assert.match(detail, /<dt>所属申报<\/dt>/u);
  assert.match(detail, /<dt>办理依据<\/dt>/u);
  for (const source of [application, requirement, material]) assert.ok(detail.includes(source.data.nameZh));
  assert.doesNotMatch(detail, /ApplicationMaterialFollowUp/u);
});

test('需求、修订和测试用例可回查同一条验收条件，普通用例保留原描述', () => {
  const records = seed();
  const source = id => records.find(item => item.id === id);
  const requirement = source('REQ-017');
  const revision = source('REV-017-2');
  const existing = source('CASE-017-1');
  const id = 'TestCase-coverage';
  const quote = revision.data.acceptanceCriteria.split('；')[1];
  const description = ['验收条件原文', quote, '', '操作步骤', '检查需求来源中的修订记录。', '', '预期结果', '能打开对应版本的需求修订。'].join('\n');
  const designed = { ...existing, id, data: { ...existing.data, entityId: id, nameZh: '检查修订依据', description } };
  records.push(designed);
  const focusId = 'acceptance-' + id;
  for (const context of [requirement, revision]) {
    const page = render(context, records, { focusId });
    assert.match(page, /aria-label="验收用例"/u);
    assert.match(page, /id="acceptance-TestCase-coverage" tabindex="-1" class="bd-current-coverage"/u);
    assert.ok(page.includes(quote));
  }
  const casePage = render(designed, records);
  for (const heading of ['验收条件原文', '操作步骤', '预期结果', '查看修订中的验收条件', '查看需求中的覆盖记录']) assert.ok(casePage.includes(heading));
  assert.ok(casePage.includes(quote));
  const opened = [];
  const tree = BusinessDetail({ record: designed, records, catalog, user, open: (...args) => opened.push(args) });
  for (const label of ['查看修订中的验收条件', '查看需求中的覆盖记录']) {
    findInTree(tree, node => node.type === 'button' && node.props?.children?.[0] === label).props.onClick();
  }
  assert.deepEqual(opened, [[revision.id, focusId], [requirement.id, focusId]]);
  assert.doesNotMatch(render(existing, records), /查看修订中的验收条件|查看需求中的覆盖记录/u);
});

test('需求任务预填合法关系，多项目时不擅自选择承接项目', () => {
  const records = seed(); const requirement = records.find(record => record.id === 'REQ-017');
  let section = buildBusinessDetail(requirement, records, catalog, user).sections.find(section => section.id === 'tasks');
  assert.deepEqual(section.initialData.addressesRequirement, ['REQ-017']); assert.equal(section.initialData.taskInProject, 'PRJ-A');
  const second = structuredClone(records.find(record => record.id === 'PRJ-A'));
  second.id = 'PRJ-SECOND'; second.data.entityId = second.id; records.push(second);
  section = buildBusinessDetail(requirement, records, catalog, user).sections.find(section => section.id === 'tasks');
  assert.equal(section.initialData.taskInProject, undefined);
  assert.deepEqual(businessInitialData(catalog, 'Task', { taskInProject: ['PRJ-A'], addressesRequirement: 'REQ-017', inventedProject: 'PRJ-A' }), { taskInProject: 'PRJ-A', addressesRequirement: ['REQ-017'] });
});

test('任务详情对照计划和已确认人时，并可打开每条相关日报', () => {
  const records = seed();
  const task = records.find(record => record.id === 'TASK-032');
  const template = records.find(record => record.id === 'LOG-CHEN-1110');
  const log = (id, title, status, effortValue, effortUnit, reportedDate, workFor = task.id) => ({
    ...template, id, frozen: status === 'STATUS-CONFIRMED',
    data: { ...template.data, entityId: id, nameZh: title, workFor, currentStatus: status, effortValue, effortUnit, reportedDate },
  });
  const confirmed = log('LOG-032-A', '已核对接口工时', 'STATUS-CONFIRMED', 2.5, 'person-hour', '2026-11-12');
  const legacy = log('LOG-032-B', '已核对联调工时', 'STATUS-CONFIRMED', 3, 'hour', '2026-11-13');
  const days = log('LOG-032-C', '历史调研投入', 'STATUS-CONFIRMED', 1, 'person-day', '2026-11-11');
  const draft = log('LOG-032-D', '联调改进日报草稿', 'STATUS-DRAFT', 7, 'person-hour', '2026-11-16');
  const submitted = log('LOG-032-E', '待确认排查日报', 'STATUS-SUBMITTED', 8, 'person-hour', '2026-11-15');
  const archived = log('LOG-032-F', '已归档日报', 'STATUS-CONFIRMED', 9, 'person-hour', '2026-11-14');
  const deleted = log('LOG-032-G', '已删除日报', 'STATUS-CONFIRMED', 10, 'person-hour', '2026-11-14');
  const unrelated = log('LOG-033-A', '另一任务日报', 'STATUS-CONFIRMED', 11, 'person-hour', '2026-11-14', 'TASK-033');
  records.push(confirmed, legacy, days, draft, submitted, { ...archived, archived: true }, { ...deleted, deleted: true }, unrelated);
  const section = buildBusinessDetail(task, records, catalog, user).sections.find(item => item.id === 'worklogs');
  assert.deepEqual(section.rows.map(item => item.id), [draft.id, submitted.id, legacy.id, confirmed.id, days.id]);
  const html = render(task, records);
  assert.match(html, /预计开始<\/dt><dd>2026-11-11<\/dd>/u);
  assert.match(html, /预计投入<\/dt><dd>32 小时<\/dd>/u);
  assert.match(html, /已确认实际工时<\/dt><dd>5\.5 人时<\/dd>/u);
  for (const value of ['工作日期', '填报人', '实际投入', '已提交', '陈昱', '2.5 人时', '1 人日']) assert.ok(html.includes(value));
  for (const item of [archived, deleted, unrelated]) assert.ok(!html.includes(item.data.nameZh));

  const clicked = [];
  const tree = BusinessDetail({ record: task, records, catalog, user, open: id => clicked.push(id) });
  findInTree(tree, node => node.type === 'button' && node.props?.children?.[0] === confirmed.data.nameZh).props.onClick();
  assert.deepEqual(clicked, [confirmed.id]);
  assert.equal(html.split(confirmed.data.nameZh).length - 1, 1);

  const withPlan = effortUnit => ({ ...task, data: { ...task.data, effortValue: 8, effortUnit } });
  assert.match(render(withPlan('person-hour'), records), /预计投入<\/dt><dd>8 人时<\/dd>/u);
  assert.match(render(withPlan('person-day'), records), /预计投入<\/dt><dd>8 人日<\/dd>/u);
  assert.match(render(withPlan('day'), records), /预计投入<\/dt><dd>8 day<\/dd>/u);
  const empty = render(task, records.filter(item => item.type !== 'WorkLog'));
  assert.match(empty, /已确认实际工时<\/dt><dd>0 人时<\/dd>/u);
  assert.match(empty, /尚无日报/u);
});

test('巡检发现可回查原巡检、整改任务、提交成果以及关闭复核证据', () => {
  const records = seed();
  const inspection = records.find(item => item.type === 'Inspection');
  const task = records.find(item => item.id === 'TASK-032');
  const started = runAction(records, inspection.id, 'inspection.finish', {
    finding: '签收回执需要补齐', affectedId: 'PRJ-A', evidence: '签收信息仍待核对。',
  }, user);
  const findingId = started.details.findingId;
  const startedTask = started.records.find(item => item.id === task.id);
  linkInspectionRectification(started.records, findingId, startedTask, user);
  const submitted = runAction(started.records, task.id, 'task.complete', { evidence: '补齐签收日期及签收人，复验可打开。' },
    { role: 'member', personId: 'PERSON-CHEN' }).records;
  const accepted = runAction(submitted, task.id, 'task.accept', { reason: '确认整改及复验成果。' }, user).records;
  const closed = runAction(accepted, findingId, 'issue.close', { evidence: '复核通过，关闭本次发现。' }, user).records;
  const finding = closed.find(item => item.id === findingId);
  const detail = buildBusinessDetail(finding, closed, catalog, user);
  assert.deepEqual(detail.rectification.map(([label, items]) => [label, items.map(item => item.id)]), [
    ['原巡检', [inspection.id]], ['原巡检证据', [finding.data.supportedBy[0]]], ['整改任务', [task.id]],
    ['整改与复验证据', closed.find(item => item.id === task.id).data.produces], ['关闭复核证据', [finding.data.supportedBy[1]]],
  ]);
  const html = render(finding, closed);
  for (const text of ['整改与复验', '整改与复验证据', '关闭复核证据', '复核问题关闭 · 1.0', '已完成']) assert.ok(html.includes(text), text);
});

test('项目、产品和版本详情的新建关联使用真实本体字段', () => {
  const records = seed();
  const project = buildBusinessDetail(records.find(record => record.id === 'PRJ-A'), records, catalog, user);
  assert.equal(project.sections.find(section => section.id === 'tasks').initialData.taskInProject, 'PRJ-A');
  assert.ok([].concat(project.sections.find(section => section.id === 'milestones').initialData.milestoneOf).includes('PRJ-A'));
  for (const id of ['risks', 'issues']) assert.deepEqual(project.sections.find(section => section.id === id).initialData.affects, ['PRJ-A']);
  const product = buildBusinessDetail(records.find(record => record.id === 'PRODUCT-RD'), records, catalog, user);
  assert.equal(product.sections.find(section => section.id === 'versions').initialData.versionOf, 'PRODUCT-RD');
  const version = buildBusinessDetail(records.find(record => record.id === 'VER-012'), records, catalog, user);
  assert.deepEqual(version.sections.find(section => section.id === 'plans').initialData.targetsVersion, ['VER-012']);
  assert.deepEqual(version.sections.find(section => section.id === 'baselines').initialData.baselineFor, ['VER-012']);
  for (const detail of [project, product, version]) for (const section of detail.sections.filter(section => section.createType)) for (const key of Object.keys(section.initialData)) assert.ok(catalog.schema.$defs[section.createType].properties[key], `${section.createType}.${key}必须属于模型`);
});

test('需求和拟纳入版本都能打开同一份版本范围规划', () => {
  const records = seed();
  const requirement = records.find(record => record.id === 'REQ-017');
  const target = structuredClone(records.find(record => record.id === 'VER-012'));
  target.id = 'VER-NEXT';
  target.data.entityId = target.id;
  const plan = { id: 'PLAN-VERSION-SCOPE', type: 'ProductPlan', frozen: true, data: { nameZh: '补齐报表导出范围', plansFor: target.id, aboutEntity: [requirement.id, 'REV-017-2'] } };
  records.push(target, plan, { ...plan, id: 'PLAN-ARCHIVED', archived: true });

  for (const record of [requirement, target]) {
    const section = buildBusinessDetail(record, records, catalog, user).sections.find(item => item.id === 'version-plans');
    assert.deepEqual(section.rows.map(item => item.id), [plan.id]);
    assert.match(render(record, records), /补齐报表导出范围/);
  }
  assert.ok(!buildBusinessDetail(requirement, records, catalog, user).sections.find(item => item.id === 'versions').rows.some(item => item.id === target.id));
});

test('冻结及无编辑权限的对象不显示编辑或新增入口，角色不匹配的办理不展示', () => {
  const records = seed().map(record => ({ ...record, canEdit: false }));
  const requirement = records.find(record => record.id === 'REQ-017'); requirement.frozen = true;
  const html = render(requirement, records, { user: { role: 'viewer' }, actions: [{ id: 'approve', label: '批准需求', roles: ['manager'], enabled: false }] });
  assert.ok(!html.includes('data-create-related'));
  assert.ok(!html.includes('编辑当前业务信息'));
  assert.ok(!html.includes('批准需求'));
  assert.ok(html.includes('内容已冻结'));
});

test('全量业务类型详情可渲染，包含禁用动作原因和有序业务字段', () => {
  const records = seed();
  for (const type of Object.keys(catalog.classes)) {
    const record = records.find(record => record.type === type);
    const html = render(record, records);
    assert.ok(html.includes('business-detail'), `${type}详情渲染失败`);
    assert.ok(!html.includes('undefined'), `${type}存在未定义文本`);
  }
  const version = records.find(record => record.id === 'VER-012');
  const html = render(version, records, { actions: [{ id: 'version.review', label: '提交发布评审', enabled: false, reason: '当前测试证据尚未齐备', roles: ['manager'] }] });
  assert.match(html, /当前测试证据尚未齐备/);
  assert.match(html, /data-action="version.review" disabled/);
});

function findInTree(node, predicate) {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) {
    const result = findInTree(child, predicate);
    if (result) return result;
  }
}

test('新增关联和办理按钮传递业务对象及预填上下文', () => {
  const records = seed(); const calls = [];
  const product = records.find(record => record.id === 'PRODUCT-RD');
  const base = { records, catalog, user, open() {}, edit() {}, create: (...args) => calls.push(args), runAction: (...args) => calls.push(args) };
  const tree = BusinessDetail({ ...base, record: product });
  findInTree(tree, node => node.props?.['data-create-related'] === 'ProductVersion').props.onClick();
  assert.equal(calls[0][0], 'ProductVersion'); assert.equal(calls[0][1].versionOf, product.id);
  const testCase = records.find(record => record.id === 'CASE-017-2');
  const action = { id: 'test.execute', label: '登记测试执行', enabled: true, roles: ['manager'], fields: ['planId', 'versionId', 'environmentId'].map(key => ({ key, type: 'reference' })) };
  const testTree = BusinessDetail({ ...base, record: testCase, actions: [action] });
  findInTree(testTree, node => node.props?.['data-action'] === 'test.execute').props.onClick();
  assert.equal(calls[1][0], action);
  assert.deepEqual(calls[1][1], { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT' });
});
