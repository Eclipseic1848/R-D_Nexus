import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { name, exact: true });

test('平台入口恢复导入、账户、审计和旧记录的办理上下文', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const seed = () => {
    const records = seedRecords();
    const person = records.find(item => item.id === 'PERSON-CHEN');
    person.data.businessCode = ['UX-2101'];
    const requirement = records.find(item => item.id === 'REQ-017');
    requirement.archived = true;
    requirement.data.description = '归档后仍可回看客户确认的追溯范围。';
    return records;
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  async function login(name, width) {
    const page = await returningUserPage(browser, app, { viewport: { width, height: 844 } });
    page.setDefaultTimeout(8500);
    await page.goto(url);
    await page.getByLabel('账号', { exact: true }).fill(name);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button(page, '登录').click();
    await heading(page, '需求池').waitFor();
    return page;
  }

  const member = await login('member', 1366);
  await openSidebarItem(member, '数据与治理', '数据管理');
  await member.route('**/api/export', route => route.fulfill({
    status: 503, json: { error: '档案暂时无法导出，请重试。' },
  }), { times: 1 });
  await button(member, '下载JSON档案').click();
  await member.getByRole('alert').filter({ hasText: '档案暂时无法导出，请重试' }).waitFor();
  await member.route('**/api/state?includeAudit=0&compactKnowledge=1', route => route.abort(), { times: 1 });
  let exports = 0;
  member.on('request', request => { if (new URL(request.url()).pathname === '/api/export') exports++; });
  const [download] = await Promise.all([member.waitForEvent('download'), button(member, '下载JSON档案').click()]);
  assert.match(download.suggestedFilename(), /^研发管理档案_/u);
  assert.equal(await download.failure(), null);
  await member.getByRole('status').filter({ hasText: '档案已开始下载，工作区暂未更新' }).waitFor();
  assert.equal(await member.getByRole('alert').filter({ hasText: '暂时无法' }).count(), 0);
  await button(member, '重新读取工作区').click();
  await button(member, '重新读取工作区').waitFor({ state: 'hidden' });
  assert.equal(exports, 1);

  await openSidebarItem(member, '平台能力', '本体中心');
  const directory = member.getByRole('group', { name: /^业务对象类型，使用上下方向键切换/u });
  const types = directory.getByRole('button');
  await types.first().press('Home');
  assert.equal(await types.first().getAttribute('aria-pressed'), 'true');
  await member.keyboard.press('ArrowDown');
  assert.equal(await types.nth(1).getAttribute('aria-pressed'), 'true');
  await member.keyboard.press('End');
  assert.equal(await types.last().getAttribute('aria-pressed'), 'true');
  assert.equal(await directory.locator('button[tabindex="0"]').count(), 1);
  await member.keyboard.press('Tab');
  assert.equal(await button(member, '核对治理影响').evaluate(element => element === document.activeElement), true);

  const admin = await login('admin', 390);
  const nav = async (group, name) => {
    await button(admin, '打开导航').click();
    await openSidebarItem(admin, group, name);
  };
  await nav('数据与治理', '数据管理');
  await heading(admin, '数据导入').waitFor();
  await admin.locator('main').focus();
  await admin.keyboard.press('Tab');
  assert.equal(await button(admin, '预览人员名册').evaluate(el => el === document.activeElement), true);

  const book = spawnSync('python', ['-E', '-P', '-X', 'utf8', '-c', `
from io import BytesIO
from openpyxl import Workbook
import base64
b=Workbook()
b.active.append(["研发中心人员档案"])
b.active.append(["研发测试"])
b.active.append(["用户名","工号","中心名称","部门名称","职位"])
b.active.append(["陈昱","UX-2101","研发中心","平台产品研发组","研发工程师"])
f=BytesIO()
b.save(f)
print(base64.b64encode(f.getvalue()).decode("ascii"))
`], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  assert.equal(book.status, 0, book.stderr);
  await button(admin, '预览人员名册').click();
  await admin.getByLabel('Excel 人员名册').setInputFiles({
    name: '巡检人员名册.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(book.stdout.trim(), 'base64'),
  });
  const [compared] = await Promise.all([
    admin.waitForResponse(response => response.url().endsWith('/api/roster/preview')),
    button(admin, '预览名册差异').click(),
  ]);
  assert.equal(compared.status(), 200, await compared.text());
  const roster = admin.getByRole('table', { name: '人员名册差异' });
  const person = roster.getByRole('button', { name: '陈昱', exact: true });
  await person.click();
  await button(admin, '返回人员名册预览').click();
  await person.and(admin.locator(':focus')).waitFor();
  const rosterFocus = await person.evaluate(element => element === document.activeElement);

  await nav('数据与治理', '账户管理');
  const memberAccount = app.store.accounts().find(item => item.username === 'member');
  const account = admin.locator('.account-list article').filter({ hasText: memberAccount.name });
  const disable = button(account, '停用');
  await disable.click();
  const dialog = admin.getByRole('dialog', { name: /确认停用/u });
  await dialog.waitFor();
  assert.equal(await button(dialog, '取消').evaluate(el => el === document.activeElement), true);
  await admin.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(app.store.accounts().find(item => item.username === 'member').active, true);
  const accountFocus = await disable.evaluate(element => element === document.activeElement);
  await disable.click();
  await button(dialog, '确认停用').click();
  await button(account, '启用').waitFor();
  assert.equal(app.store.accounts().find(item => item.username === 'member').active, false);

  await nav('数据与治理', '操作审计');
  const search = admin.getByRole('textbox', { name: '搜索审计记录' });
  for (const query of [memberAccount.name, 'member']) {
    await Promise.all([
      admin.waitForResponse(response => new URL(response.url()).pathname === '/api/audit'
        && new URL(response.url()).searchParams.get('q') === query),
      search.fill(query),
    ]);
    const row = admin.getByRole('row').filter({ hasText: '登录系统' }).filter({ hasText: /member/u });
    await row.waitFor();
    assert.match(await row.innerText(), new RegExp(memberAccount.name, 'u'));
  }

  await nav('平台能力', '本体中心');
  const relations = admin.getByRole('tab', { name: /^对象关系/u });
  await relations.click();
  const modelSearch = admin.getByRole('textbox', { name: '搜索本体模型' });
  await modelSearch.fill('负责人');
  await admin.reload();
  await relations.waitFor();
  assert.equal(await relations.getAttribute('aria-selected'), 'true');
  assert.equal(await modelSearch.inputValue(), '负责人');

  await nav('研发交付', '需求管理');
  const requirementRow = admin.locator('tr[data-record-id="REQ-017"]');
  await button(admin, '筛选').click();
  await admin.getByRole('checkbox', { name: '包含已归档' }).check();
  await requirementRow.locator('.object-name').click();
  await admin.getByRole('tabpanel', { name: '业务信息' }).getByText('归档后仍可回看客户确认的追溯范围。').waitFor();
  assert.equal(await button(admin, '编辑需求').count(), 0);
  await admin.goto(url + '/#feedback-analysis/missing');
  await heading(admin, '暂时无法打开反馈').waitFor();
  await button(admin, '返回客户反馈').click();
  await heading(admin, '客户反馈').waitFor();

  await admin.goto(url + '/#D07/reuse');
  const list = admin.getByRole('tablist');
  const active = list.getByRole('tab', { name: /^许可与传播/u });
  assert.equal(await active.getAttribute('aria-selected'), 'true');
  const bounds = await list.boundingBox();
  const selected = await active.boundingBox();
  assert.ok(selected.x >= bounds.x - 1 && selected.x + selected.width <= bounds.x + bounds.width + 1);
  assert.deepEqual({ rosterFocus, accountFocus }, { rosterFocus: true, accountFocus: true });
});
