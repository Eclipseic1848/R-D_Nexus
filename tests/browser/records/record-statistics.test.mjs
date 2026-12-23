import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { edgesOf } from '../../../src/api/api.js';
import { catalog } from '../../../server/ontology/catalog.mjs';

test('从预算详情的统计查看同项目、同期间的所有成本组成记录', { timeout: 40_000 }, async () => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  try {
    const cost = app.store.records().find(record => record.id === 'REC-COST-RECORD-001');
    const otherProject = app.store.records().find(record => record.type === 'POCProject');
    const budget = app.store.records().find(record => record.data.nameZh === '协同平台升级项目预算');
    const add = (id, nameZh, changes) => ({ ...cost, id, data: { ...cost.data, entityId: id, nameZh, ...changes } });
    app.store.save([
      add('COST-STAT-01', '同期间验证成本', { amount: 200 }),
      add('COST-STAT-02', '其他归属验证成本', { amountFor: otherProject.id, currency: 'USD', amount: 700 }),
      add('COST-STAT-03', '旧期间验证成本', { inPeriod: null, amount: 800 }),
      { ...add('COST-STAT-04', '已归档成本', { aboutEntity: budget.id, amount: 900 }), archived: true },
    ]);
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app, { viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(10_000);
    await page.goto('http://127.0.0.1:' + app.server.address().port);
    await page.getByLabel('账号', { exact: true }).fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: '打开导航' }).click();
    await openSidebarItem(page, '经营管理', '成本价值');
    await page.getByRole('button', { name: '协同平台升级项目预算', exact: true }).click();
    await page.getByRole('tab', { name: '统计分析' }).click();
    const totals = page.getByRole('tabpanel', { name: '统计分析' });
    await totals.getByText('研发协同平台升级项目 · 2026年11月', { exact: true }).first().waitFor();
    assert.equal(await totals.getByText(/700\.00|800\.00|900\.00/).count(), 0);
    const current = app.store.records().filter(item => !item.deleted && !item.archived);
    const links = edgesOf(current, catalog).filter(edge => edge.source === budget.id || edge.target === budget.id);
    assert.equal(await totals.getByText(`直接关联 ${links.length} 项业务记录。`).count(), 1);
    const group = totals.getByRole('button', { name: /不含税 · 权责 · 2 条组成记录/u });
    await group.click();
    const dialog = page.getByRole('dialog', { name: '组成记录' });
    await dialog.getByRole('button', { name: '需求追溯能力研发人工成本', exact: true }).waitFor();
    assert.equal(await dialog.getByRole('listitem').count(), 2);
    assert.equal(await dialog.getByText(/700\.00|800\.00|900\.00/).count(), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await group.evaluate(node => node === document.activeElement), true);
    await group.click();
    await dialog.getByRole('button', { name: '同期间验证成本', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.getByRole('heading', { name: '同期间验证成本', exact: true }).waitFor();
  } finally {
    await browser?.close();
    await app.close();
  }
});
