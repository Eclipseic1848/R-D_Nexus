import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';

async function workspace(run) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + app.server.address().port;
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await browser.newPage({ viewport: { width: 1366, height: 840 } });
    const login = async (name = 'admin') => {
      await page.getByLabel('账号', { exact: true }).fill(name);
      await page.getByLabel('密码', { exact: true }).fill(password);
      await page.getByRole('button', { name: '登录', exact: true }).click();
    };
    await run({ app, page, url, login });
  } finally {
    await browser?.close();
    await app.close();
  }
}

test('需求池刷新一次取得首屏；切回窗口合并读取，保存后的新结果不被旧响应覆盖', { timeout: 45_000 }, () => workspace(async ({ app, page, url, login }) => {
  const hits = [];
  app.server.prependListener('request', req => hits.push(req.url));
  await page.goto(url);
  await login();
  const pool = page.getByRole('heading', { name: '需求池', exact: true });
  await pool.waitFor();
  hits.length = 0;
  await page.reload();
  await pool.waitFor();
  assert.deepEqual(hits.filter(path => path.startsWith('/api/')), ['/api/state?includeCatalog=1']);
  assert.ok(!hits.some(path => path.includes('PlatformPages')));
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').find(entry =>
    entry.name.endsWith('/api/state?includeCatalog=1'))?.initiatorType), 'link');

  const captured = Promise.withResolvers(), release = Promise.withResolvers(), delivered = Promise.withResolvers();
  let requests = 0;
  await page.route('**/api/state', async route => {
    if (++requests > 1) return route.continue();
    const old = await route.fetch();
    captured.resolve();
    await release.promise;
    await route.fulfill({ response: old });
    delivered.resolve();
  });
  const name = '窗口切回后新登记的需求';
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await captured.promise;
    await page.evaluate(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(requests, 1);
    await page.getByRole('button', { name: '新建需求', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: /需求标题/ }).fill(name);
    await dialog.getByRole('button', { name: '保存需求', exact: true }).click();
    await page.getByText(name, { exact: true }).first().waitFor();
    assert.equal(requests, 2);
  } finally { release.resolve(); }
  await delivered.promise;
  await page.waitForLoadState('networkidle');
  assert.equal(await page.getByText(name, { exact: true }).first().isVisible(), true);
}));

test('商机关联候选可用方向键勾选，按一次 Tab 继续填写下一个字段', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  await page.getByRole('button', { name: '客户经营', exact: true }).click();
  await page.getByRole('button', { name: '新建商机', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('商机名称').fill('无障碍键盘路径');
  const customer = dialog.getByRole('searchbox', { name: '搜索客户', exact: true });
  const candidates = dialog.getByRole('group', { name: /^可选客户，/u });
  assert.ok(await candidates.getByRole('checkbox').count() > 2);
  assert.equal(await candidates.locator('input[tabindex="0"]').count(), 1);
  await customer.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const second = candidates.getByRole('checkbox').nth(1);
  assert.ok(await second.evaluate(input => input === document.activeElement));
  await page.keyboard.press('Space');
  assert.equal(await second.isChecked(), true);
  await page.keyboard.press('Space');
  assert.equal(await second.isChecked(), false);
  await customer.fill('华苏科技');
  await customer.press('ArrowDown');
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  const description = dialog.getByLabel('客户问题与合作机会');
  assert.ok(await description.evaluate(input => input === document.activeElement));
  await page.keyboard.insertText('已补录客户沟通事项');
  const save = dialog.getByRole('button', { name: '保存商机', exact: true });
  await save.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  const result = app.store.records().find(item => item.type === 'Opportunity' && item.data.nameZh === '无障碍键盘路径');
  assert.deepEqual(result?.data.hasCustomer, ['ORG-HUASU']);
  assert.equal(result?.data.description, '已补录客户沟通事项');
}));

test('查找需求、关表单、手机办理和归档回查保持完整流程', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  const sample = app.store.records().find(item => item.id === 'REQ-017');
  for (const [id, nameZh] of [['REQ-UX-71', '通知模板导出'], ['REQ-UX-710', '客户进度推送']]) {
    app.store.save([{ ...sample, id, data: { ...sample.data, entityId: id, nameZh }, frozen: false, archived: false }]);
  }
  app.store.audit('admin', 'record.update', 'REQ-UX-710', '成功', '提及 REQ-UX-71');
  app.store.audit('admin', 'record.update', 'REQ-UX-710', '成功', '共同办理', ['REQ-UX-710', 'REQ-UX-71']);
  for (let index = 0; index < 322; index++) app.store.audit('admin', 'record.update', 'PRJ-A', '成功', '项目核对');
  await page.goto(url + '/#%');
  await login();
  await page.getByRole('button', { name: '返回需求池' }).click();
  const nav = page.getByRole('navigation', { name: '主导航' });
  assert.equal(await nav.getByRole('button', { name: '需求管理', exact: true }).getAttribute('aria-current'), 'page');
  await page.getByRole('button', { name: '新建需求', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const name = dialog.getByRole('textbox', { name: /需求标题/ });
  await name.fill('原始填写');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '继续填写' }).click();
  assert.equal(await name.inputValue(), '原始填写');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await nav.getByRole('button', { name: '管理统计', exact: true }).click();
  await nav.getByRole('button', { name: '需求管理', exact: true }).click();
  await page.getByRole('button', { name: '新建需求', exact: true }).first().click();
  await name.fill('后退前输入的需求');
  await page.evaluate(() => window.history.back());
  await dialog.getByRole('button', { name: '继续填写' }).click();
  assert.equal(await name.inputValue(), '后退前输入的需求');
  await page.waitForFunction(() => document.activeElement?.id === 'field-nameZh');
  await page.evaluate(() => window.history.back());
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await page.getByRole('heading', { name: '管理统计', exact: true }).waitFor();
  await page.goto(url + '/#record/REQ-017');
  await page.getByRole('button', { name: '申请需求变更', exact: true }).first().click();
  const reason = dialog.locator('textarea').first();
  await reason.fill('变更需要补充验收范围');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '继续填写' }).click();
  assert.equal(await reason.inputValue(), '变更需要补充验收范围');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.goto(url + '/#record/REQ-UX-71?view=history');
  await page.getByText('共同办理', { exact: true }).waitFor();
  assert.equal(await page.getByText('提及 REQ-UX-71', { exact: true }).count(), 0);
  assert.match(await page.title(), /通知模板导出/);
  await page.goto(url + '/#record/REQ-UX-710?view=actions');
  await page.getByRole('button', { name: '归档对象', exact: true }).click();
  await dialog.getByRole('button', { name: '确认归档' }).click();
  await page.getByRole('heading', { name: '历史与追溯' }).waitFor();
  await page.getByRole('tabpanel', { name: '历史记录' }).getByText('归档客户进度推送', { exact: true }).waitFor();
  await nav.getByRole('button', { name: '需求管理', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索当前记录' }).fill('REQ-UX-710');
  await page.getByRole('checkbox', { name: '包含已归档' }).check();
  await page.getByRole('button', { name: '客户进度推送', exact: true }).waitFor();
  await page.getByRole('button', { name: '搜索业务对象' }).click();
  await page.getByRole('textbox', { name: '搜索当前记录' }).fill('REQ-UX-710');
  await page.getByRole('checkbox', { name: '包含已归档' }).check();
  await page.getByRole('button', { name: '客户进度推送', exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + '/#record/REQ-017');
  await page.locator('.record-primary-action').first().waitFor();
  const box = await page.locator('.record-primary-action').first().boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole('button', { name: '打开导航' }).click();
  await page.getByRole('button', { name: '退出登录' }).click();
  const loginButton = page.getByRole('button', { name: '登录', exact: true });
  await loginButton.waitFor();
  const buttonBox = await loginButton.boundingBox();
  assert.ok(buttonBox.y + buttonBox.height <= 568);
}));

test('登录后重读、退出重试、操作审计回查和本体页签可从原入口办理', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  for (let index = 0; index < 24; index++) app.store.audit('admin', 'record.update', 'REQ-017', '成功', '更新需求');
  let failed = false;
  await page.goto(url + '/#audit');
  await page.getByRole('textbox', { name: '账号', exact: true }).waitFor();
  await page.route('**/api/state?includeCatalog=1', route => {
    if (failed) return route.continue();
    failed = true;
    return route.abort();
  });
  await login();
  await page.getByRole('button', { name: '重新读取工作区' }).click();
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.waitFor();
  const query = page.getByRole('textbox', { name: '搜索审计记录' });
  await query.fill('REQ-017');
  await page.getByRole('combobox', { name: '筛选操作类型' }).selectOption('record.update');
  await page.getByRole('button', { name: '下一页' }).click();
  await page.getByText('2 / 2', { exact: true }).waitFor();
  await page.locator('tbody button').first().click();
  await page.getByRole('button', { name: '返回操作审计' }).click();
  await page.getByText('2 / 2', { exact: true }).waitFor();
  assert.equal(await query.inputValue(), 'REQ-017');
  await nav.getByRole('button', { name: '本体中心' }).click();
  const classes = page.getByRole('tab', { name: /^业务对象/ });
  const relations = page.getByRole('tab', { name: /^对象关系/ });
  await classes.focus();
  await classes.press('ArrowRight');
  assert.ok(await relations.evaluate(el => el === document.activeElement));
  await relations.press('Enter');
  assert.equal(await relations.getAttribute('aria-selected'), 'true');
  await page.route('**/api/logout', route => route.abort());
  await page.getByRole('button', { name: '退出登录' }).click();
  await page.getByRole('alert').filter({ hasText: '当前仍已登录' }).waitFor();
  await page.unroute('**/api/logout');
  await page.getByRole('button', { name: '退出登录' }).click();
  await page.getByRole('button', { name: '登录', exact: true }).waitFor();
}));

test('人员编号可逐行填报，同一标签切换账号后清空编辑窗口', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  await page.getByRole('button', { name: '组织人才', exact: true }).click();
  await page.getByRole('button', { name: '新建人员', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('姓名').fill('多编号核对人员');
  const code = dialog.getByLabel('人员编号');
  await code.pressSequentially('A01');
  await code.press('Enter');
  await code.pressSequentially('A02');
  assert.equal(await code.inputValue(), 'A01\nA02');
  await code.fill('A01\n\nA02\nA03');
  await code.press('End');
  await code.press('Shift+Home');
  await code.press('Backspace');
  await dialog.getByRole('button', { name: '保存人员', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const person = app.store.records().find(item => item.type === 'Person' && item.data.nameZh === '多编号核对人员');
  assert.deepEqual(person?.data.businessCode, ['A01', 'A02']);
  await page.getByRole('button', { name: '编辑人员', exact: true }).click();
  await dialog.getByLabel('姓名').fill('管理员未保存表单');
  await page.context().clearCookies();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByLabel('账号', { exact: true }).waitFor();
  await login('viewer');
  await page.getByRole('navigation', { name: '主导航' }).waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.getByText('管理员未保存表单', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '编辑人员', exact: true }).count(), 0);
  await page.getByRole('button', { name: '退出登录' }).click();
  await page.getByLabel('账号', { exact: true }).waitFor();
  await login();
  await page.getByRole('button', { name: '编辑人员', exact: true }).waitFor();
  assert.equal(await dialog.count(), 0);
}));
