import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';

async function workspace(t) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 820 } });
  page.setDefaultTimeout(7000);
  const button = name => page.getByRole('button', { name, exact: true });
  const login = async username => {
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button('登录').click();
  };
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  return { app, page, button, login };
}

async function fitsPanel(locator) {
  await locator.first().waitFor();
  assert.ok(await locator.evaluateAll(elements => elements.every(element => {
    const bounds = element.getBoundingClientRect();
    const panel = element.closest('.panel').getBoundingClientRect();
    return bounds.left >= panel.left && bounds.right <= panel.right && bounds.width > 0;
  })));
}

test('业务对象切换窄屏后可核对治理和新增，约束表独立滚动', { timeout: 35_000 }, async t => {
  const { page, login, button } = await workspace(t);
  await login('admin');
  await openSidebarItem(page, '平台能力', '本体中心');
  const actions = page.locator('.class-detail .heading-actions button');
  for (const width of [768, 701, 700, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await fitsPanel(actions);
    assert.equal(await actions.count(), 2);
    const table = page.locator('.model-fields');
    await fitsPanel(table);
    if (width <= 390) assert.ok(await table.evaluate(el => {
      el.scrollLeft = 50;
      return el.scrollLeft === 50 && getComputedStyle(el).overflowX === 'auto';
    }));
  }
  await button('核对治理影响').click();
  await button('返回本体中心').click();
  await button('新增需求').click();
  await page.getByRole('dialog').waitFor();
});

test('基础档案新增菜单可退出，核对治理后回到同一筛选、页码和按钮', { timeout: 35_000 }, async t => {
  const { page, login, button } = await workspace(t);
  await login('admin');
  await openSidebarItem(page, '数据与治理', '数据治理');
  await page.getByRole('tab', { name: /^基础档案/u }).click();
  const more = button('其他新增类型'), options = page.locator('.create-options');
  const search = page.getByRole('textbox', { name: '搜索当前记录' });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await more.click();
    await fitsPanel(options);
    await options.locator('button').first().press('Escape');
    await more.and(page.locator(':focus')).waitFor();
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    await more.click();
    await options.locator('button').last().press('Tab');
    await search.and(page.locator(':focus')).waitFor();
    assert.equal(await options.count(), 0);
    await more.click();
    await more.press('Shift+Tab');
    assert.equal(await options.count(), 0);
    await more.click();
    await page.locator('.management-toolbar h2').click();
    assert.equal(await options.count(), 0);
  }
  await search.fill('状态');
  await button('下一页').click();
  const source = page.url();
  const review = page.locator('.management-toolbar').getByRole('button', { name: '核对治理影响' });
  await review.click();
  await button('返回数据治理').click();
  await review.and(page.locator(':focus')).waitFor();
  assert.equal(await search.inputValue(), '状态');
  assert.equal(page.url(), source);
  await more.click();
  await options.locator('button').first().click();
  await page.getByRole('dialog').waitFor();
  assert.equal(await options.count(), 0);
});

test('手机展开账户后切换短横屏，主导航和账户操作均可滚动到达', { timeout: 35_000 }, async t => {
  const { page, login, button } = await workspace(t);
  await login('manager');
  await page.setViewportSize({ width: 390, height: 820 });
  await button('打开导航').click();
  const account = button('我的账户');
  await account.click();
  for (const [width, height] of [[667, 320], [812, 375], [844, 390]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await account.getAttribute('aria-expanded'), 'true');
    await page.waitForFunction(() => document.querySelector('.sidebar-account-toggle').getBoundingClientRect().bottom <= innerHeight);
    for (const item of [button('研发交付'), button('退出登录'), account]) {
      await item.scrollIntoViewIfNeeded();
      const box = await item.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= height);
      await item.click({ trial: true });
    }
  }
  await account.press('Tab');
  await button('我的记忆').and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await account.getAttribute('aria-expanded'), 'false');
  await account.and(page.locator(':focus')).waitFor();
});

test('长姓名不会挤出账户表单，导入长文件名可核对、重新选择或取消', { timeout: 35_000 }, async t => {
  const { app, page, login, button } = await workspace(t);
  const viewer = app.store.accounts().find(account => account.username === 'viewer');
  const name = 'ResearchCenterPlatformIntegrationAndAcceptance';
  app.store.saveAccount({ ...viewer, name, expiresAt: null, managementOrgId: null });
  await login('admin');
  await openSidebarItem(page, '数据与治理', '账户管理');
  const row = page.locator('.account-list article').filter({ hasText: name });
  await row.waitFor();
  for (const width of [701, 768, 1024]) {
    await page.setViewportSize({ width, height: 820 });
    await fitsPanel(page.locator('.account-form input:not([type="hidden"]),.account-form select'));
    await fitsPanel(row.locator('b,button'));
  }
  await row.getByRole('button', { name: '编辑' }).click();
  assert.equal(await page.getByLabel('姓名', { exact: true }).inputValue(), name);
  await button('取消编辑').click();
  await openSidebarItem(page, '数据与治理', '数据管理');
  const file = page.getByLabel('选择导入文件', { exact: true });
  const read = (sourceName, value) => ({ name: sourceName, mimeType: 'application/json', buffer: Buffer.from(value) });
  const filename = name + name + '.json';
  await file.setInputFiles(read(filename, '[]'));
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await fitsPanel(page.getByRole('status').filter({ hasText: filename }));
  }
  const replace = page.getByLabel('重新选择文件', { exact: true });
  await replace.setInputFiles([]);
  assert.equal(await page.getByLabel('导入内容').inputValue(), '[]');
  await replace.setInputFiles(read('新档案.json', '{"records":[]}'));
  await page.getByRole('status').filter({ hasText: '新档案.json' }).waitFor();
  assert.equal(await page.getByLabel('导入内容').inputValue(), '{"records":[]}');
});

test('切换需要保留的账户授权前让经办人决定，搜索按卡片的授权状态匹配', { timeout: 35_000 }, async t => {
  const { app, page, login, button } = await workspace(t);
  const accounts = app.store.accounts();
  const expired = accounts.find(item => item.username === 'viewer');
  const inactive = accounts.find(item => item.username === 'member');
  for (const account of [{ ...expired }, { ...inactive, active: false }]) {
    app.store.saveAccount({ ...account, expiresAt: '2025-01-01T00:00:00.000Z', managementOrgId: null });
  }
  await login('admin');
  await openSidebarItem(page, '数据与治理', '账户管理');
  const row = username => page.locator('.account-list article').filter({ has: page.getByText(new RegExp('^' + username + ' · ')) });
  const edit = username => row(username).getByRole('button', { name: '编辑', exact: true });
  const search = page.getByRole('searchbox', { name: '查找账户' });
  await search.fill('授权已到期');
  await row('viewer').getByText(/授权已到期/u).waitFor();
  assert.equal(await row('member').count(), 0);
  await search.fill('已停用');
  await row('member').getByText(/已停用/u).waitFor();
  assert.equal(await row('viewer').count(), 0);
  await search.fill('已启用');
  await row('manager').getByText(/已启用/u).waitFor();
  assert.equal(await row('viewer').count(), 0);
  await search.clear();
  await edit('viewer').click();
  const name = page.getByLabel('姓名', { exact: true });
  await name.fill('验收时保留的授权编辑');
  await edit('manager').click();
  const confirm = page.getByRole('dialog', { name: '切换编辑账户？' });
  await confirm.getByRole('button', { name: '继续编辑' }).click();
  assert.equal(await name.inputValue(), '验收时保留的授权编辑');
  await edit('viewer').click();
  assert.equal(await name.inputValue(), '验收时保留的授权编辑');
  await edit('manager').click();
  await confirm.getByRole('button', { name: '放弃修改并切换' }).click();
  await edit('viewer').click();
  assert.equal(await name.inputValue(), expired.name);
  await name.fill('已保存的授权编辑');
  await button('保存授权').click();
  await row('viewer').getByText('已保存的授权编辑', { exact: true }).waitFor();
  await edit('viewer').click();
  assert.equal(await name.inputValue(), '已保存的授权编辑');
  await name.fill('退出时尚未保存的授权编辑');
  await openSidebarItem(page, '我的账户', '退出登录');
  await login('manager');
  await page.getByRole('navigation', { name: '主导航' }).waitFor();
  assert.equal(await name.count(), 0);
  await openSidebarItem(page, '我的账户', '退出登录');
  await login('admin');
  await openSidebarItem(page, '数据与治理', '账户管理');
  await edit('viewer').click();
  assert.equal(await name.inputValue(), '已保存的授权编辑');
});

test('桌面和窄屏导入核对移到标题并恢复原按钮、行和勾选项', { timeout: 35_000 }, async t => {
  const { page, login, button } = await workspace(t);
  await login('admin');
  await openSidebarItem(page, '数据与治理', '数据管理');
  const records = Array.from({ length: 18 }, (_, index) => {
    const id = 'REQ-UX-IMPORT-' + (index + 1);
    return { type: 'Requirement', id, data: { entityId: id, nameZh: '治理验收需求 ' + (index + 1) } };
  });
  await page.getByLabel('导入内容', { exact: true }).fill(JSON.stringify(records));
  await button('检查导入文件').click();
  const picker = page.getByLabel('待核对记录');
  const rowCheck = page.getByRole('checkbox', { name: '选择治理验收需求 1', exact: true });
  await rowCheck.uncheck();
  await picker.selectOption('1');
  const opener = button('核对治理影响').and(page.locator('.import-result button'));
  const heading = page.getByRole('heading', { name: '核对治理影响', level: 1 });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await opener.press('Enter');
    await page.getByRole('heading', { name: '核对发现', exact: true }).waitFor();
    await heading.and(page.locator(':focus')).waitFor();
    const box = await heading.boundingBox();
    assert.ok(box.y >= 64 && box.y + box.height <= 820);
    await button('返回导入预检').press('Enter');
    await opener.and(page.locator(':focus')).waitFor();
    assert.equal(await picker.inputValue(), '1');
    assert.equal(await rowCheck.isChecked(), false);
    await button('导入 17 条').waitFor();
  }
});

test('申报和研发价值依据读取失败后从原页重试，已不可访问时保留返回入口', { timeout: 35_000 }, async t => {
  const { page, login, button } = await workspace(t);
  await login('manager');
  for (const item of [
    { group: '研发交付', module: '知识成果', tab: /^成果申报/u, action: '核对申报材料',
      path: 'application-preparation', retry: '重新读取申报材料', ready: '申报事项', back: '返回申报详情' },
    { group: '经营管理', module: '成本价值', tab: /^价值测算与确认/u, action: '测算研发价值',
      path: 'value-measurement', retry: '重新读取测算依据', ready: '测算依据', back: '返回测算档案' },
  ]) {
    await openSidebarItem(page, item.group, item.module);
    await page.getByRole('tab', { name: item.tab }).click();
    const pattern = '**/api/records/*/' + item.path;
    let initialLoads = 0;
    await page.route(pattern, async route => {
      if (++initialLoads === 1) await route.fulfill({ status: 503, json: { error: '依据读取暂不可用' } });
      else await route.continue();
    });
    await button(item.action).first().click();
    await page.getByRole('alert').filter({ hasText: '依据读取暂不可用' }).waitFor();
    const opened = page.url();
    await button(item.retry).click();
    await page.getByRole('heading', { name: item.ready, exact: true }).waitFor();
    assert.equal(initialLoads, 2);
    assert.equal(page.url(), opened);
    await page.unroute(pattern);
    await page.route(pattern, route => route.fulfill({ status: 404, json: { error: '记录已不可访问' } }), { times: 1 });
    await page.reload();
    await page.getByRole('alert').filter({ hasText: '记录已不可访问' }).waitFor();
    assert.equal(await button(item.retry).count(), 0);
    await button(item.back).waitFor();
  }
});

test('登录页的空输入、焦点和失败后的输入边界在两种尺寸均清楚', { timeout: 35_000 }, async t => {
  const { page, button } = await workspace(t);
  const contrast = () => page.locator('.login-form input').evaluateAll(fields => {
    const lum = color => {
      const channels = color.match(/\d+/gu).slice(0, 3).map(Number).map(n => n / 255);
      const [r, g, b] = channels.map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const outside = getComputedStyle(document.querySelector('.login-page')).backgroundColor;
    return fields.flatMap(field => {
      const style = getComputedStyle(field);
      return [ratio(style.borderTopColor, outside), ratio(style.borderTopColor, style.backgroundColor)];
    });
  });
  await button('登录').waitFor();
  const username = page.getByLabel('账号', { exact: true });
  const password = page.getByLabel('密码', { exact: true });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 820 });
    assert.equal(await username.inputValue(), '');
    assert.equal(await password.inputValue(), '');
    assert.ok((await contrast()).every(ratio => ratio >= 3));
    await username.focus();
    assert.ok((await contrast()).every(ratio => ratio >= 3));
    await page.keyboard.press('Tab');
    await password.and(page.locator(':focus')).waitFor();
    assert.ok((await contrast()).every(ratio => ratio >= 3));
  }
  await username.fill('ux-new-user');
  await password.fill(randomBytes(18).toString('base64url'));
  await button('登录').click();
  await page.getByRole('alert').waitFor();
  assert.ok((await contrast()).every(ratio => ratio >= 3));
});
