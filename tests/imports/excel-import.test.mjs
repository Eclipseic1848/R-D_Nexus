import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/index.mjs';

const password = randomBytes(18).toString('base64url');
async function running() {
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'rd.admin', name: '管理员' }, initialPassword: password });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  return { app, client };
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      // 生成 Excel 样例会阻塞本进程，避免复用这期间可能关闭的连接。
      const headers = { Connection: 'close', ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
      const response = await fetch(url + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return { status: response.status, body: await response.json() };
    };
  }
}
function workbook(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'rd-excel-'));
  const file = join(dir, '业务导入.xlsx');
  execFileSync('python', ['-X', 'utf8', '-c', `
import json, sys, openpyxl
from datetime import datetime
wb = openpyxl.Workbook()
ws = wb.active
for row in json.load(sys.stdin):
    ws.append([datetime.fromisoformat(cell["excelDate"]) if isinstance(cell, dict) else cell for cell in row])
wb.save(sys.argv[1])
`, file], { input: JSON.stringify(rows) });
  const bytes = readFileSync(file);
  rmSync(dir, { recursive: true, force: true });
  return bytes.toString('base64');
}

test('Excel 按表头转换为业务记录并可继续预检导入', async () => {
  const { app, client } = await running();
  try {
    const admin = client();
    assert.equal((await admin('/api/login', 'POST', { username: 'rd.admin', password })).status, 200);
    const content = workbook([
      ['编号', '业务类型', '名称', '说明'],
      ['ENTITY-X1', 'Entity', 'Excel 导入记录', '来自 Excel 的说明'],
    ]);
    const converted = await admin('/api/import/excel', 'POST', { name: '业务导入.xlsx', content, type: 'Entity' });
    assert.equal(converted.status, 200, JSON.stringify(converted.body));
    assert.deepEqual(converted.body.records, [{
      id: 'ENTITY-X1', type: 'Entity', row: 2, data: { entityId: 'ENTITY-X1', nameZh: 'Excel 导入记录', description: '来自 Excel 的说明' },
    }]);
    const preview = await admin('/api/import/preview', 'POST', { records: converted.body.records, sourceName: '业务导入.xlsx' });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.valid, true);
    assert.equal(preview.body.added, 1);
  } finally { await app.close(); }
});

test('Excel 有未知列或不支持的业务类型时拒绝导入', async () => {
  const { app, client } = await running();
  try {
    const admin = client();
    await admin('/api/login', 'POST', { username: 'rd.admin', password });
    const unknown = workbook([['编号', '名称', '未知列'], ['ENTITY-X2', '记录', '值']]);
    const rejected = await admin('/api/import/excel', 'POST', { name: '业务导入.xlsx', content: unknown, type: 'Entity' });
    assert.equal(rejected.status, 422);
    assert.match(String(rejected.body.error), /无法识别的列/u);
    const badType = workbook([['编号', '业务类型', '名称'], ['ENTITY-X3', 'NotAThing', '记录']]);
    const typeError = await admin('/api/import/excel', 'POST', { name: '业务导入.xlsx', content: badType, type: 'Entity' });
    assert.equal(typeError.status, 422);
    assert.match(JSON.stringify(typeError.body), /无法识别的业务类型/u);
  } finally { await app.close(); }
});

test('Excel 按每行业务类型转换字段并通过预检', async () => {
  const { app, client } = await running();
  try {
    const admin = client();
    await admin('/api/login', 'POST', { username: 'rd.admin', password });
    const name = '工时和设备台账.xlsx';
    const content = workbook([
      ['编号', '业务类型', '名称', 'workAssignee', 'workFor', 'effortValue', 'effortUnit', '涉及对象', 'reportedDate', 'recordedAt', 'isComplete', 'gpuCount'],
      ['PERSON-X1', 'Person', '记录人'],
      ['ACTIVITY-X1', 'Activity', '内部支持'],
      [],
      ['000123', 'ComputeNode', '节点', null, null, null, null, null, null, null, null, 0],
      ['WORKLOG-X1', 'WorkLog', '实际工时', 'PERSON-X1', 'ACTIVITY-X1', '1.25', 'person-hour', 'PERSON-X1、ACTIVITY-X1\n000123', { excelDate: '2026-11-21' }, { excelDate: '2026-11-21T09:08:07' }, false],
      ['WORKLOG-X2', 'WorkLog', '零工时', 'PERSON-X1', 'ACTIVITY-X1', 0, 'person-hour', 'ACTIVITY-X1', '2026-11-21', '2026-11-21T01:08:07Z', '是'],
    ]);
    const converted = await admin('/api/import/excel', 'POST', { name, content, type: 'Entity' });
    assert.equal(converted.status, 200, JSON.stringify(converted.body));
    const [, , node, first, second] = converted.body.records;
    assert.equal(node.id, '000123');
    assert.equal(node.data.gpuCount, 0);
    assert.equal(first.data.effortValue, 1.25);
    assert.equal(first.data.isComplete, false);
    assert.deepEqual(first.data.aboutEntity, ['PERSON-X1', 'ACTIVITY-X1', '000123']);
    assert.equal(first.data.reportedDate, '2026-11-21');
    assert.equal(Date.parse(first.data.recordedAt), Date.parse('2026-11-21T01:08:07Z'));
    assert.equal(second.data.effortValue, 0);
    assert.equal(second.data.isComplete, true);
    assert.deepEqual(second.data.aboutEntity, ['ACTIVITY-X1']);
    assert.equal(second.data.recordedAt, '2026-11-21T01:08:07Z');
    const preview = await admin('/api/import/preview', 'POST', { records: converted.body.records, sourceName: name });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.valid, true, JSON.stringify(preview.body.errors));
    assert.equal(preview.body.added, 5);
    assert.deepEqual(preview.body.records.map(record => record.row), [2, 3, 5, 6, 7]);
    const imported = await admin('/api/import', 'POST', { records: preview.body.records, sourceName: name });
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    assert.deepEqual(imported.body.records.map(record => record.row), [2, 3, 5, 6, 7]);
    const saved = app.store.records();
    const importedIds = new Set(preview.body.records.map(record => record.id));
    const sources = saved.filter(record => record.type === 'SourceRecord' && importedIds.has(record.data.sourceKey));
    assert.deepEqual(new Set(sources.map(record => record.data.sourceKey)), importedIds);
    assert.ok(saved.every(record => !Object.hasOwn(record, 'row') && !Object.hasOwn(record.data, 'row')));
  } finally { await app.close(); }
});

test('Excel 通过类型转换后，业务规则报错仍指向原工作表行号', async () => {
  const { app, client } = await running();
  try {
    const admin = client();
    await admin('/api/login', 'POST', { username: 'rd.admin', password });
    const name = '任务.xlsx';
    const content = workbook([
      ['编号', '业务类型', '名称'],
      ['ENTITY-X1', 'Entity', '可导入记录'],
      [],
      ['TASK-X1', 'Task', '缺少所属项目'],
    ]);
    const converted = await admin('/api/import/excel', 'POST', { name, content, type: 'Entity' });
    assert.equal(converted.status, 200, JSON.stringify(converted.body));
    const preview = await admin('/api/import/preview', 'POST', { records: converted.body.records, sourceName: name });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.valid, false);
    assert.deepEqual(preview.body.errors.map(({ id, row }) => [id, row]), [['TASK-X1', 4]]);
    assert.deepEqual(preview.body.records.map(({ id, row }) => [id, row]), [['ENTITY-X1', 2]]);
    const rejected = await admin('/api/import', 'POST', { records: converted.body.records, sourceName: name });
    assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
    assert.deepEqual(rejected.body.details.map(({ id, row }) => [id, row]), [['TASK-X1', 4]]);
    const jsonRecords = converted.body.records.map(({ id, type, data }) => ({ id, type, data }));
    const jsonPreview = await admin('/api/import/preview', 'POST', { records: jsonRecords });
    assert.equal(jsonPreview.status, 200);
    assert.deepEqual(jsonPreview.body.errors.map(({ id, row }) => [id, row]), [['TASK-X1', 2]]);
    assert.equal(jsonPreview.body.records[0].row, undefined);
  } finally { await app.close(); }
});

test('Excel 类型转换失败时返回工作表实际行号与字段', async () => {
  const { app, client } = await running();
  try {
    const admin = client();
    await admin('/api/login', 'POST', { username: 'rd.admin', password });
    const content = workbook([
      [],
      ['编号', '业务类型', '名称', 'gpuCount', 'reportedDate', 'recordedAt', 'isComplete', '涉及对象'],
      [],
      ['NODE-X1', 'ComputeNode', '节点', '1.5', '2026-02-29'],
      ['WORKLOG-X1', 'WorkLog', '实际工时', null, null, '2026-11-21 25:00', '待核实', '[1]'],
    ]);
    const rejected = await admin('/api/import/excel', 'POST', { name: '工时和设备台账.xlsx', content, type: 'Entity' });
    assert.equal(rejected.status, 422);
    assert.deepEqual(rejected.body.details.map(({ row, field }) => [row, field]), [
      [4, 'gpuCount'], [4, 'reportedDate'], [5, 'recordedAt'], [5, 'isComplete'], [5, 'aboutEntity'],
    ]);
    assert.equal(rejected.body.records, undefined);
  } finally { await app.close(); }
});
