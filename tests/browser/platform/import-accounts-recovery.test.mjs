import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { MAX_BUSINESS_SPREADSHEET_BYTES } from '../../../shared/imports/business-import.mjs';

test('管理员换文件后只提交本次预检，并可用实下载的 Excel 模板完成导入', { timeout: 60_000 }, async () => {
  const password = randomBytes(20).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'rd.admin', name: '管理员' } });
  let browser;
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app);
    await page.goto(url + '/#data');
    await page.getByLabel('账号', { exact: true }).fill('rd.admin');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();

    const data = { id: 'REQ-OLD-PREVIEW', type: 'Requirement', data: { entityId: 'REQ-OLD-PREVIEW', nameZh: '上份计划' } };
    const jsonInput = page.getByLabel('选择导入文件', { exact: true });
    await jsonInput.setInputFiles({ name: '一季度计划.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([data])) });
    await page.getByRole('button', { name: '检查导入文件', exact: true }).click();
    const submit = page.getByRole('button', { name: '导入 1 条', exact: true });
    await submit.waitFor();

    let excelRequests = 0;
    page.on('request', request => { if (request.url() === url + '/api/import/excel') excelRequests++; });
    const excelInput = page.getByLabel('Excel 业务导入（.xlsx）', { exact: false });
    const type = page.getByRole('combobox', { name: '业务对象类型' });
    assert.equal(await type.inputValue(), 'Requirement');
    assert.ok((await type.boundingBox()).y < (await excelInput.boundingBox()).y);
    await excelInput.setInputFiles({
      name: '二季度计划.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.alloc(MAX_BUSINESS_SPREADSHEET_BYTES + 1),
    });
    const uploadFailure = page.getByRole('alert').filter({ hasText: '二季度计划.xlsx 超过 5 MB' });
    await uploadFailure.waitFor();
    assert.equal(await submit.count(), 0);
    assert.equal(excelRequests, 0);
    assert.equal(app.store.records().some(record => record.id === data.id), false);

    const blocked = await page.request.post(url + '/api/import/excel', {
      data: { name: '二季度计划.xlsx', type: 'Requirement', content: Buffer.alloc(MAX_BUSINESS_SPREADSHEET_BYTES + 1).toString('base64') },
    });
    assert.equal(blocked.status(), 422);
    assert.match((await blocked.json()).error, /最多 5 MB/u);

    let pending = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载 JSON 模板', exact: true }).click();
    let downloaded = await pending;
    assert.match(downloaded.suggestedFilename(), /\.json$/u);
    assert.equal(JSON.parse(await readFile(await downloaded.path(), 'utf8')).records[0].type, 'Requirement');

    pending = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载 Excel 模板', exact: true }).click();
    downloaded = await pending;
    assert.match(downloaded.suggestedFilename(), /\.xlsx$/u);
    const path = await downloaded.path();
    execFileSync('python', ['-X', 'utf8', '-c', `
import io, sys, zipfile, openpyxl
from pathlib import Path
path = Path(sys.argv[1])
wb = openpyxl.load_workbook(io.BytesIO(path.read_bytes()))
sheet = wb.active
assert [cell.value for cell in sheet[1][:3]] == ["编号", "业务类型", "名称"]
sheet.append(["REQ-NEW-PREVIEW", None, "二季度需求"])
wb.save(path)
name = "padding.bin"
padding = int(sys.argv[2]) - path.stat().st_size - 76 - len(name) * 2
with zipfile.ZipFile(path, "a") as archive:
    archive.writestr(name, bytes(padding))
`, path, String(MAX_BUSINESS_SPREADSHEET_BYTES)]);
    const buffer = await readFile(path);
    assert.equal(buffer.length, MAX_BUSINESS_SPREADSHEET_BYTES);
    await excelInput.setInputFiles({ name: '二季度需求.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
    await page.getByRole('heading', { name: '导入预检 · 二季度需求.xlsx' }).waitFor();
    assert.equal(excelRequests, 1);
    assert.equal(await page.getByRole('row').filter({ hasText: '二季度需求' }).getByRole('cell', { name: '需求', exact: true }).count(), 1);
    let imports = 0;
    page.on('request', request => { if (request.url() === url + '/api/import') imports++; });
    await page.route('**/api/state?includeAudit=0&compactKnowledge=1', route => route.abort(), { times: 1 });
    await submit.click();
    await page.getByRole('status').filter({ hasText: '已导入 1 条记录，列表刷新失败' }).waitFor();
    await page.getByRole('button', { name: '重新加载列表' }).click();
    await page.getByText('已导入 1 条记录', { exact: true }).waitFor();
    assert.equal(imports, 1);
    assert.equal(await page.getByRole('status').filter({ hasText: '二季度需求.xlsx' }).count(), 1);
    assert.equal(app.store.records().some(record => record.id === data.id), false);
    assert.equal(app.store.records().find(record => record.id === 'REQ-NEW-PREVIEW')?.type, 'Requirement');
  } finally {
    await browser?.close();
    await app.close();
  }
});

test('账户编辑在窄屏可见，写入后的读取失败可单独重试', { timeout: 45_000 }, async () => {
  const password = randomBytes(20).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'rd.admin', name: '管理员' } });
  let browser;
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app, { viewport: { width: 390, height: 667 } });
    await page.goto(url + '/#accounts');
    await page.getByLabel('账号', { exact: true }).fill('rd.admin');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('heading', { name: '账户与授权', exact: true }).waitFor();
    for (let index = 1; index <= 5; index++) {
      const id = `ACCOUNT-PERSON-${index}`;
      const name = `核验成员 ${index}`;
      const person = await page.request.post(url + '/api/records', { data: { type: 'Person', data: { entityId: id, nameZh: name } } });
      assert.equal(person.ok(), true, await person.text());
      const account = await page.request.post(url + '/api/accounts', {
        data: { username: `member.${index}`, name, personId: id, role: 'member', active: true, password },
      });
      assert.equal(account.ok(), true, await account.text());
    }
    await page.reload();
    const row = page.locator('.account-list article').filter({ hasText: 'member.1' });
    const edit = row.getByRole('button', { name: '编辑', exact: true });
    await page.getByLabel('姓名', { exact: true }).fill('待开通人员');
    await page.getByLabel(/^初始密码/u).fill(password);
    await edit.click();
    const heading = page.getByRole('heading', { name: '编辑 核验成员 1 的账户授权', exact: true });
    await heading.waitFor();
    await page.waitForFunction(() => document.activeElement === document.querySelector('.account-form h3'));
    assert.ok((await heading.boundingBox()).y < 640);
    assert.ok((await edit.boundingBox()).height >= 44);
    await page.getByRole('button', { name: '取消编辑', exact: true }).click();
    assert.equal(await page.getByLabel('姓名', { exact: true }).inputValue(), '待开通人员');
    assert.equal(await page.getByLabel(/^初始密码/u).inputValue(), '');
    assert.equal(await edit.evaluate(element => element === document.activeElement), true);
    await edit.click();
    await page.getByLabel('姓名', { exact: true }).fill('移动端已更新');
    let writes = 0;
    let reads = 0;
    let failRead = true;
    await page.route('**/api/accounts', async route => {
      if (route.request().method() === 'POST') {
        writes++;
      } else {
        reads++;
        if (failRead) {
          failRead = false;
          return route.fulfill({ status: 503, json: { error: '账户列表暂时无法读取。' } });
        }
      }
      await route.continue();
    });
    await page.getByRole('button', { name: '保存授权', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '账户列表暂时无法读取' }).waitFor();
    assert.equal(await page.locator('.account-read-error').getByRole('status').innerText(), '账户授权已保存。');
    assert.equal(app.store.accounts().find(account => account.username === 'member.1')?.name, '移动端已更新');
    await page.getByRole('button', { name: '重新读取账户列表', exact: true }).click();
    await page.getByRole('button', { name: '重新读取账户列表', exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual({ reads, writes }, { reads: 2, writes: 1 });
    await row.getByText('移动端已更新', { exact: true }).waitFor();

    await page.setViewportSize({ width: 1366, height: 840 });
    await edit.click();
    await page.getByLabel('姓名', { exact: true }).fill('桌面端已更新');
    await page.getByRole('button', { name: '保存授权', exact: true }).click();
    await row.getByText('桌面端已更新', { exact: true }).waitFor();
    await page.getByRole('button', { name: '创建账户', exact: true }).waitFor();
    assert.equal(app.store.accounts().find(account => account.username === 'member.1')?.name, '桌面端已更新');

    await edit.click();
    await page.getByLabel('姓名', { exact: true }).fill('需要保留的姓名');
    const other = await returningUserPage(browser, app);
    await other.goto(url + '/#accounts');
    await other.getByLabel('账号', { exact: true }).fill('rd.admin');
    await other.getByLabel('密码', { exact: true }).fill(password);
    await other.getByRole('button', { name: '登录', exact: true }).click();
    const otherRow = other.locator('.account-list article').filter({ hasText: 'member.1' });
    await otherRow.getByRole('button', { name: '停用', exact: true }).click();
    await other.getByRole('button', { name: '确认停用', exact: true }).click();
    await otherRow.getByText('已停用', { exact: false }).waitFor();
    await other.close();

    await page.getByRole('button', { name: '保存授权', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '账户授权已有更新' }).waitFor();
    assert.equal(await page.getByLabel('姓名', { exact: true }).inputValue(), '需要保留的姓名');
    assert.equal(await page.getByRole('button', { name: '保存授权', exact: true }).isEnabled(), false);
    await page.getByText(/最新授权.*已停用/u).waitFor();
    await page.getByRole('button', { name: '按最新授权继续编辑', exact: true }).click();
    await page.getByRole('button', { name: '保存授权', exact: true }).click();
    await row.getByText('需要保留的姓名', { exact: true }).waitFor();
    assert.equal(app.store.accounts().find(account => account.username === 'member.1')?.active, false);
  } finally {
    await browser?.close();
    await app.close();
  }
});

test('账户编辑保留失效的管理组织，管理员可重新选择范围', { timeout: 45_000 }, async t => {
  const password = randomBytes(20).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'rd.admin', name: '管理员' } });
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); await app.close(); });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const page = await returningUserPage(browser, app);
  await page.goto(url + '/#accounts');
  await page.getByLabel('账号', { exact: true }).fill('rd.admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: '账户与授权', exact: true }).waitFor();
  const create = async (type, data) => {
    const result = await page.request.post(url + '/api/records', { data: { type, data } });
    assert.equal(result.status(), 201, await result.text());
    return (await result.json()).record;
  };
  const department = await create('OrganizationalUnit', { nameZh: '本部' });
  const other = await create('OrganizationalUnit', { nameZh: '外部' });
  const team = await create('Team', { nameZh: '组别', orgUnitOf: department.id });
  const person = await create('Person', { nameZh: '小组负责人', belongsToOrg: [department.id] });
  const created = await page.request.post(url + '/api/accounts', { data: {
    username: 'rd.team-lead', name: '小组负责人', personId: person.id, role: 'manager', managementOrgId: team.id, password,
  } });
  assert.equal(created.status(), 201, await created.text());
  const moved = await page.request.put(url + '/api/records/' + team.id, { data: { version: team.version, data: { ...team.data, orgUnitOf: other.id } } });
  assert.equal(moved.status(), 200, await moved.text());
  await page.reload();
  const row = page.locator('.account-list article').filter({ hasText: 'rd.team-lead' });
  await row.getByText(/管理组织已失效/u).waitFor();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  const scope = page.getByLabel('管理组织', { exact: true });
  assert.equal(await scope.inputValue(), team.id);
  await page.getByLabel('姓名', { exact: true }).fill('负责人新显示名');
  await page.getByRole('button', { name: '保存授权', exact: true }).click();
  await row.getByText('负责人新显示名', { exact: true }).waitFor();
  const currentAccount = () => app.store.accounts().find(account => account.username === 'rd.team-lead');
  assert.equal(currentAccount().managementOrgId, team.id);
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await scope.selectOption(department.id);
  await page.getByRole('button', { name: '保存授权', exact: true }).click();
  await row.getByText(/本部及下级组织/u).waitFor();
  assert.equal(currentAccount().managementOrgId, department.id);
});
