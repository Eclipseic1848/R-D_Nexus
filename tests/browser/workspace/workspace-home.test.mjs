import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { createApp } from '../../../server/index.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

test('管理统计从需求池进入和直接刷新各读一次，权限收回后最近更新与数量同步变化', { timeout: 40_000 }, async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords });
  t.after(() => closeBrowserApp(app));
  const project = app.store.records().find(row => row.id === 'PRJ-A');
  project.updatedAt = '2026-12-05T00:00:00Z';
  app.store.save([project]);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  await page.context().addCookies([{ url, name: 'rd_session', value: app.store.createSession({ id: 'viewer' }) }]);
  await page.goto(url);
  const pool = page.getByRole('heading', { name: '需求池', exact: true });
  await pool.waitFor();
  const reads = [];
  app.server.prependListener('request', req => {
    if (!req.url.startsWith('/api/state?')) return;
    const params = new URL(req.url, url).searchParams;
    reads.push([params.get('module'), params.get('from')]);
  });
  const openHome = () => openSidebarItem(page, '平台能力', '管理统计');
  const latest = page.locator('.focus-row').first();
  const projects = page.locator('.home-metrics button').filter({ hasText: '在管项目' }).locator('strong');
  await openHome();
  const row = await latest.innerText();
  assert.ok(row.includes(project.data.nameZh) && row.includes('林悦') && row.includes('执行中'));
  const count = Number(await projects.innerText());
  assert.deepEqual(reads, [['home', 'D02']]);

  reads.length = 0;
  await page.reload();
  assert.equal(await latest.innerText(), row);
  assert.equal(Number(await projects.innerText()), count);
  assert.deepEqual(reads, [['home', null]]);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').find(entry =>
    entry.name.includes('/api/state?'))?.initiatorType), 'link');

  await openSidebarItem(page, '研发交付', '需求管理');
  await pool.waitFor();
  project.data.securityLevel = 'restricted';
  app.store.save([project]);
  await openHome();
  assert.ok(Number(await projects.innerText()) < count);
  assert.equal(await page.locator('.focus-row').filter({ hasText: project.data.nameZh }).count(), 0);
  const title = await latest.locator('strong').innerText();
  await latest.click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
});
