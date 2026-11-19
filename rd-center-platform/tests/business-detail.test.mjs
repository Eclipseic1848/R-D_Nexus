import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createRequire } from 'node:module';
import { catalog } from '../server/catalog.mjs';
import { seedRecords } from '../server/seed.mjs';

const built = await build({ entryPoints: ['src/BusinessDetail.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'], loader: { '.css': 'empty' } });
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { BusinessDetail, buildBusinessDetail, businessInitialData } = module.exports;
const user = { role: 'manager', personId: 'PERSON-MANAGER' };
const seed = () => seedRecords().map(record => ({ ...record, canEdit: true }));
const render = (record, records, extra = {}) => renderToString(createElement(BusinessDetail, { record, records, catalog, user, open() {}, create() {}, edit() {}, runAction() {}, actions: [], ...extra }));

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

test('新增关联和办理按钮传递业务对象及预填上下文', () => {
  const records = seed(); const calls = [];
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat(Infinity)) { const result = find(child, predicate); if (result) return result; }
  };
  const product = records.find(record => record.id === 'PRODUCT-RD');
  const base = { records, catalog, user, open() {}, edit() {}, create: (...args) => calls.push(args), runAction: (...args) => calls.push(args) };
  const tree = BusinessDetail({ ...base, record: product });
  find(tree, node => node.props?.['data-create-related'] === 'ProductVersion').props.onClick();
  assert.equal(calls[0][0], 'ProductVersion'); assert.equal(calls[0][1].versionOf, product.id);
  const testCase = records.find(record => record.id === 'CASE-017-2');
  const action = { id: 'test.execute', label: '登记测试执行', enabled: true, roles: ['manager'], fields: ['planId', 'versionId', 'environmentId'].map(key => ({ key, type: 'reference' })) };
  const testTree = BusinessDetail({ ...base, record: testCase, actions: [action] });
  find(testTree, node => node.props?.['data-action'] === 'test.execute').props.onClick();
  assert.equal(calls[1][0], action);
  assert.deepEqual(calls[1][1], { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT' });
});
