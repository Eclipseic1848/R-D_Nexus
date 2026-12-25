import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { shanghaiDate } from '../../../src/api/api.js';

test('业务列表按类显示结论、金额、预约和工时，手机保留决定所需的信息', { timeout: 45_000 }, async () => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  try {
    const result = app.store.records().find(item => item.id === 'RESULT-017-1');
    app.store.save(['FAIL', 'BLOCKED'].map(resultCode => {
      const id = `TEST-RESULT-${resultCode}`;
      return { ...result, id, data: { ...result.data, entityId: id, nameZh: `执行结论核对 ${resultCode}`, resultCode } };
    }));
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app, { viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10_000);
    await page.goto('http://127.0.0.1:' + app.server.address().port);
    await page.getByLabel('账号', { exact: true }).fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const tab = name => page.getByRole('tab', { name });
    const table = page.locator('.management-table');
    const row = id => table.locator('tr[data-record-id="' + id + '"]');
    const open = async (group, menu, name) => {
      if ((await page.viewportSize()).width < 700) await page.getByRole('button', { name: '打开导航' }).click();
      await openSidebarItem(page, group, menu);
      if (name) await tab(name).click();
    };
    await open('研发交付', '测试质量', /^执行与结果/);
    const name = row('TEST-RESULT-BLOCKED').getByRole('cell').first();
    const search = page.getByRole('textbox', { name: '搜索当前记录' });
    assert.doesNotMatch(await name.innerText(), /TEST-RESULT-BLOCKED/);
    assert.equal(await name.locator('.object-name').getAttribute('title'), '编号 TEST-RESULT-BLOCKED');
    assert.match(await name.innerText(), /已冻结/);
    await search.fill('test-result-blocked');
    await name.getByText('编号 TEST-RESULT-BLOCKED', { exact: false }).waitFor();
    await search.fill('执行结论核对');
    await row('TEST-RESULT-FAIL').waitFor();
    assert.doesNotMatch(await name.innerText(), /TEST-RESULT-BLOCKED/);
    await search.clear();
    await row('RESULT-017-1').waitFor();
    const headers = await table.getByRole('columnheader').allTextContents();
    assert.equal(headers[0], '名称');
    const conclusion = headers.indexOf('执行结论');
    assert.ok(conclusion > 0);
    assert.equal(await row('RESULT-017-1').getByRole('cell').nth(conclusion).innerText(), '通过');
    assert.equal(await row('TEST-RESULT-FAIL').getByRole('cell').nth(conclusion).innerText(), '未通过');
    assert.equal(await row('TEST-RESULT-BLOCKED').getByRole('cell').nth(conclusion).innerText(), '受阻');
    await open('组织与资源', '资源采购', /^采购申请与订单/);
    await row('REC-PROCUREMENT-LINE-001').getByRole('cell', { name: '800 CNY', exact: true }).waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    await open('研发交付', '项目管理', /^任务/);
    const task = app.store.records().find(item => item.id === 'TASK-031');
    const owner = app.store.records().find(item => item.id === task.data.ownedBy);
    await row(task.id).locator('.management-mobile-fields').getByText('负责人', { exact: true }).waitFor();
    assert.doesNotMatch(await row(task.id).getByRole('cell').first().innerText(), /TASK-031/);
    await row(task.id).locator('.management-mobile-fields').getByRole('button', { name: owner.data.nameZh, exact: true }).waitFor();
    await open('经营管理', '成本价值', /^实际成本/);
    const compact = id => row(id).locator('.management-mobile-fields');
    await compact('REC-COST-RECORD-001').getByText('126,000 CNY', { exact: true }).waitFor();
    await compact('REC-COST-RECORD-001').getByRole('button', { name: '2026年11月' }).waitFor();
    const filter = page.getByRole('button', { name: /^筛选/ });
    const states = page.getByRole('combobox', { name: '状态筛选' });
    assert.equal(await states.isVisible(), false);
    await filter.click();
    await states.selectOption('草稿');
    assert.match(await filter.innerText(), /1/);
    await filter.click();
    await compact('REC-COST-RECORD-001').getByText('126,000 CNY', { exact: true }).waitFor();
    await open('组织与资源', '资源采购', /^资源预约/);
    await compact('REC-RESOURCE-ALLOCATION-001').getByText('2026-11-12 至 2026-11-13', { exact: true }).waitFor();
    await open(null, '工作填报', /^工作日报/);
    await compact('LOG-CHEN-1110').getByText('6.5 人时', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  } finally {
    await browser?.close();
    await app.close();
  }
});

test('手填日报带入本人和上海日期，风险跟踪间隔用中文单位录入旧格式回读', { timeout: 45_000 }, async () => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  try {
    const risk = app.store.records().find(item => item.type === 'Risk' && !item.frozen);
    app.store.save([{ ...risk, data: { ...risk.data, trackingInterval: 'P1M2DT3H' } }]);
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app, { viewport: { width: 1440, height: 900 }, timezoneId: 'America/Los_Angeles' });
    page.setDefaultTimeout(10_000);
    const login = async name => {
      await page.getByLabel('账号', { exact: true }).fill(name);
      await page.getByLabel('密码', { exact: true }).fill(password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
    };
    await page.goto('http://127.0.0.1:' + app.server.address().port);
    await login('member');
    const nav = page.getByRole('navigation', { name: '主导航' });
    await nav.getByRole('button', { name: '工作填报', exact: true }).click();
    await page.getByRole('button', { name: '填写日报', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.getByLabel('填报人员').inputValue(), app.store.accounts().find(account => account.username === 'member').personId);
    assert.equal(await dialog.getByLabel('工作日期').inputValue(), shanghaiDate());
    const unit = dialog.getByLabel('工时单位');
    assert.equal(await unit.inputValue(), 'person-hour');
    assert.equal(await unit.locator('option:checked').innerText(), '人时');
    await dialog.getByRole('button', { name: '关闭弹窗' }).click();
    await openSidebarItem(page, '我的账户', '退出登录');

    await login('admin');
    await openSidebarItem(page, '研发交付', '项目管理');
    await page.getByRole('tab', { name: /^风险/ }).click();
    const row = page.locator('tr[data-record-id="' + risk.id + '"]');
    await row.getByRole('button', { name: '编辑 ' + risk.data.nameZh, exact: true }).click();
    const interval = dialog.getByLabel('跟踪间隔');
    assert.equal(await interval.inputValue(), '1个月2天3小时');
    await interval.fill('两周');
    assert.equal(await interval.evaluate(field => field.validity.customError), true);
    await interval.fill('2周');
    await dialog.getByRole('button', { name: '保存风险', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(app.store.records().find(item => item.id === risk.id).data.trackingInterval, 'P14D');
    await row.getByRole('button', { name: risk.data.nameZh, exact: true }).click();
    await page.getByText('14天', { exact: true }).waitFor();
  } finally {
    await browser?.close();
    await app.close();
  }
});
