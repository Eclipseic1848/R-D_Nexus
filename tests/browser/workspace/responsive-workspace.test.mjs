import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

async function login(t) {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' }, seed: seedRecords });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { viewport: { width: 1024, height: 768 } });
  page.setDefaultTimeout(6000);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  return page;
}

async function fits(locator) {
  await locator.first().waitFor();
  const overflow = await locator.evaluateAll(items => items.filter(item =>
    item.scrollWidth > item.clientWidth + 1).map(item => [item.className, item.clientWidth, item.scrollWidth]));
  assert.deepEqual(overflow, []);
}

test('侧栏展开时可直接办理需求，长表单能看到保存，调整窗口后仍可访问各页签', { timeout: 45_000 }, async t => {
  const page = await login(t);
  const row = page.locator('tr[data-record-id="REQ-017"]');
  const edit = row.getByRole('button', { name: '编辑', exact: true });
  for (const width of [1440, 1024, 768, 375, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await fits(page.locator('.management-panel .table-wrap'));
    const box = await edit.boundingBox();
    assert.ok(box.width >= 24 && box.height >= 24 && box.x + box.width <= width);
    if (width <= 1024) await row.locator('.management-mobile-fields').getByText('负责人', { exact: true }).waitFor();
  }
  await page.getByRole('button', { name: '新建需求', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const submit = dialog.locator('button[type=submit]');
  const action = await submit.boundingBox(), frame = await dialog.boundingBox();
  assert.ok(action.y >= frame.y && action.y + action.height <= frame.y + frame.height + 1);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const tabs = page.getByRole('tablist');
  const next = page.getByRole('button', { name: '向右滚动需求管理分类' });
  await next.click();
  assert.ok(await tabs.evaluate(el => el.scrollLeft > 0));
  const current = tabs.getByRole('tab', { selected: true });
  assert.match(await current.innerText(), /需求池/u);
  await current.press('End');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: '需求规划', exact: true }).waitFor();
  const selected = await current.boundingBox(), strip = await tabs.boundingBox();
  assert.ok(selected.x >= strip.x - 1 && selected.x + selected.width <= strip.x + strip.width + 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await next.waitFor({ state: 'detached' });
  // 测试质量的页签总宽度接近笔记本可用宽度，箭头出现时不能改变测量基准。
  await page.setViewportSize({ width: 1366, height: 840 });
  await openSidebarItem(page, '研发交付', '测试质量');
  const executions = page.getByRole('tab', { name: /^执行与结果/ });
  await executions.click();
  await page.getByRole('heading', { name: '执行与结果', exact: true }).waitFor();
  await fits(page.locator('.management-panel .table-wrap'));
});

test('窄屏项目明细、审计与本体列表无需横滚，规则操作不会竖排', { timeout: 45_000 }, async t => {
  const page = await login(t);
  await openSidebarItem(page, '研发交付', '项目管理');
  await page.locator('tr[data-record-id="PRJ-A"] .object-name').click();
  await page.setViewportSize({ width: 375, height: 800 });
  await fits(page.locator('.bd-table-wrap'));
  await page.locator('.bd-table-wrap td[data-label]').first().waitFor();
  await page.getByRole('button', { name: '打开导航' }).click();
  await openSidebarItem(page, '数据与治理', '操作审计');
  await fits(page.locator('.responsive-rows'));
  await page.locator('td[data-label="结果"] .badge').first().waitFor();
  await page.getByRole('button', { name: '打开导航' }).click();
  await openSidebarItem(page, '平台能力', '本体中心');
  await page.getByRole('tab', { name: /^对象关系/u }).click();
  await fits(page.locator('.responsive-rows'));
  await page.getByRole('tab', { name: /^管理规则/u }).click();
  const button = page.locator('.rule-catalog .panel-title button').first();
  await button.waitFor();
  const box = await button.boundingBox();
  assert.ok(box.width > box.height && box.height >= 24);
});
