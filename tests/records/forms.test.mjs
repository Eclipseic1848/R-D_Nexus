import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createRequire } from 'node:module';
import { catalog } from '../../server/ontology/catalog.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { workflowCatalog } from '../../server/workflows/workflows.mjs';
import { formProfiles } from '../../src/management/management.js';

test('全部160类档案与全部流程表单可渲染，关系和必填输入可维护', async () => {
  const built = await build({ entryPoints: ['src/records/RecordForm.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'] });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
  const { RecordForm, ActionForm, Field } = module.exports;
  const records = seedRecords();
  for (const type of Object.keys(catalog.classes)) {
    const html = renderToString(createElement(RecordForm, { catalog, records, initialType: type, save() {} }));
    assert.ok(html.includes(`保存${formProfiles[type]?.label || catalog.classes[type].name}`), `${type}缺少对应业务保存入口`);
    for (const field of catalog.schema.$defs[type].required.filter(key => !['entityId', 'isSynthetic', 'currentStatus'].includes(key))) {
      const generated = type === 'ValueCalculation' && ['inputBindings', 'calculationStatus'].includes(field);
      if (generated) assert.ok(!html.includes(`name="${field}"`), `${type}不应手填测算生成的${field}`);
      else assert.ok(html.includes(`name="${field}"`), `${type}缺少必填${field}`);
    }
  }
  const sourceProps = { catalog, records, initialType: 'Requirement', initialData: { sourcedFrom: ['SRC-RD-001'] }, save() {} };
  assert.match(renderToString(createElement(RecordForm, sourceProps)), /name="sourcedFrom"/u);
  assert.doesNotMatch(renderToString(createElement(RecordForm, { ...sourceProps, workDatabase: true })), /name="sourcedFrom"/u);
  const dateTime = renderToString(createElement(Field, {
    name: 'recordedAt', spec: catalog.schema.$defs.WorkLog.properties.recordedAt, value: '2026-11-17T16:05:06.007Z',
    definition: { name: '登记时间' }, records, catalog, onChange() {},
  }));
  assert.match(dateTime, /type="datetime-local"/);
  assert.match(dateTime, /value="2026-11-18T00:05:06\.007"/);
  assert.doesNotMatch(dateTime, /时区|\+08:00/);
  for (const action of workflowCatalog) {
    const html = renderToString(createElement(ActionForm, { action, catalog, records, save() {} }));
    assert.ok(html.includes(`data-submit-action="${action.id}"`), `${action.id}缺少确认入口`);
  }
});
