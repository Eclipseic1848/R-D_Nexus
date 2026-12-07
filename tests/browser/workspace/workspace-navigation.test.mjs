import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('档案页签支持点击和键盘切换，刷新保留页签，返回列表可继续筛选', { timeout: 45_000 }, async () => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url + '/#record/REQ-017');
    await page.getByLabel('账号', { exact: true }).fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();

    const overview = page.getByRole('tab', { name: '业务信息', exact: true });
    const history = page.getByRole('tab', { name: '历史记录', exact: true });
    const historyHeading = page.getByRole('heading', { name: '历史与追溯', exact: true });
    await overview.waitFor();
    assert.equal(await overview.getAttribute('aria-selected'), 'true');
    await history.click();
    await historyHeading.waitFor();
    assert.match(decodeURIComponent(new URL(page.url()).hash), /view=history$/u);
    await page.reload();
    await historyHeading.waitFor();
    assert.equal(await history.getAttribute('aria-selected'), 'true');
    await history.press('Home');
    assert.ok(await overview.evaluate(element => element === document.activeElement));
    await overview.press('Enter');
    assert.equal(await overview.getAttribute('aria-selected'), 'true');

    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '需求管理', exact: true }).click();
    await page.getByRole('textbox', { name: '搜索当前记录', exact: true }).fill('REQ-018');
    const rows = page.locator('tr[data-record-id]');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.first().getAttribute('data-record-id'), 'REQ-018');
    assert.deepEqual(errors, []);

    await page.setViewportSize({ width: 390, height: 600 });
    const filter = page.getByRole('textbox', { name: '搜索当前记录', exact: true });
    await filter.fill('REQ');
    await page.waitForFunction(() => document.querySelectorAll('tr[data-record-id]').length > 3);
    await page.evaluate(() => window.scrollTo(0, 580));
    const previousScroll = await page.evaluate(() => window.scrollY);
    assert.ok(previousScroll > 250);
    await page.getByRole('button', { name: '打开导航', exact: true }).click();
    await page.getByRole('button', { name: '测试质量', exact: true }).click();
    await page.getByRole('heading', { name: '测试质量', exact: true }).waitFor();
    await page.waitForFunction(() => window.scrollY === 0 && document.activeElement?.tagName === 'H1');
    await page.goBack();
    assert.equal(await filter.inputValue(), 'REQ');
    await page.waitForFunction(position => Math.abs(window.scrollY - position) < 2, previousScroll);
    const record = rows.nth(3);
    const name = (await record.locator('.object-name').innerText()).trim();
    await record.locator('.object-name').scrollIntoViewIfNeeded();
    const listPosition = await page.evaluate(() => window.scrollY);
    await record.locator('.object-name').click();
    const detailTitle = page.getByRole('heading', { name, exact: true, level: 1 });
    await detailTitle.waitFor();
    await page.waitForFunction(() => window.scrollY === 0 && document.activeElement?.tagName === 'H1');
    await page.getByRole('button', { name: '返回需求管理' }).or(page.getByRole('button', { name: '返回需求池' })).click();
    await record.locator('.object-name').waitFor();
    await page.waitForFunction(position => Math.abs(window.scrollY - position) < 2, listPosition);
    assert.equal(await record.locator('.object-name').evaluate(node => document.activeElement === node), true);
  } finally {
    await browser?.close();
    await app.close();
  }
});
