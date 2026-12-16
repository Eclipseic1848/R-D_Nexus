import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { catalog } from '../../server/ontology/catalog.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { businessModules, formProfiles, homeRouteFor } from '../../src/management/management.js';

const records = seedRecords();
const built = await build({ entryPoints: ['src/records/RecordForm.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'] });
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { RecordForm, ActionForm, Field } = module.exports;
const renderForm = (type, props = {}) => renderToStaticMarkup(createElement(RecordForm, { catalog, records, initialType: type, lockType: true, save() {}, ...props }));

test('11个业务模块覆盖全部160类，每个创建类型和表单字段均来自原规范', () => {
  assert.equal(Object.keys(businessModules).length, 11);
  const reached = new Set();
  for (const [id, module] of Object.entries(businessModules)) {
    assert.ok(module.tabs.length > 0);
    assert.equal(new Set(module.tabs.map(tab => tab.id)).size, module.tabs.length, `${id}分类标识重复`);
    for (const tab of module.tabs) {
      assert.ok(tab.types.includes(tab.createType), `${id}/${tab.id}创建类型不属于该分类`);
      assert.ok(formProfiles[tab.createType], `${tab.createType}缺少业务表单`);
      for (const type of tab.types) {
        assert.ok(catalog.classes[type], `${id}/${tab.id}包含未知类型${type}`);
        reached.add(type);
      }
      for (const field of tab.columns) assert.ok(tab.types.some(type => catalog.schema.$defs[type].properties[field]), `${id}/${tab.id}列${field}不属于本分类`);
    }
  }
  assert.deepEqual([...reached].sort(), Object.keys(catalog.classes).sort());
  for (const group of catalog.groups) for (const type of group.members) assert.ok(businessModules[group.id].tabs.some(tab => tab.types.includes(type)), `${type}未在原业务领域提供入口`);
  for (const [type, profile] of Object.entries(formProfiles)) {
    for (const field of [...profile.fields, ...Object.keys(profile.defaults || {})]) assert.ok(catalog.schema.$defs[type].properties[field], `${type}的${field}不是有效字段`);
  }
});

test('需求、项目、产品默认进入专用业务列表，对象归属保持原领域', () => {
  assert.equal(businessModules.D02.tabs[0].createType, 'Requirement');
  assert.equal(businessModules.D04.tabs[0].createType, 'Project');
  assert.equal(businessModules.D03.tabs[0].createType, 'Product');
  for (const group of catalog.groups) for (const type of group.members) assert.equal(homeRouteFor(type, catalog), group.id);
  assert.equal(homeRouteFor('Entity', catalog), 'D11');
  assert.equal(homeRouteFor('Unknown', catalog), 'D11');
});

test('核心新建表单锁定业务类型，字段与分组按业务区分，高级字段默认收起', () => {
  const scenarios = [
    ['Requirement', '需求内容', '验收标准草案', 'acceptanceCriteria'],
    ['Project', '项目计划', '项目目标与范围', 'supportsProduct'],
    ['Product', '产品能力', '定位与业务价值', 'inProductLine'],
    ['ProductVersion', '版本安排', '计划发布日期', 'versionOf'],
    ['Task', '分派与计划', '执行人', 'taskInProject'],
    ['WorkLog', '进展与工时', '实际投入', 'workFor'],
    ['TestPlan', '开始和完成条件', '测试范围', 'testScope'],
  ];
  for (const [type, section, label, field] of scenarios) {
    const html = renderForm(type);
    assert.ok(html.includes(`<legend>${section}</legend>`), `${type}缺业务分组`);
    assert.ok(html.includes(label) && html.includes(`name="${field}"`));
    assert.ok(!html.includes('aria-label="业务类型"'), `${type}仍显示全类型选择器`);
    assert.ok(!html.includes('name="businessCode"'), `${type}未收起高级字段`);
    assert.ok(html.includes('高级字段') && html.includes('aria-expanded="false"'));
    assert.ok(html.includes(`保存${formProfiles[type].label}`));
  }
  assert.ok(renderForm('Requirement', { lockType: false }).includes('aria-label="业务类型"'));
  const requirement = renderForm('Requirement');
  assert.ok(requirement.includes('建立初始修订') && requirement.includes('正式评审和测试引用需求修订'));
  assert.ok(!requirement.includes('name="supportsProduct"'));
});

test('上下文关联与经办人必填字段直接展示，已填高级数据有提示，测算结果由业务动作维护', () => {
  const task = renderForm('Task', { initialData: { taskInProject: 'PRJ-A', supportedBy: ['DOC-012-2'] } });
  assert.match(task, /<option value="PRJ-A" selected="">/);
  assert.ok(task.includes('name="supportedBy"'));
  const record = { id: 'REQ-EDIT', type: 'Requirement', data: { nameZh: '维护需求', businessCode: 'BUS-001', description: '保留描述' } };
  assert.ok(renderForm('Requirement', { record }).includes('已填写1项'));
  for (const type of Object.keys(catalog.classes)) {
    const html = renderForm(type);
    for (const field of catalog.schema.$defs[type].required.filter(key => !['entityId', 'isSynthetic', 'currentStatus'].includes(key))) {
      const generated = type === 'ValueCalculation' && ['inputBindings', 'calculationStatus'].includes(field);
      assert.equal(html.includes(`name="${field}"`), !generated, `${type}必填字段${field}的录入方式错误`);
    }
  }
  const calculation = records.find(item => item.type === 'ValueCalculation');
  const editing = renderForm('ValueCalculation', { record: calculation });
  assert.match(editing, /name="currency"/);
  assert.doesNotMatch(editing, /name="(?:inputBindings|calculationStatus|calculatedSaving)"/);
});

test('关系选择排除删除和归档对象，动作默认关联与数字0保持原值', () => {
  const list = [
    { id: 'ACTIVE', type: 'Project', data: { nameZh: '有效项目' } },
    { id: 'DELETED', type: 'Project', deleted: true, data: { nameZh: '删除项目' } },
    { id: 'ARCHIVED', type: 'Project', archived: true, data: { nameZh: '归档项目' } },
  ];
  const field = renderToStaticMarkup(createElement(Field, { name: 'taskInProject', relation: { to: ['Project'] }, records: list, catalog, onChange() {} }));
  assert.ok(field.includes('ACTIVE') && !field.includes('DELETED') && !field.includes('ARCHIVED'));
  const action = { id: 'context-check', label: '登记工作', fields: [{ key: 'projectId', label: '所属项目', type: 'reference', targetType: 'Project', required: true }, { key: 'effort', label: '工时', type: 'number', default: 8 }, { key: 'materialIds', label: '材料版本', multiple: true }] };
  const html = renderToStaticMarkup(createElement(ActionForm, { action, catalog, records, initialInput: { projectId: 'PRJ-A', effort: 0, materialIds: ['DOC-012-2'] }, save() {} }));
  assert.match(html, /<option value="PRJ-A" selected="">/);
  assert.match(html, /name="effort"[^>]*value="0"/);
  assert.match(html, /name="materialIds"[^>]*checked=""[^>]*value="DOC-012-2"/);
  assert.ok(html.includes('搜索本次材料版本') && html.includes('已选 1 项') && html.includes('aria-label="移除'));
});
