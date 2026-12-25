import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { progressKey } from '../../../src/onboarding/progress.ts';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });

async function workspace(t) {
  const password = randomBytes(18).toString('hex');
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'admin' }, initialPassword: password, seed: seedRecords });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(9000);
  const base = 'http://127.0.0.1:' + app.server.address().port;
  await page.goto(base);
  const account = page.getByLabel('账号', { exact: true });
  async function login(username = 'admin') {
    await account.fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button(page, '登录').click();
    await page.locator('#navigation-drawer').waitFor({ state: 'attached' });
  }
  async function expire() {
    await page.context().clearCookies();
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await account.waitFor();
  }
  return { page, base, login, expire, app };
}

test('登录中断后只为原账号恢复未提交的表单，放弃、退出和换账号都不带出草稿', async t => {
  const { page, login, expire } = await workspace(t);
  await login();
  const dialog = page.locator('dialog.dialog:modal');
  const field = dialog.locator('input[name=nameZh]');
  const title = '季度保障范围及验收事项（草稿）';
  const create = button(page, '新建需求').first();
  await create.click();
  await field.fill(title);
  await expire();
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.evaluate(value => [localStorage, sessionStorage].some(store => JSON.stringify(store).includes(value)), title), false);
  await login();
  await field.waitFor();
  assert.equal(await field.inputValue(), title);
  await page.keyboard.press('Escape');
  await button(dialog, '放弃修改').click();
  await dialog.waitFor({ state: 'hidden' });
  await openSidebarItem(page, '我的账户', '退出登录');
  await login();
  await create.click();
  assert.equal(await field.inputValue(), '');
  await field.fill(title);
  await expire();
  await login('viewer');
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.getByText(title).count(), 0);
  await openSidebarItem(page, '我的账户', '退出登录');
  await login();
  await create.click();
  assert.equal(await field.inputValue(), '');
});

test('保存遇到登录过期可继续编辑，同一记录已有新版时不覆盖', async t => {
  const { page, app, login, expire } = await workspace(t);
  await login();
  const row = page.locator('tr[data-record-id] .object-name').first();
  await row.click();
  await button(page, '编辑需求').click();
  const dialog = page.locator('dialog.dialog:modal');
  const field = dialog.locator('input[name=nameZh]');
  const title = (await field.inputValue()) + '（修订）';
  await field.fill(title);
  await page.context().clearCookies();
  await dialog.locator('button[type=submit]').click();
  await login();
  await field.waitFor();
  assert.equal(await field.inputValue(), title);
  const id = decodeURIComponent(new URL(page.url()).hash).split('/')[1].split('?')[0];
  await expire();
  const current = app.store.records().find(r => r.id === id);
  app.store.save([{ ...current, version: current.version + 1, data: { ...current.data, nameZh: '同事确认的新版本' } }]);
  await login();
  await button(page, '编辑需求').click();
  assert.equal(await field.inputValue(), '同事确认的新版本');
});

test('重新登录后按最新岗位判断能否恢复，权限降低不会重新打开新建表单', async t => {
  const { page, app, login, expire } = await workspace(t);
  await login();
  await button(page, '新建需求').first().click();
  await page.locator('dialog input[name=nameZh]').fill('待确认的材料范围');
  await expire();
  const user = app.store.accounts().find(account => account.id === 'admin');
  app.store.saveAccount({ ...user, role: 'viewer', managementOrgId: null, expiresAt: null });
  await page.evaluate(key => localStorage.setItem(key, 'skip-all'), progressKey('admin', 'viewer'));
  await login();
  await page.getByRole('heading', { name: '需求池' }).waitFor();
  assert.equal(await button(page, '新建需求').count(), 0);
  assert.equal(await page.locator('dialog:modal').count(), 0);
});

test('列表操作能辨别记录，关闭回到原按钮，详情只保留一个相同操作，办理草稿随权限复核后恢复', async t => {
  const { page, login, expire } = await workspace(t);
  await login();
  const row = page.locator('tr[data-record-id="REQ-017"]');
  const title = await row.locator('.object-name').innerText();
  const edit = button(row, '编辑 ' + title);
  await edit.focus();
  await edit.press('Enter');
  const dialog = page.locator('dialog.dialog:modal');
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await edit.evaluate(el => el === document.activeElement));
  await button(row, '详情 ' + title).click();
  const primary = page.locator('.record-primary-action');
  await primary.waitFor();
  assert.equal(await button(page, '编辑需求').count(), 1);
  assert.equal(await page.getByText('编辑信息', { exact: true }).count(), 0);
  const actionId = await primary.getAttribute('data-action');
  assert.equal(await page.locator('[data-action="' + actionId + '"]').count(), 1);
  await page.locator('[data-action="requirement.change"]').click();
  const text = dialog.locator('textarea, input[type=text]').first();
  await text.fill('调整季度验收频率');
  await expire();
  await login();
  await text.waitFor();
  assert.equal(await text.inputValue(), '调整季度验收频率');
  await page.keyboard.press('Escape');
  await button(dialog, '放弃修改').click();
});

test('主动翻页聚焦结果标题并读出范围，详情返回保留行和页码', async t => {
  const { page, login } = await workspace(t);
  await login();
  await openSidebarItem(page, '数据与治理', '数据治理');
  await page.getByRole('tab', { name: /^基础档案/ }).click();
  const heading = page.getByRole('heading', { name: '基础档案', exact: true });
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    await button(page, '下一页').click();
    await page.locator('[data-results-title]:focus').waitFor();
    assert.match(await heading.evaluate(el => document.getElementById(el.getAttribute('aria-describedby')).textContent), /第 2 页.*第 16 至/);
    const first = page.locator('tr[data-record-id] .object-name').first();
    const box = await first.boundingBox();
    assert.ok(box.y > 50 && box.y + box.height <= 768, JSON.stringify({ width, box }));
    assert.ok((await heading.boundingBox()).y >= 50);
    await first.click();
    await page.locator('.record-heading .back-link').first().click();
    await page.locator('tr[data-record-id] .object-name:focus').waitFor();
    assert.ok(await first.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator('.management-panel').getAttribute('data-page'), '2');
    await button(page, '上一页').click();
    await page.locator('[data-results-title]:focus').waitFor();
    assert.equal(await page.locator('.management-panel').getAttribute('data-page'), '1');
  }
});

test('窄屏分类键盘可达，权限矩阵和格式约束整行可点，无权配置模型可直接回工作台', async t => {
  const { page, base, login } = await workspace(t);
  await login();
  await page.setViewportSize({ width: 320, height: 768 });
  const tabs = page.getByRole('tablist');
  const arrow = button(page, '向右滚动需求管理分类');
  assert.ok((await arrow.boundingBox()).width >= 44);
  await arrow.click();
  await tabs.getByRole('tab', { selected: true }).press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await tabs.locator('[aria-selected="true"]:focus').waitFor();
  const selected = await tabs.locator(':focus').boundingBox(), strip = await tabs.boundingBox();
  assert.ok(selected.x >= strip.x - 1 && selected.x + selected.width <= strip.x + strip.width + 1);
  for (const [group, name, label] of [['数据与治理', '账户管理', '查看角色权限矩阵'], ['平台能力', '本体中心', '格式约束']]) {
    await button(page, '打开导航').click();
    await openSidebarItem(page, group, name);
    const summary = page.locator('summary').filter({ hasText: label }).first();
    await summary.waitFor({ state: 'attached' });
    const { width, height } = await summary.boundingBox();
    assert.ok(height >= 44);
    await summary.click({ position: { x: width - 4, y: 6 } });
    assert.ok(await summary.evaluate(el => el.parentElement.open));
    await summary.press('Enter');
    assert.equal(await summary.evaluate(el => el.parentElement.open), false);
  }
  await button(page, '打开导航').click();
  await openSidebarItem(page, '我的账户', '退出登录');
  await login('viewer');
  await page.goto(base + '/#model-settings');
  await page.getByText('当前账号无法打开此页面').waitFor();
  assert.equal(await page.locator('input[type=password]').count(), 0);
  await button(page, '返回我的工作台').click();
  await page.locator('.workbench-composer').waitFor();
});
