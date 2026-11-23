import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';

const password = randomBytes(18).toString('base64url');
async function running() {
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'rd.admin', name: '管理员' }, initialPassword: password });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  return { app, client };
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const response = await fetch(url + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return { status: response.status, body: await response.json() };
    };
  }
}
function workbook(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'rd-excel-'));
  const file = join(dir, '业务导入.xlsx');
  execFileSync('python', ['-c', `
import sys, openpyxl
wb = openpyxl.Workbook()
ws = wb.active
for row in ${JSON.stringify(rows)}:
    ws.append(row)
wb.save(sys.argv[1])
`, file]);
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
      id: 'ENTITY-X1', type: 'Entity', data: { entityId: 'ENTITY-X1', nameZh: 'Excel 导入记录', description: '来自 Excel 的说明' },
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
