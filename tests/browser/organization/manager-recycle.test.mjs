import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

test('部门经理恢复本人项目，各岗位从操作审计和档案导出核对部门资料范围', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const initialAdmin = { username: 'rd.admin', name: '管理员' };
  const app = createApp({ filename: ':memory:', initialAdmin, initialPassword: password });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const button = (container, name) => container.getByRole('button', { name, exact: true });
  async function login(username) {
    const page = await returningUserPage(browser, app);
    page.setDefaultTimeout(8_000);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button(page, '登录').click();
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    return page;
  }

  const admin = await login(initialAdmin.username);
  async function create(path, data) {
    const response = await admin.request.post(origin + '/api/' + path, { headers: { Origin: origin }, data });
    assert.equal(response.status(), 201, await response.text());
    return (await response.json()).record;
  }
  const record = (type, nameZh, data = {}) => create('records', { type, data: { nameZh, ...data } });
  const first = await record('OrganizationalUnit', '研发一部'), second = await record('OrganizationalUnit', '研发二部');
  for (const [username, name, role, org] of [
    ['rd.lead', '一部经理', 'manager', first], ['rd.other', '二部经理', 'manager', second],
    ['rd.member', '一部成员', 'member', first], ['rd.viewer', '只读访客', 'viewer', first],
  ]) {
    const person = await record('Person', name, { belongsToOrg: [org.id] });
    await create('accounts', { username, name, role, personId: person.id, password });
  }
  const member = app.store.accounts().find(account => account.username === 'rd.member');
  const document = await record('Document', '一部方案资料', { ownedBy: member.personId, securityLevel: 'confidential' });
  const lead = await login('rd.lead');
  const projectName = '一部待立项项目';
  await openSidebarItem(lead, '研发交付', '项目管理');
  await button(lead.locator('.management-toolbar'), '新建项目').click();
  const dialog = lead.getByRole('dialog');
  await dialog.locator('#field-nameZh').fill(projectName);
  await button(dialog, '保存项目').click();
  const detail = lead.getByRole('heading', { name: projectName, exact: true });
  await detail.waitFor();
  const project = app.store.records().find(item => item.data.nameZh === projectName);
  await button(lead, '删除').click();
  await button(dialog, '确认删除').click();
  await detail.waitFor({ state: 'detached' });
  await admin.reload();

  for (const [page, allowed, restore] of [
    [admin, true, true], [await login('rd.other'), false, false], [await login('rd.viewer'), false, false],
    [await login('rd.member'), true, false], [lead, true, true],
  ]) {
    await openSidebarItem(page, '数据与治理', '回收站');
    const row = page.locator(`tr[data-record-id="${project.id}"]`);
    await row.getByText(projectName, { exact: true }).waitFor();
    assert.equal(await button(row, '恢复 ' + projectName).count(), restore ? 1 : 0);
    await openSidebarItem(page, '数据与治理', '操作审计');
    await page.getByLabel('搜索审计记录').fill(document.id);
    if (allowed) await button(page, document.data.nameZh).first().waitFor();
    else await page.getByText('没有符合条件的操作记录', { exact: true }).waitFor();
    await openSidebarItem(page, '数据与治理', '数据管理');
    const download = page.waitForEvent('download');
    await button(page, '下载JSON档案').click();
    const { records } = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    assert.equal(records.some(item => item.id === document.id), allowed);
    assert.equal(records.find(item => item.id === project.id)?.deleted, true);
  }

  await openSidebarItem(lead, '数据与治理', '回收站');
  await button(lead.locator(`tr[data-record-id="${project.id}"]`), '恢复 ' + projectName).click();
  await button(dialog, '确认恢复').click();
  await detail.waitFor();
  await button(lead, '编辑项目').waitFor();
  await openSidebarItem(lead, '数据与治理', '操作审计');
  await lead.getByLabel('搜索审计记录').fill(project.id);
  for (const action of ['删除记录', '恢复记录']) {
    await lead.getByRole('row').filter({ hasText: projectName }).getByText(action, { exact: true }).waitFor();
  }
});
