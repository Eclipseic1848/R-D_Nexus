import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { progressKey } from '../../../src/onboarding/progress.ts';

test('首访、重播、跳过全部和变更岗位分别保留正确进度', { timeout: 90_000 }, async t => {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeBrowserApp(app));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const url = 'http://127.0.0.1:' + app.server.address().port + '/';
  const dialog = page.locator('[data-onboarding-overlay]:modal');
  const help = page.getByRole('button', { name: '新手教程', exact: true });
  const firstPage = progressKey('member', 'member', 'D02/requirements');
  async function login(username) {
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await page.goto(url);
  await login('member');
  await dialog.waitFor();
  const first = await dialog.getByRole('heading').innerText();
  async function expectHighlight(title, selector) {
    await dialog.getByRole('heading', { name: title, exact: true }).waitFor();
    const target = await page.locator(selector).boundingBox();
    const ring = await dialog.locator('.tour-highlight').boundingBox();
    assert.ok(target && ring && Math.abs(ring.x - target.x) <= 5 && Math.abs(ring.y - target.y) <= 5
      && Math.abs(ring.width - target.width) <= 9 && Math.abs(ring.height - target.height) <= 9, title);
  }
  await page.keyboard.press('ArrowRight');
  await expectHighlight('从导航进入业务', '.mobile-menu');
  await dialog.getByRole('button', { name: '上一步' }).click();
  assert.ok(await dialog.getByRole('button', { name: '下一步' }).evaluate(button => document.activeElement === button));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await dialog.getByRole('heading').innerText(), first);
  const bounds = await dialog.locator('.tour-note').boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 640);
  for (let i = 0; i < 12 && await dialog.getByRole('button', { name: '下一步' }).count(); i++) {
    await dialog.getByRole('button', { name: '下一步' }).click();
  }
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), firstPage), 'complete');
  await page.reload();
  await help.waitFor();
  assert.equal(await dialog.count(), 0);
  await help.click();
  assert.equal(await dialog.getByRole('heading').innerText(), first);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await help.evaluate(button => document.activeElement === button));
  assert.equal(await page.evaluate(key => localStorage.getItem(key), firstPage), 'complete');
  await page.setViewportSize({ width: 1280, height: 768 });
  await help.click();
  for (const [title, target] of [['进入日常工作', 'sidebar-shortcuts'], ['按业务分组找功能', 'sidebar-delivery'], ['打开我的账户', 'sidebar-account']]) {
    await dialog.getByRole('button', { name: '下一步' }).click();
    await expectHighlight(title, '[data-tour="' + target + '"]');
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.goto(url + '#D04');
  await dialog.getByRole('button', { name: '跳过全部引导' }).click();
  await page.goto(url + '#data');
  await help.waitFor();
  assert.equal(await dialog.count(), 0);
  await help.click();
  await dialog.getByRole('button', { name: '跳过', exact: true }).click();

  const account = app.store.accounts().find(item => item.username === 'member');
  app.store.saveAccount({ ...account, role: 'viewer', managementOrgId: null, expiresAt: null });
  await page.goto(url + '#D02');
  await page.reload();
  await login('member');
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('heading').innerText(), first);
  assert.equal(await page.locator('[data-create-type]').count(), 0);
  await dialog.getByRole('button', { name: '跳过', exact: true }).click();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), progressKey('member', 'viewer', 'D02/requirements')), 'skip');
  await page.context().clearCookies();
  await page.reload();
  await login('viewer');
  await dialog.waitFor();
});
