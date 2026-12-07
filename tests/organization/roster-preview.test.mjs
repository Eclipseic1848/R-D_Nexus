import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../../server/index.mjs';
import { previewRoster } from '../../server/organization/roster-preview.ts';
import { clearRosterPreviews, rosterPreviewKey } from '../../src/organization/roster-preview-storage.js';

test('名册暂存仅保留当前账号的预览，退出后清除名册数据', () => {
  const active = rosterPreviewKey('qa.admin.a');
  const other = rosterPreviewKey('qa.admin.b');
  assert.notEqual(active, other);
  const values = new Map([[active, '当前预览'], [other, '其他预览'], ['rd-nexus:roster-preview', '旧预览'], ['普通设置', '保留']]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { get length() { return values.size; }, key: index => [...values.keys()][index], removeItem: key => values.delete(key) },
  });
  try {
    clearRosterPreviews('qa.admin.a');
    assert.deepEqual([...values.keys()], [active, '普通设置']);
    clearRosterPreviews();
    assert.deepEqual([...values.keys()], ['普通设置']);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  }
});

const row = (type, id, data) => ({ id, type, data: { entityId: id, ...data }, version: 1, archived: false, frozen: false,
  createdAt: '2026-11-18T08:00:00Z', updatedAt: '2026-11-18T08:00:00Z' });
const records = [
  row('OrganizationalUnit', 'CENTER', { nameZh: '演示中心' }),
  row('OrganizationalUnit', 'TEAM-A', { nameZh: '样例一部', orgUnitOf: 'CENTER' }),
  row('OrganizationalUnit', 'TEAM-B', { nameZh: '样例二部', orgUnitOf: 'CENTER' }),
  row('Position', 'POSITION', { nameZh: '示例开发岗' }),
  row('Person', 'PERSON-SAME', { nameZh: '样例甲', businessCode: ['00017'], belongsToOrg: ['TEAM-A'] }),
  row('Employment', 'JOB-CURRENT', { assignmentAgent: 'PERSON-SAME', employmentUnit: 'TEAM-A', holdsPosition: 'POSITION' }),
  row('Employment', 'JOB-HISTORY', { assignmentAgent: 'PERSON-SAME', employmentUnit: 'TEAM-B', effectiveTo: '2026-11-20' }),
  row('Person', 'PERSON-CHANGED', { nameZh: '样例乙', businessCode: ['DEMO-18'], belongsToOrg: ['TEAM-A'] }),
  row('Person', 'PERSON-MISSING', { nameZh: '样例丙', businessCode: ['DEMO-NOT-IN-FILE'] }),
  row('Person', 'PERSON-CONFLICT-A', { nameZh: '样例丁', businessCode: ['DEMO-DUP'] }),
  row('Person', 'PERSON-CONFLICT-B', { nameZh: '样例戊', businessCode: ['DEMO-DUP'] }),
];
const fixture = String.raw`
import base64, io
from openpyxl import Workbook

book = Workbook()
sheet = book.active
sheet.append(["演示样例"])
sheet.append(["研发测试"])
sheet.append(["用户名", "工号", "中心名称", "部门名称", "职位"])
sheet.append(["样例甲A", 17, "演示中心", "样例一部", "示例开发岗"])
sheet["B4"].number_format = "00000"
sheet.append(["样例乙H", "DEMO-18", "演示中心", "样例二部", "示例测试岗"])
sheet.append(["样例己B", "DEMO-NEW", "演示中心", "样例二部", "示例测试岗"])
sheet.append(["样例丁", "DEMO-DUP", "演示中心", "样例一部", "示例开发岗"])
sheet.append(["样例庚", "DEMO-TWICE", "演示中心", "样例二部", "示例测试岗"])
sheet.append(["样例辛", "DEMO-TWICE", "演示中心", "样例二部", "示例测试岗"])
sheet.append(["样例壬", "DEMO-NO-DEPT", "演示中心", None, "示例测试岗"])
sheet.append([None, None, "页尾说明"])
output = io.BytesIO()
book.save(output)
print(base64.b64encode(output.getvalue()).decode("ascii"))
`;

test('正式模式仅允许管理员从 Excel 预览名册差异，人员和账号记录保持原样', async t => {
  const workbook = spawnSync('python', ['-E', '-P', '-X', 'utf8', '-c', fixture], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  if (workbook.error?.code === 'ENOENT' || workbook.stderr?.includes("No module named 'openpyxl'")) {
    t.skip('需要本地 Python 和 openpyxl');
    return;
  }
  assert.equal(workbook.status, 0, workbook.stderr);
  const initialAdmin = { username: 'qa.admin', name: '测试管理员' };
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialAdmin, initialPassword: password });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const request = (path, input, cookie = '') => fetch(origin + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(input),
    });
    const login = async username => {
      const response = await request('/api/login', { username, password });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    };
    app.store.save(records.map(item => item.id === 'JOB-HISTORY' ? { ...item, data: { ...item.data, effectiveTo: '2020-01-01' } } : item));
    const admin = await login(initialAdmin.username);
    const created = await request('/api/accounts', { username: 'qa.member', name: '测试成员', role: 'member', personId: 'PERSON-MISSING', password }, admin);
    assert.equal(created.status, 201, await created.text());
    const member = await login('qa.member');
    const before = app.store.records(), accounts = app.store.accounts();
    const payload = { name: '样例人员名册.xlsx', content: workbook.stdout.trim() };
    assert.equal((await request('/api/roster/preview', payload, member)).status, 403);
    assert.equal((await request('/api/roster/preview', { ...payload, name: '样例名册.txt' }, admin)).status, 422);
    const response = await request('/api/roster/preview', payload, admin);
    const preview = await response.json();
    assert.equal(response.status, 200, JSON.stringify(preview));
    assert.deepEqual(preview.counts, { new: 1, changed: 1, same: 1, ambiguous: 4 });
    assert.deepEqual(preview.rows.map(item => item.row), [4, 5, 6, 7, 8, 9, 10]);
    assert.equal(preview.rows[0].employeeCode, '00017');
    assert.equal(preview.rows[0].incoming.name, '样例甲');
    assert.deepEqual(preview.rows[1].changes, ['部门', '现职']);
    assert.equal(preview.rows[1].current.department, '样例一部');
    assert.equal(preview.rows[2].incoming.name, '样例己');
    assert.match(preview.rows[3].reason, /平台工号/);
    assert.match(preview.rows[4].reason, /名册内工号重复/);
    assert.match(preview.rows[5].reason, /名册内工号重复/);
    assert.match(preview.rows[6].reason, /部门名称/);
    assert.ok(!preview.rows.some(item => item.employeeCode === 'DEMO-NOT-IN-FILE'));
    assert.deepEqual(app.store.records(), before);
    assert.deepEqual(app.store.accounts(), accounts);
  } finally {
    await app.close();
  }
});

test('按上海业务日期判定有效任职，明确报告歧义和无法定位的部门', () => {
  const source = [{ sheet: '样例表', row: 4, cells: ['样例甲Z', '00017', '演示中心', '样例一部', '示例开发岗'] }];
  assert.equal(previewRoster(source, records, '2026-11-20').rows[0].status, 'same');
  assert.match(previewRoster(source, records, '2026-11-19').rows[0].reason, /多条有效任职/);
  const duplicateDepartment = row('OrganizationalUnit', 'TEAM-A2', { nameZh: '样例一部', orgUnitOf: 'CENTER' });
  assert.match(previewRoster(source, [...records, duplicateDepartment], '2026-11-20').rows[0].reason, /同名部门/);
  const wrong = [{ ...source[0], cells: ['样例甲', '00017', '演示中心', '不存在的部门', '示例开发岗'] }];
  assert.match(previewRoster(wrong, records, '2026-11-20').rows[0].reason, /未找到.*部门/);
});
