import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { catalog } from '../../server/ontology/catalog.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

test('管理列表按业务分类创建，删除记录仅在回收站可恢复', async () => {
  const built = await build({ entryPoints: ['src/management/ManagementWorkspace.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'], loader: { '.css': 'empty' } });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
  const { ManagementWorkspace } = module.exports;
  const records = seedRecords().map(r => ({ ...r, canEdit: true, canDelete: !r.frozen }));
  records.push({ id: 'deleted-requirement', type: 'Requirement', data: { nameZh: '已删除的需求' }, deleted: true, canRestore: true, version: 2 });
  const state = { user: { role: 'manager' }, createTypes: ['Requirement', 'Project', 'Product', 'ProductVersion', 'Task', 'WorkLog'] };
  const render = (route, options = {}) => renderToStaticMarkup(createElement(ManagementWorkspace, { route, catalog, records, state, status: () => '草稿', ...options }));
  for (const [route, type, label] of [['D02', 'Requirement', '新建需求'], ['D04', 'Project', '新建项目'], ['D03', 'Product', '新建产品'], ['D03/versions', 'ProductVersion', '新建产品版本'], ['D04/tasks', 'Task', '新建任务'], ['work', 'WorkLog', '填写日报']]) {
    const html = render(route);
    assert.ok(html.includes(`data-create-type="${type}"`), `${route}新增入口错误`);
    assert.ok(html.includes(label), `${route}业务名称错误`);
    assert.ok(!html.includes('新建档案'));
    assert.ok(!html.includes('已删除的需求'));
  }
  const people = render('D01/people', { records: [
    { id: 'person-roster', type: 'Person', data: { nameZh: '导入的人员' } },
    { id: 'person-created', type: 'Person', data: { nameZh: '新建的人员', currentStatus: 'STATUS-DRAFT' } },
  ] });
  assert.match(people, /导入的人员[\s\S]*新建的人员/u);
  assert.match(people, /<th[^>]*>负责人<\/th>/);
  assert.doesNotMatch(people, /<th>状态<\/th>|状态筛选|草稿/);
  assert.match(render('D04/projects'), /<th>状态<\/th>[\s\S]*草稿/u);
  const funding = render('D08/funding', { params: new URLSearchParams({ sort: 'end' }), records: [
    { id: 'later', type: 'FundingProgram', data: { nameZh: '下一批申报', programDeadline: '2026-12-15', plannedEnd: '2027-01-01' } },
    { id: 'undated', type: 'FundingProgram', data: { nameZh: '尚待通知', plannedEnd: '2026-11-01' } },
    { id: 'funding', type: 'FundingProgram', data: { nameZh: '专项申报', programDeadline: '2026-12-01', plannedEnd: '2027-03-01' } },
  ] });
  assert.match(funding, /<th[^>]*>申报截止日期<\/th>/u);
  assert.match(funding, /<option value="end"[^>]*>申报截止日期<\/option>/u);
  assert.match(funding, /data-record-id="funding"[\s\S]*data-record-id="later"[\s\S]*data-record-id="undated"/u);
  assert.match(funding, /2026-12-01/u);
  assert.doesNotMatch(funding, /2027-03-01/u);
  const tabs = render('D04/tasks');
  const selected = /<button[^>]*id="([^"]+)"[^>]*aria-selected="true"[^>]*aria-controls="([^"]+)"/.exec(tabs);
  assert.ok(selected);
  assert.ok(tabs.includes('id="' + selected[2] + '" aria-labelledby="' + selected[1] + '"'));

  const work = render('work');
  assert.match(work, /<th[^>]*>工作日期<\/th>/);
  assert.match(work, /帮我填日报/);
  assert.match(render('D01/worklogs'), /帮我填日报/);
  assert.doesNotMatch(render('work', { state: { user: { role: 'viewer' }, createTypes: [] } }), /帮我填日报|填写日报/);
  const workLogRow = work.match(/<tr data-record-id="LOG-CHEN-1110">.*?<\/tr>/)?.[0] || '';
  assert.match(workLogRow, /<span>2026-11-10<\/span>/);
  const recycle = render('recycle');
  assert.ok(recycle.includes('已删除的需求') && recycle.includes('恢复'));
  assert.ok(!recycle.includes('data-create-type'));
  const viewer = render('D02', { state: { user: { role: 'viewer' }, createTypes: [] }, records: records.map(r => ({ ...r, canEdit: false, canDelete: false })) });
  assert.ok(!viewer.includes('data-create-type') && !viewer.includes('>编辑<') && !viewer.includes('>删除<'));

  const finding = records.find(r => r.type === 'InspectionFinding');
  const delivery = records.find(r => r.type === 'DeliveryBatch');
  const value = records.find(r => r.type === 'ValueCalculation');
  const procurement = records.find(r => r.type === 'ProcurementOrder');
  const application = records.find(r => r.type === 'ApplicationCase');
  const scoped = { ...state, versionPlanningRequirementIds: ['REQ-017'], projectPlanningRequirementIds: ['REQ-017'],
    workReportTaskIds: ['TASK-031'], testDesignRevisionIds: ['REV-017-2'], inspectionRectificationFindingIds: [finding.id],
    costCheckContextIds: ['PRJ-A'], valueMeasurementIds: [value.id], staffingTaskIds: ['TASK-031'],
    resourceSchedulingIds: ['REC-EQUIPMENT-001', 'ENV-UAT', 'REC-RESOURCE-ALLOCATION-001'],
    procurementPreparationIds: [procurement.id], applicationPreparationIds: [application.id] };
  const pool = render('D02', { state: scoped });
  assert.match(pool, /开始分析新需求/);
  assert.match(pool, /整理需求草稿/);
  assert.doesNotMatch(viewer, /整理需求草稿/);
  assert.doesNotMatch(render('D02/changes', { state: scoped }), /开始分析新需求|整理需求草稿/);
  for (const [route, id, label] of [
    ['D02', 'REQ-017', '规划产品版本'], ['D02', 'REQ-017', '查看需求关联'], ['D03/version-scope', 'REQ-017', '规划产品版本'],
    ['D04/project-plans', 'REQ-017', '拟订项目计划'], ['D04/projects', 'PRJ-A', '编排项目任务'],
    ['D04/projects', 'PRJ-A', '核对项目风险'], ['D04/projects', 'PRJ-A', '核对投入成本'],
    ['D03/versions', 'VER-012', '检查发布准备'], ['D05/test-design', 'REV-017-2', '拟订测试用例'],
    ['D05/inspections', finding.id, '拟订整改与复验'], ['D04/deliverables', delivery.id, '核对交付验收'],
    ['work/tasks', 'TASK-031', '帮我填日报'], ['D09/value', value.id, '测算研发价值'], ['D04/tasks', 'TASK-031', '匹配人员与排期'],
    ['D06/resources', 'REC-EQUIPMENT-001', '核对可用时段'], ['D06/resources', 'ENV-UAT', '核对可用时段'],
    ['D06/reservations', 'REC-RESOURCE-ALLOCATION-001', '核对可用时段'],
    ['D06/procurement', procurement.id, '准备采购申请'],
    ['D07/applications', application.id, '核对申报材料'],
  ]) {
    const html = render(route, { state: scoped });
    const row = html.split(`data-record-id="${id}"`)[1]?.split('</tr>')[0];
    assert.ok(row?.includes(label), `${route} 缺少 ${label}`);
  }
  const workHistory = { ...scoped, workReportTaskIds: [], dailyHistoryIds: ['TASK-031'] };
  assert.match(render('D04/tasks', { state: workHistory }), /查看日报整理记录/);
  assert.doesNotMatch(render('work/tasks', { state: workHistory }), /data-record-id=/);
  assert.match(render('work', { state: { ...state, user: { role: 'member', personId: 'PERSON-CHEN' } } }), /补写当天日报/);
  const rectificationHistory = { ...scoped, inspectionRectificationFindingIds: [], inspectionRectificationHistoryIds: [finding.id] };
  assert.match(render('D05/inspections', { state: rectificationHistory }), /查看整改记录/u);
  assert.doesNotMatch(render('D05/inspections', { state: rectificationHistory }), /拟订整改与复验/u);
  assert.doesNotMatch(render('D05/inspections', { state }), /查看整改记录/u);
  assert.doesNotMatch(render('work/tasks', { state }), /data-record-id=|data-create-type=/);
  assert.doesNotMatch(render('D09/value', { state }), /测算研发价值/);
  for (const route of ['D01/allocations', 'work/allocations']) {
    assert.match(render(route, { state: scoped }), /匹配人员与排期/);
    assert.doesNotMatch(render(route, { state: { ...state, user: { role: 'viewer' } } }), /匹配人员与排期/);
  }
  assert.doesNotMatch(render('D01/capabilities', { state: scoped }), /匹配人员与排期/);
  for (const route of ['D06/resources', 'D06/reservations']) {
    assert.match(render(route), /核对可用时段/);
    assert.doesNotMatch(render(route, { state: { ...state, user: { role: 'viewer' } } }), /核对可用时段/);
  }
  assert.doesNotMatch(render('D06/procurement', { state: scoped }), /核对可用时段/);
  const procurementUser = { ...state, user: { role: 'member' }, createTypes: ['ProcurementOrder'] };
  assert.match(render('D06/procurement', { state: procurementUser }), /采购申请与订单[\s\S]*准备采购申请/u);
  assert.doesNotMatch(render('D06/materials', { state: procurementUser }), /准备采购申请/u);
  assert.doesNotMatch(render('D06/procurement', { state: { ...state, user: { role: 'viewer' }, createTypes: [] } }), /准备采购申请/u);
  assert.doesNotMatch(render('D07/filings', { state: scoped }), /核对申报材料/u);
  assert.doesNotMatch(render('D07/applications', { state }), /核对申报材料/u);
  for (const [tab, recordType] of [['documents', 'Document'], ['knowledge', 'LessonLearned'], ['intellectual-property', 'ResearchPaper']]) {
    const knowledgeRecord = records.find(item => item.type === recordType);
    const html = render('D07/' + tab, { records: [knowledgeRecord], state: { user: { role: 'viewer' }, createTypes: [] } });
    assert.match(html.split('<div class="management-filters">')[0], /查研发知识/u);
    const row = html.split('data-record-id="' + knowledgeRecord.id + '"')[1].split('</tr>')[0];
    assert.equal(row.includes('查研发知识'), recordType !== 'Document');
  }
  assert.doesNotMatch(render('D07/applications'), /查研发知识/u);
  for (const [domain, listTabs, action] of [
    ['D09', ['budgets', 'costs', 'allocations'], '查询期间成本'],
    ['D10', ['objectives', 'key-results', 'metrics', 'observations'], '查看本月经营简报'],
  ]) {
    for (const tab of listTabs) assert.ok(render(domain + '/' + tab).split('<div class="management-filters">')[0].includes(action));
  }
  const budget = records.find(row => row.type === 'Budget');
  const budgetQuery = visible => render('D09/budgets', { records: [budget], state: { ...state, records: visible } })
    .split('data-record-id="' + budget.id + '"')[1].split('</tr>')[0].includes('查询期间成本');
  assert.ok(budgetQuery(records));
  assert.equal(budgetQuery([budget]), false);
  for (const [route, type, action] of [['D08/quotes', 'Quote', '核对合同与报价'], ['D08/contracts', 'Contract', '核对合同与报价'], ['D07/applications', 'ApplicationCase', '查看申报期限']]) {
    const target = records.find(item => item.type === type);
    const html = render(route, { records: [target], state: { user: { role: 'viewer' }, createTypes: [] } });
    assert.ok(html.split('<div class="management-filters">')[0].includes(action));
    assert.ok(html.split('data-record-id="' + target.id + '"')[1].split('</tr>')[0].includes(action));
  }
  const indicators = [['objectives', 'Objective'], ['key-results', 'KeyResult'], ['metrics', 'MetricDefinition'], ['observations', 'MetricObservation']]
    .map(([tab, type]) => [tab, records.find(record => record.type === type).id]);
  const indicatorUser = { user: { role: 'viewer' }, createTypes: [], indicatorInquiryIds: indicators.map(([, id]) => id) };
  for (const [tab, id] of indicators) {
    const html = render(`D10/${tab}`, { state: indicatorUser });
    const row = html.split(`data-record-id="${id}"`)[1]?.split('</tr>')[0];
    assert.match(html.split('<div class="management-filters">')[0], /经营问数/u);
    assert.match(row, /经营问数/u);
  }
  Object.assign(records.find(record => record.type === 'MetricObservation').data, { numericValue: 0.6, unitCode: 'ratio' });
  assert.match(render('D10/observations', { state: indicatorUser }), /<span>60%<\/span>/u);
  assert.doesNotMatch(render('D10/rules', { state: indicatorUser }), /经营问数/u);
  const mapping = records.find(record => record.type === 'EntityReference');
  mapping.data.mappingStatus = 'Confirmed';
  const governanceUser = { ...state, governanceReviewIds: [mapping.id] };
  const sources = render('D11/sources', { state: governanceUser });
  assert.match(sources.split('<div class="management-filters">')[0], /核对治理影响/u);
  const mappingRow = sources.split(`data-record-id="${mapping.id}"`)[1]?.split('</tr>')[0];
  assert.match(mappingRow, /核对治理影响/u);
  assert.match(mappingRow, /已确认/u);
  assert.doesNotMatch(render('D11/authorizations', { state: governanceUser }), /核对治理影响/u);
});
