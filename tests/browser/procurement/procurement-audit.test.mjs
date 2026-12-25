import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('采购申请保留人工录入，换标的解除旧询价，历史和审计使用相同动作名', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const itemId = 'REC-MATERIAL-SPEC-001';
  const nextItemId = 'SPEC-PROCUREMENT-NEXT';
  const seed = () => {
    const records = seedRecords();
    const createdAt = new Date().toISOString();
    for (const [id, type, data] of [
      [nextItemId, 'MaterialSpec', { nameZh: '巡检手持终端规格' }],
      ['PRICE-PROCUREMENT-CHECK', 'PriceRecord', { nameZh: '主控板询价', priceFor: itemId, priceSupplier: 'ORG-HUASU',
        unitCode: '块', currency: 'CNY', unitPrice: 800, scopeKey: '巡检采购', effectiveFrom: '2020-01-01' }],
    ]) {
      records.push({ id, type, version: 1, archived: false, frozen: false, createdAt, updatedAt: createdAt, data: { ...data, entityId: id } });
    }
    return records;
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(7000);
  const button = name => page.getByRole('button', { name, exact: true });
  const line = index => page.getByRole('group', { name: '明细 ' + index, exact: true });
  const field = (index, name) => line(index).getByLabel(name, { exact: true });
  const title = '巡检终端补充采购';
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await openSidebarItem(page, '组织与资源', '资源采购');
  const priceFile = await page.request.post(new URL('/api/files', page.url()).href, { data: { recordId: 'PRICE-PROCUREMENT-CHECK',
    name: '主控板询价单.txt', content: Buffer.from('主控板含税单价 800 元/块', 'utf8').toString('base64') } });
  assert.equal(priceFile.status(), 201);
  await page.getByRole('tab', { name: /^采购申请与订单/u }).click();
  await page.locator('.management-toolbar').getByRole('button', { name: '准备采购申请', exact: true }).click();
  await page.getByLabel('申请标题').fill(title);
  await page.getByLabel('采购用途').fill('补充联调与巡检用设备');
  const values = { 明细名称: '巡检终端组件', 采购数量: '1', 计量单位: '台', 币种: 'CNY', 预算单价: '1200', 金额依据说明: '单台采购估算' };
  for (const [label, value] of Object.entries(values)) await field(1, label).fill(value);
  await field(1, '采购标的').selectOption(itemId);
  await button('添加采购明细').click();
  await field(2, '采购标的').selectOption(nextItemId);
  for (const [label, value] of Object.entries(values)) {
    assert.equal(await field(1, label).inputValue(), value);
    if (label !== '明细名称') await field(2, label).fill(value);
  }
  await line(1).getByRole('region', { name: '规格资料' }).waitFor();
  await line(2).getByRole('region', { name: '规格资料' }).waitFor();
  const saved = page.waitForResponse(response => response.url().endsWith('/api/procurement-preparation/save'));
  await button('确认并保存申请').click();
  const result = await saved;
  assert.equal(result.status(), 200, await result.text());
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  const detail = page.url();
  await button('准备采购申请').click();
  for (const [label, value] of Object.entries(values)) assert.equal(await field(1, label).inputValue(), value);
  await line(1).getByRole('button', { name: '采用此询价' }).click();
  assert.equal(await field(1, '预算单价').inputValue(), '800');
  const original = line(1).getByRole('link', { name: '下载 主控板询价单.txt' });
  assert.equal((await page.request.get(new URL(await original.getAttribute('href'), page.url()).href)).status(), 200);
  assert.equal(await line(1).getByText('补充询价原件').count(), 0);
  await field(1, '采购标的').selectOption(nextItemId);
  for (const label of ['预算单价', '计量单位', '币种']) assert.equal(await field(1, label).inputValue(), '');
  assert.equal(await field(2, '预算单价').inputValue(), '1200');

  const entry = await page.evaluate(async () => {
    const response = await fetch('/api/records', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'Document', data: { nameZh: '巡检交班核对单' } }),
    });
    return response.json();
  });
  assert.ok(entry.record?.id, JSON.stringify(entry));
  const recordUrl = new URL(detail);
  recordUrl.hash = encodeURIComponent('record/' + entry.record.id);
  await page.goto(recordUrl.href);
  await page.reload();
  await button('删除').click();
  await button('确认删除').click();
  await openSidebarItem(page, '数据与治理', '回收站');
  const row = page.getByRole('row').filter({ hasText: '巡检交班核对单' });
  await row.getByRole('button', { name: '恢复 ' + '巡检交班核对单', exact: true }).click();
  const restored = page.waitForResponse(response => response.url().endsWith('/restore'));
  await button('确认恢复').click();
  assert.equal((await restored).status(), 200);
  await page.goto(recordUrl.href);
  await page.reload();
  await page.getByRole('tab', { name: '历史记录' }).click();
  for (const label of ['新建档案', '删除记录', '恢复记录']) await page.getByText(label, { exact: true }).waitFor();

  await openSidebarItem(page, '数据与治理', '操作审计');
  await page.getByLabel('搜索审计记录').fill('删除记录');
  await page.getByRole('row').filter({ hasText: '巡检交班核对单' }).getByRole('cell', { name: '删除记录', exact: true }).waitFor();
  await page.getByLabel('搜索审计记录').clear();
  await page.getByLabel('筛选操作类型').selectOption({ label: '恢复记录' });
  await page.getByRole('row').filter({ hasText: '巡检交班核对单' }).getByRole('cell', { name: '恢复记录', exact: true }).waitFor();
});
