import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { catalog } from '../../server/ontology/catalog.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

const bundled = await build({
  stdin: { contents: 'export { DomainInsights } from "./src/records/DomainInsights.jsx"; export { BusinessDetail } from "./src/records/BusinessDetail.jsx"; export { Badge } from "./src/components/Badge.jsx";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'], loader: { '.css': 'empty' },
});
const module = { exports: {} };
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { DomainInsights, BusinessDetail, Badge } = module.exports;
const record = (id, type, nameZh, fields = {}) => ({ id, type, data: { nameZh, ...fields } });
const stats = (route, current, records) => renderToString(createElement(DomainInsights, {
  route, record: current, records, catalog, open() {}, status: () => '待处理',
}));

test('不同测试计划详情显示本计划用例，项目详情仅显示本项目任务', () => {
  const empty = record('PLAN-EMPTY', 'TestPlan', '暂未安排用例');
  const planned = record('PLAN-READY', 'TestPlan', '有用例的计划', { planCase: ['CASE-READY'] });
  const testCase = record('CASE-READY', 'TestCase', '名称可核对的用例');
  const testRecords = [planned, empty, testCase];
  assert.match(stats('D05', empty, testRecords), /计划用例<\/span><b>0<\/b>/);
  assert.doesNotMatch(stats('D05', empty, testRecords), /名称可核对的用例|有用例的计划/);
  assert.match(stats('D05', planned, testRecords), /计划用例<\/span><b>1<\/b>[\s\S]*名称可核对的用例/);
  assert.match(stats('D05', null, testRecords), /有用例的计划[\s\S]*暂未安排用例/);

  const first = record('A', 'Project', '研发项目一');
  const second = record('B', 'POCProject', '研发项目二');
  const projectRecords = [first, second, record('T-1', 'Task', '本项目唯一任务', { taskInProject: first.id }),
    record('T-2', 'DeploymentActivity', '另一个项目唯一部署', { taskInProject: second.id })];
  assert.match(stats('D04', first, projectRecords), /本项目唯一任务/);
  assert.doesNotMatch(stats('D04', first, projectRecords), /另一个项目唯一部署/);
  assert.match(stats('D04', second, projectRecords), /另一个项目唯一部署/);
  assert.doesNotMatch(stats('D04', second, projectRecords), /本项目唯一任务/);
  assert.match(stats('D04', null, projectRecords), /本项目唯一任务[\s\S]*另一个项目唯一部署/);
});

test('需求详情关联任务和业务列表对四种状态使用相同标签', () => {
  const records = seedRecords();
  const requirement = records.find(item => item.id === 'REQ-017');
  for (const [index, label, tone] of [[1, '待验收', 'amber'], [2, '已验收', 'green'], [3, '受阻', 'red'], [4, '已通过', 'green']]) {
    const id = `S-${index}`;
    records.push(record(id, 'ControlledConcept', label), record(`D-${index}`, 'Task', `状态任务${index}`, {
      addressesRequirement: [requirement.id], currentStatus: id,
    }));
    const listLabel = renderToString(createElement(Badge, {}, label));
    const detail = renderToString(createElement(BusinessDetail, {
      record: requirement, records, catalog, user: { role: 'manager' }, actions: [], open() {}, edit() {}, create() {},
    }));
    assert.equal(listLabel, `<span class="badge ${tone}">${label}</span>`);
    assert.ok(detail.includes(listLabel));
  }
});
