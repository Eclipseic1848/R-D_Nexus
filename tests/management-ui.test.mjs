import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { catalog } from '../server/catalog.mjs';
import { seedRecords } from '../server/seed.mjs';

test('管理列表按业务分类创建，删除记录仅在回收站可恢复', async () => {
  const built = await build({ entryPoints: ['src/ManagementWorkspace.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'], loader: { '.css': 'empty' } });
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
  const work = render('work');
  assert.match(work, /<th>工作日期<\/th>/);
  const workLogRow = work.match(/<tr data-record-id="LOG-CHEN-1110">.*?<\/tr>/)?.[0] || '';
  assert.match(workLogRow, /<span>2026-11-10<\/span>/);
  const recycle = render('recycle');
  assert.ok(recycle.includes('已删除的需求') && recycle.includes('恢复'));
  assert.ok(!recycle.includes('data-create-type'));
  const viewer = render('D02', { state: { user: { role: 'viewer' }, createTypes: [] }, records: records.map(r => ({ ...r, canEdit: false, canDelete: false })) });
  assert.ok(!viewer.includes('data-create-type') && !viewer.includes('>编辑<') && !viewer.includes('>删除<'));
});
