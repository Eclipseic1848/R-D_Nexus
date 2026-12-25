import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

async function workspace(run) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + app.server.address().port;
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 840 } });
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

async function downloadListCsv(page) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出', exact: true }).click()]);
  return (await readFile(await file.path(), 'utf8')).split('\r\n');
}

test('退出、同账号重登和切换账号后不下载旧会话的业务导出', { timeout: 45_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url);
  await login('manager');
  await page.evaluate(() => {
    // 延迟成功响应的读取，让退出操作先完成。拦截下载点击避免在测试中创建文件。
    const read = Response.prototype.json;
    Response.prototype.json = async function () {
      const body = await read.call(this);
      if (this.url.endsWith('/api/export')) await new Promise(done => { window.finishExport = done; });
      return body;
    };
    window.exportClicks = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) window.exportClicks.push(this.download);
      else click.call(this);
    };
  });
  for (const [label, next] of [['导出', null], ['下载JSON档案', 'manager'], ['导出', 'viewer']]) {
    if (label === '导出') await openSidebarItem(page, '研发交付', '需求管理');
    else await openSidebarItem(page, '数据与治理', '数据管理');
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.waitForFunction(() => !!window.finishExport);
    await openSidebarItem(page, '我的账户', '退出登录');
    await page.getByLabel('账号', { exact: true }).waitFor();
    if (next) {
      await login(next);
      await page.getByRole('navigation', { name: '主导航' }).waitFor();
    }
    await page.evaluate(() => { window.finishExport(); delete window.finishExport; });
    assert.deepEqual(await page.evaluate(() => window.exportClicks), []);
    if (!next) await login('manager');
  }
}));

test('桌面主导航独立收展，保留岗位入口和草稿，手机仍使用完整抽屉', { timeout: 45000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url);
  await login('member');
  const button = name => page.getByRole('button', { name, exact: true });
  const nav = page.getByRole('navigation', { name: '主导航' });
  const item = name => nav.getByRole('button', { name, exact: true });
  const main = page.getByRole('main');
  await button('开始分析新需求').click();
  const draft = page.getByLabel('需求或追问');
  await draft.fill('保留巡检设备编号');
  const width = (await main.boundingBox()).width;
  const toggle = button('收起主导航');
  assert.ok(await toggle.evaluate(el => el.closest('.sidebar-brand')?.contains(document.querySelector('.brand'))));
  await toggle.press('Enter');
  const expand = button('展开主导航');
  assert.equal(await expand.getAttribute('aria-expanded'), 'false');
  assert.ok((await main.boundingBox()).width >= width + 150);
  assert.equal(await draft.inputValue(), '保留巡检设备编号');
  assert.equal(await item('需求管理').getAttribute('aria-current'), 'page');
  await item('工作填报').hover();
  const label = item('工作填报').getByText('工作填报', { exact: true });
  assert.ok((await label.boundingBox()).x >= (await nav.boundingBox()).width);
  assert.equal(await label.evaluate(node => getComputedStyle(node).clipPath), 'none');
  await item('工作填报').press('Tab');
  assert.equal(await item('研发交付').locator('.sidebar-label').evaluate(node => getComputedStyle(node).clipPath), 'none');
  await item('数据与治理').press('Enter');
  assert.equal(await item('账户管理').count(), 0);
  await item('我的账户').click();
  await item('修改密码').waitFor();
  await item('修改密码').press('Escape');
  assert.ok(await item('我的账户').evaluate(node => document.activeElement === node));
  await item('研发交付').click();
  await item('项目管理').click();
  await item('项目管理').and(page.locator('[aria-current=page]')).waitFor();
  await page.reload();
  await expand.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await expand.isVisible(), false);
  await button('打开导航').click();
  assert.ok((await nav.boundingBox()).width >= 200);
  await item('项目管理').press('Escape');
  await button('打开导航').waitFor();
  await page.setViewportSize({ width: 1366, height: 840 });
  await expand.press('Space');
  assert.equal((await main.boundingBox()).width, width);
  await page.reload();
  await button('收起主导航').waitFor();
}));

test('工作填报固定在顶部，分组可用键盘折叠，详情、刷新和后退跟随业务位置', { timeout: 40_000 }, () => workspace(async ({ page, url, login }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.goto(url);
  await login('member');
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  const nav = page.getByRole('navigation', { name: '主导航' });
  const item = name => nav.getByRole('button', { name, exact: true });
  const research = item('研发交付'), governance = item('数据与治理');
  const pinned = [item('我的工作台'), nav.getByRole('button', { name: /^我的待办/u }), item('工作填报')];
  const positions = () => Promise.all(pinned.map(async link => (await link.boundingBox()).y));
  const top = await positions();
  assert.ok(top[0] < top[1] && top[1] < top[2]);
  assert.equal(await item('需求管理').getAttribute('aria-current'), 'page');
  assert.equal(await research.getAttribute('aria-expanded'), 'true');
  assert.equal(await governance.getAttribute('aria-expanded'), 'false');
  const groupY = (await research.boundingBox()).y;
  await governance.scrollIntoViewIfNeeded();
  assert.ok((await research.boundingBox()).y < groupY, '滚动分组列表可以找到末组');
  assert.deepEqual(await positions(), top);
  await governance.press('Enter');
  assert.equal(await research.getAttribute('aria-expanded'), 'false');
  assert.equal(await governance.getAttribute('aria-expanded'), 'true');
  assert.equal(await item('账户管理').count(), 0);
  assert.equal(await item('需求管理').count(), 0);
  await governance.press('Space');
  assert.equal(await governance.getAttribute('aria-expanded'), 'false');
  assert.equal(await item('数据治理').count(), 0);
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();

  await openSidebarItem(page, '平台能力', '知识库');
  await page.getByRole('heading', { name: '知识库', exact: true }).waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  assert.equal(await research.getAttribute('aria-expanded'), 'true');
  await page.goForward();
  await page.getByRole('heading', { name: '知识库', exact: true }).waitFor();
  assert.equal(await item('知识库').getAttribute('aria-current'), 'page');
  await page.goto(url + '/#record/REQ-017');
  await page.reload();
  await page.getByRole('tab', { name: '业务信息', exact: true }).waitFor();
  assert.equal(await item('需求管理').getAttribute('aria-current'), 'page');

  await page.setViewportSize({ width: 390, height: 650 });
  const toggle = page.getByRole('button', { name: '打开导航', exact: true });
  await toggle.press('Enter');
  await nav.waitFor();
  assert.equal(await research.getAttribute('aria-expanded'), 'true');
  await item('组织与资源').press('Enter');
  await page.keyboard.press('Tab');
  assert.ok(await item('组织人才').evaluate(button => button === document.activeElement));
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: '组织人才', exact: true }).waitFor();
  await page.getByRole('button', { name: '打开导航', exact: true, expanded: false }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await toggle.press('Enter');
  await openSidebarItem(page, '我的账户', '修改密码');
  const passwordDialog = page.getByRole('dialog', { name: '修改密码', exact: true });
  await passwordDialog.getByLabel('当前密码').waitFor();
  await passwordDialog.getByRole('button', { name: '新手教程' }).waitFor();
  await passwordDialog.press('Escape');
  await passwordDialog.waitFor({ state: 'hidden' });
  await nav.locator('button:focus').filter({ hasText: '修改密码' }).waitFor();
}));

test('暂时读不到新记录时可在原地址重试', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  // 先打开已有记录，等详情所需的数据读完，再模拟同事新增记录。
  await page.evaluate(() => { location.hash = 'record/REQ-017'; });
  await page.locator('.record-heading').waitFor();
  const original = app.store.records().find(item => item.id === 'REQ-017');
  const id = 'REQ-AFTER-WORKSPACE-LOAD';
  app.store.save([{ ...original, id, data: { ...original.data, entityId: id, nameZh: '刚登记的巡检需求' } }]);
  await page.route('**/api/records/' + id, route => route.abort(), { times: 1 });
  await page.evaluate(id => { location.hash = 'record/' + id; }, id);
  await page.getByRole('button', { name: '重新读取记录' }).click();
  await page.getByRole('heading', { name: '刚登记的巡检需求', exact: true }).waitFor();
  await page.evaluate(() => { location.hash = 'record/REQ-NONEXISTENT-UX'; });
  await page.getByText('记录可能已移除，或不在当前账号的访问范围内。').waitFor();
  assert.equal(await page.getByRole('button', { name: '重新读取记录' }).count(), 0);
}));

test('需求表单在途锁定，首次失败后保留输入并可重试', { timeout: 45_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  await page.getByRole('button', { name: '新建需求', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const title = dialog.locator('#field-nameZh');
  const save = dialog.getByRole('button', { name: '保存需求' });
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  await page.route('**/api/records', async route => {
    await waiting;
    await route.fulfill({ status: 503, json: { error: '保存暂不可用' } });
  }, { times: 1 });
  await title.fill('巡检交付日期核对');
  await save.click();
  await dialog.getByRole('button', { name: '正在保存…' }).waitFor();
  assert.equal(await title.isDisabled(), true);
  release();
  await dialog.getByRole('alert').filter({ hasText: '保存暂不可用' }).waitFor();
  assert.equal(await title.isEditable(), true);
  assert.equal(await title.inputValue(), '巡检交付日期核对');
  await title.fill('确认后的巡检交付日期');
  await save.click();
  await page.getByRole('heading', { name: '确认后的巡检交付日期', exact: true }).waitFor();
  assert.equal(app.store.records().filter(row => row.data.nameZh === '确认后的巡检交付日期').length, 1);
}));

test('入口脚本中断后显示原地址重试，全局搜索提供清晰焦点', { timeout: 40_000 }, () => workspace(async ({ page, url, login }) => {
  await page.route('**/assets/index-*.js', route => route.abort(), { times: 1 });
  await page.goto(url + '/#search');
  const retry = page.getByRole('link', { name: '重新打开研枢' });
  await retry.waitFor();
  assert.equal(await retry.getAttribute('href'), url + '/#search');
  await retry.click();
  await login();
  const input = page.getByRole('textbox', { name: '搜索当前记录' });
  await input.waitFor();
  await input.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await input.evaluate(node => getComputedStyle(node.parentElement).outlineColor), 'rgb(61, 121, 201)');
}));

test('关系追溯超过预览数量时可切到完整关联列表', { timeout: 40_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url + '/#record/REQ-017');
  await login();
  await page.getByRole('tab', { name: '关系追溯', exact: true }).click();
  await page.getByText('显示 10 个直接关联对象，共 11 个。', { exact: false }).waitFor();
  assert.equal(await page.locator('.relation-node').count(), 10);
  await page.getByRole('button', { name: '查看全部关联对象' }).click();
  await page.getByRole('heading', { name: '直接关联' }).waitFor();
  assert.equal(await page.getByRole('tab', { name: /^关联对象/ }).getAttribute('aria-selected'), 'true');
}));

test('手机需求台账在 390 与 320 宽度展示完整标题、状态、三个助手和独立编辑行', { timeout: 45_000 }, () => workspace(async ({ app, page, url, login }) => {
  const record = app.store.records().find(row => row.id === 'REQ-017');
  const title = '巡检团队需要按项目追踪每次设备编号变更和交付验收材料';
  app.store.save([{ ...record, data: { ...record.data, nameZh: title } }]);
  await page.goto(url);
  await login();
  await page.getByRole('textbox', { name: '搜索当前记录' }).fill(record.id);
  const row = page.locator('tr[data-record-id="REQ-017"]');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const box = await row.boundingBox();
    const heading = await row.getByRole('button', { name: title, exact: true }).boundingBox();
    const status = await row.locator('.management-mobile-status').boundingBox();
    const assistants = row.locator('.record-assistant-actions button');
    assert.equal(await assistants.count(), 3);
    assert.ok(heading.width >= box.width - 32 && heading.y + heading.height <= status.y + 1, JSON.stringify({ width, box, heading, status }));
    const operations = await row.getByRole('button', { name: '编辑 ' + title, exact: true }).boundingBox();
    for (const item of await assistants.all()) {
      const bounds = await item.boundingBox();
      assert.ok(bounds.x >= box.x && bounds.x + bounds.width <= box.x + box.width + 1 && bounds.y >= status.y + status.height && bounds.y + bounds.height <= operations.y + 1);
    }
    assert.ok(await row.getByRole('button', { name: '删除 ' + title, exact: true }).isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
}));

test('需求池显示匹配与总数，清除筛选恢复原列表，键盘可选择待办类型', { timeout: 45_000 }, () => workspace(async ({ app, page, url, login }) => {
  const task = app.store.records().find(record => record.id === 'TASK-031');
  app.store.save([{ ...task, data: { ...task.data, ownedBy: 'PERSON-MANAGER', currentStatus: 'STATUS-DRAFT' } }]);
  await page.goto(url);
  await login('manager');
  const summary = page.locator('.management-toolbar [role="status"]');
  const initial = await summary.innerText();
  assert.match(initial, /^共 [1-9]\d* 条$/u);
  await page.getByRole('textbox', { name: '搜索当前记录' }).fill('没有相应的编号12345');
  assert.equal(await summary.innerText(), '匹配 0 条，' + initial);
  await page.getByRole('button', { name: '清除筛选' }).press('Enter');
  assert.equal(await summary.innerText(), initial);
  assert.ok(await page.locator('tr[data-record-id]').count() > 0);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /^我的待办/ }).click();
  const controls = page.locator('.list-tabs'), all = controls.getByRole('button', { name: /全部记录/ });
  const tasks = controls.getByRole('button', { name: '任务', exact: true });
  const types = page.locator('.inbox-table tbody td:nth-child(2)');
  await all.waitFor();
  const initialTypes = await types.allTextContents();
  assert.ok(new Set(initialTypes).size > 1 && initialTypes.includes('任务'));
  assert.equal(await all.getAttribute('aria-pressed'), 'true');
  await tasks.press('Space');
  assert.equal(await tasks.getAttribute('aria-pressed'), 'true');
  assert.equal(await all.getAttribute('aria-pressed'), 'false');
  assert.deepEqual([...new Set(await types.allTextContents())], ['任务']);
  await all.press('Enter');
  assert.deepEqual(await types.allTextContents(), initialTypes);
}));

test('价格与费率的月末和次月首日在列表、详情和 CSV 显示同一有效截止日', { timeout: 45_000 }, () => workspace(async ({ app, page, url, login }) => {
  const original = app.store.records().find(record => record.type === 'PriceRecord');
  const examples = [
    ['PRICE-NOV', '十一月工时价格', '2026-12-01', '2026-11-30'],
    ['PRICE-DEC', '十二月首日工时价格', '2026-12-02', '2026-12-01'],
  ];
  app.store.save(examples.map(([id, nameZh, effectiveTo]) => ({ ...original, id, data: { ...original.data, entityId: id, nameZh, effectiveTo } })));
  await page.goto(url);
  await login();
  await openSidebarItem(page, '经营管理', '成本价值');
  await page.getByRole('tab', { name: /^价格与费率/ }).click();
  const columns = await page.locator('.management-table th').allTextContents();
  const index = columns.indexOf('有效截止日');
  assert.ok(index > 0);
  const [header, ...csv] = await downloadListCsv(page);
  assert.ok(header.endsWith(',"有效截止日"'));
  for (const [id, title, , inclusive] of examples) {
    const row = page.locator(`tr[data-record-id="${id}"]`);
    assert.equal(await row.getByRole('cell').nth(index).innerText(), inclusive);
    assert.ok(csv.find(line => line.startsWith(`"${id}",`))?.endsWith(`,"${inclusive}"`));
    await row.getByRole('button', { name: title, exact: true }).click();
    assert.equal(await page.locator('.bd-field').filter({ has: page.getByText('有效截止日', { exact: true }) }).locator('dd').innerText(), inclusive);
    await page.getByRole('button', { name: /^返回价格与费率/ }).click();
  }
}));

test('同一需求的池列表、详情和两处 CSV 沿用相同业务状态', { timeout: 45_000 }, () => workspace(async ({ app, page, url, login }) => {
  const original = app.store.records().find(record => record.id === 'REQ-017');
  const examples = [
    { id: 'REQ-STATUS-1', title: '已冻结的原始需求', frozen: true, expected: '已冻结' },
    { id: 'REQ-STATUS-2', title: '已批准的冻结需求', frozen: true, currentStatus: 'STATUS-APPROVED', expected: '已批准' },
    { id: 'REQ-STATUS-3', title: '尚未送审的需求', frozen: false, expected: '草稿' },
  ];
  app.store.save(examples.map(({ id, title, frozen, currentStatus }) => ({
    ...original, id, frozen, data: { ...original.data, entityId: id, nameZh: title, currentStatus },
  })));
  await page.goto(url);
  await login();
  const filter = page.getByRole('textbox', { name: '搜索当前记录' });
  await filter.fill('REQ-STATUS-');
  const verifyCsv = async () => {
    const lines = await downloadListCsv(page);
    for (const { id, expected } of examples) {
      const line = lines.find(row => row.startsWith(`"${id}",`));
      assert.equal(line?.split('","')[3], expected, id);
    }
  };
  await verifyCsv();
  for (const { id, title, expected } of examples) {
    const row = page.locator(`tr[data-record-id="${id}"]`);
    assert.equal(await row.getByRole('cell').nth(1).innerText(), expected);
    await row.getByRole('button', { name: title, exact: true }).click();
    assert.equal(await page.locator('.heading-line .badge').innerText(), expected);
    await page.getByRole('button', { name: /^返回需求/ }).click();
  }
  await page.getByRole('button', { name: '搜索业务对象' }).click();
  await filter.fill('REQ-STATUS-');
  await verifyCsv();
  await filter.fill('REQ-STATUS-2');
  const response = page.waitForResponse(result => result.request().method() === 'POST' && result.url().endsWith('/api/export'));
  const [, ...filtered] = await downloadListCsv(page);
  assert.equal(filtered.length, 1);
  assert.match(filtered[0], /^"REQ-STATUS-2",/u);
  const receipt = await response;
  assert.deepEqual(receipt.request().postDataJSON().ids, ['REQ-STATUS-2']);
  assert.deepEqual((await receipt.json()).records.map(record => record.id), ['REQ-STATUS-2']);
}));

test('工作台、知识库、经营问数和填报沿用已加载的模块，直接刷新只预加载一次', { timeout: 45_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login('manager');
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  const reads = [];
  app.server.prependListener('request', req => {
    if (req.url.startsWith('/api/state?')) reads.push(new URL(req.url, url).searchParams.get('module'));
  });
  await openSidebarItem(page, null, '我的工作台');
  await page.getByRole('region', { name: '待办事项' }).waitFor();
  await openSidebarItem(page, '平台能力', '知识库');
  await page.locator('.knowledge-library').waitFor();
  assert.deepEqual(reads, []);
  await openSidebarItem(page, '经营管理', '目标指标');
  await page.locator('.management-toolbar').getByRole('button', { name: '经营问数', exact: true }).click();
  await page.getByRole('heading', { name: '经营问数', exact: true }).waitFor();
  await openSidebarItem(page, null, '工作填报');
  await page.locator('.management-toolbar').getByRole('button', { name: '帮我填日报' }).click();
  await page.getByLabel('工作原文').waitFor();
  assert.deepEqual(reads, ['D10', 'work']);
  reads.length = 0;
  await page.reload();
  await page.getByLabel('工作原文').waitFor();
  assert.deepEqual(reads, ['navigation']);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').find(entry =>
    entry.name.includes('/api/state?'))?.initiatorType), 'link');
}));

test('从项目管理快速返回需求分析，迟到的项目记录不能替换当前模块', { timeout: 45_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url);
  await login();
  const start = page.getByRole('button', { name: '开始分析新需求', exact: true });
  await start.waitFor();
  const received = Promise.withResolvers(), release = Promise.withResolvers();
  const requests = [];
  await page.route('**/api/state?**', async route => {
    const module = new URL(route.request().url()).searchParams.get('module');
    requests.push(module);
    if (requests.length !== 1) return route.continue();
    const response = await route.fetch();
    received.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  try {
    await openSidebarItem(page, '研发交付', '项目管理');
    await received.promise;
    await openSidebarItem(page, '研发交付', '需求管理');
    await start.click();
    const input = page.getByRole('textbox', { name: '需求或追问' });
    await input.fill('继续整理需求');
    const original = await input.elementHandle();
    release.resolve();
    await page.waitForLoadState('networkidle');
    assert.equal(await original.evaluate(el => el.isConnected), true);
    assert.equal(await input.inputValue(), '继续整理需求');
    assert.deepEqual(requests, ['D04']);
  } finally { release.resolve(); }
}));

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
  assert.deepEqual(hits.filter(path => path.startsWith('/api/')), ['/api/state?includeCatalog=1&includeAudit=0&compactKnowledge=1&module=D02']);
  assert.ok(!hits.some(path => path.includes('PlatformPages')));
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').find(entry =>
    entry.name.endsWith('/api/state?includeCatalog=1&includeAudit=0&compactKnowledge=1&module=D02'))?.initiatorType), 'link');

  const captured = Promise.withResolvers(), release = Promise.withResolvers(), delivered = Promise.withResolvers();
  let requests = 0;
  await page.route('**/api/state?includeAudit=0&compactKnowledge=1&module=D02&known=*', async route => {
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

test('离开窗口取消未发出的后台刷新，切回时释放被替代的慢读取', { timeout: 35_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  const pool = page.getByRole('heading', { name: '需求池', exact: true });
  await pool.waitFor();
  let requested = 0, hold = false;
  const held = Promise.withResolvers(), closed = Promise.withResolvers();
  app.server.prependListener('request', (req, res) => {
    if (!req.url.startsWith('/api/state?')) return;
    requested++;
    if (!hold) return;
    hold = false;
    // 让第一条请求停在写回之前，观察新读取是否真的释放了旧连接。
    res.once('close', () => closed.resolve(!res.writableFinished));
    const end = res.end.bind(res);
    res.end = (...args) => { held.resolve(() => end(...args)); return res; };
  });
  const switchWindow = (...events) => page.evaluate(async names => {
    for (const name of names) window.dispatchEvent(new Event(name));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, events);
  await switchWindow('focus', 'blur');
  await page.waitForLoadState('networkidle');
  assert.equal(requested, 0);
  hold = true;
  await switchWindow('focus');
  const release = await held.promise;
  try {
    const fresh = page.waitForResponse(r => r.url().includes('/api/state?') && r.ok());
    await switchWindow('blur', 'focus');
    await (await fresh).finished();
    assert.equal(requested, 2);
    assert.equal(await Promise.race([closed.promise, new Promise(resolve => setTimeout(() => resolve(false), 3000).unref())]), true);
    assert.equal(await pool.isVisible(), true);
    assert.equal(await page.getByText('暂时无法读取，请检查网络后重试。').count(), 0);
  } finally { release(); }
}));

test('工作区慢读取在浏览器可按同一请求编号定位首字节等待', { timeout: 35_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  app.server.prependListener('request', (req, res) => {
    if (!req.url.startsWith('/api/state?')) return;
    const end = res.end.bind(res);
    res.end = (...args) => { setTimeout(() => end(...args), 1150); return res; };
  });
  const warning = page.waitForEvent('console', { predicate: msg => msg.type() === 'warning'
    && msg.text().includes('http.resource.slow'), timeout: 10_000 });
  const reply = page.waitForResponse(r => r.url().includes('/api/state?') && r.ok());
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const entry = JSON.parse((await warning).text());
  assert.equal(entry.requestId, (await reply).headers()['x-request-id']);
  assert.equal(entry.operation, 'state');
  assert.ok(entry.waitMs - entry.appMs >= 1000);
  assert.ok(!JSON.stringify(entry).includes('known='));
}));

test('商机关联候选可用方向键勾选，按一次 Tab 继续填写下一个字段', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  await openSidebarItem(page, '经营管理', '客户经营');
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
  await openSidebarItem(page, '平台能力', '管理统计');
  await openSidebarItem(page, '研发交付', '需求管理');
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
  await openSidebarItem(page, '研发交付', '需求管理');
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
  await openSidebarItem(page, '我的账户', '退出登录');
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
  await page.route('**/api/state?includeCatalog=1&includeAudit=0&compactKnowledge=1&module=navigation', route => {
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
  await openSidebarItem(page, '平台能力', '本体中心');
  const classes = page.getByRole('tab', { name: /^业务对象/ });
  const relations = page.getByRole('tab', { name: /^对象关系/ });
  await classes.focus();
  await classes.press('ArrowRight');
  assert.ok(await relations.evaluate(el => el === document.activeElement));
  await relations.press('Enter');
  assert.equal(await relations.getAttribute('aria-selected'), 'true');
  await page.route('**/api/logout', route => route.abort());
  await openSidebarItem(page, '我的账户', '退出登录');
  await page.getByRole('alert').filter({ hasText: '当前仍已登录' }).waitFor();
  await page.unroute('**/api/logout');
  await openSidebarItem(page, '我的账户', '退出登录');
  await page.getByRole('button', { name: '登录', exact: true }).waitFor();
}));

test('操作审计连续输入只读最终查询，旧查询迟到时保留当前结果', { timeout: 30_000 }, () => workspace(async ({ app, page, url, login }) => {
  for (const detail of ['上一批办理说明', '落后的查询', '最终目标']) app.store.audit('admin', 'record.update', 'REQ-017', '成功', detail);
  await page.goto(url + '/#audit');
  await login();
  const query = page.getByRole('textbox', { name: '搜索审计记录' });
  const row = text => page.getByRole('row').filter({ hasText: text });
  await row('上一批办理说明').waitFor();
  const readingOld = Promise.withResolvers(), unlockOld = Promise.withResolvers(), released = Promise.withResolvers();
  const requests = [];
  await page.route('**/api/audit?*', async route => {
    const query = new URL(route.request().url()).searchParams.get('q');
    requests.push(query);
    if (query === '落后') {
      const response = await route.fetch();
      readingOld.resolve();
      await unlockOld.promise;
      await route.fulfill({ response });
      released.resolve();
    } else await route.continue();
  });
  await query.fill('落后');
  await readingOld.promise;
  try {
    await query.fill('');
    await query.pressSequentially('最终目标');
    assert.equal(await row('上一批办理说明').count(), 1);
    await page.getByRole('status').filter({ hasText: '正在更新操作审计' }).waitFor();
    await row('上一批办理说明').waitFor({ state: 'hidden' });
    await row('最终目标').waitFor();
    assert.deepEqual(requests, ['落后', '最终目标']);
  } finally { unlockOld.resolve(); }
  await released.promise;
  assert.equal(await row('落后的查询').count(), 0);
  assert.equal(await row('最终目标').count(), 1);
  await page.route('**/api/audit?**', route => route.abort(), { times: 1 });
  await query.fill('当前无此对象');
  const retry = page.getByRole('button', { name: '重新读取审计', exact: true });
  await retry.waitFor();
  assert.equal(await row('最终目标').count(), 0);
  await retry.click();
  await page.getByText('没有符合条件的操作记录', { exact: true }).waitFor();
  assert.equal(await row('最终目标').count(), 0);
}));

test('人员编号可逐行填报，同一标签切换账号后清空编辑窗口', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  await openSidebarItem(page, '组织与资源', '组织人才');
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
  await openSidebarItem(page, '我的账户', '退出登录');
  await page.getByLabel('账号', { exact: true }).waitFor();
  await login();
  await page.getByRole('button', { name: '编辑人员', exact: true }).waitFor();
  assert.equal(await dialog.count(), 0);
}));

test('归档在途时不能取消，晚到回执保留经办人当前页面', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  const original = app.store.records().find(item => item.id === 'REQ-017');
  const id = 'REQ-UX-ARCHIVE';
  const title = '归档验收专用需求';
  app.store.save([{ ...original, id, data: { ...original.data, entityId: id, nameZh: title } }]);
  await page.goto(url);
  await login();
  const list = page.getByRole('heading', { name: '需求池', exact: true });
  await list.waitFor();
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('tab', { name: '办理操作' }).click();
  const openArchive = page.getByRole('button', { name: '归档对象' });
  const dialog = page.getByRole('dialog', { name: '确认归档' });
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  const confirm = dialog.getByRole('button', { name: '确认归档', exact: true });
  const endpoint = '**/api/records/' + id + '/archive';
  await openArchive.click();
  await cancel.click();
  assert.equal(app.store.records().find(item => item.id === id).archived, false);

  await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: '归档暂不可用' } }), { times: 1 });
  await openArchive.click();
  await confirm.click();
  await dialog.getByRole('alert').getByText('归档暂不可用').waitFor();
  assert.equal(await cancel.isEnabled(), true);

  const received = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(endpoint, async route => {
    const response = await route.fetch();
    received.resolve(response.status());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await confirm.click();
    assert.equal(await received.promise, 200);
    const pending = dialog.getByRole('button', { name: '正在归档…' });
    assert.equal(await pending.isDisabled(), true);
    assert.equal(await cancel.isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), true);
    await page.goBack();
    await list.waitFor();
  } finally { release.resolve(); }
  await page.getByRole('status').filter({ hasText: /保存|归档/u }).first().waitFor();
  assert.equal(app.store.records().find(item => item.id === id).archived, true);
  assert.equal(await list.isVisible(), true);
}));

test('手机全部待办保留工作台截止日，导出失败可原地再试', { timeout: 40_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url);
  await login('member');
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '我的工作台', exact: true }).click();
  const item = page.getByRole('region', { name: '待办事项', exact: true }).getByRole('listitem').filter({ hasText: '修复跨版本证据筛选' });
  await item.waitFor();
  const due = await item.locator('time').innerText();
  await page.getByRole('button', { name: '查看全部待办', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const row = page.locator('tr[data-record-id="TASK-032"]');
  await row.getByText(due, { exact: true }).filter({ visible: true }).waitFor();
  assert.equal(await row.getByRole('button', { name: /验收/u }).isVisible(), true);
  const exportButton = page.getByRole('button', { name: '导出', exact: true });
  await page.route('**/api/export', route => route.abort(), { times: 1 });
  await exportButton.click();
  await page.getByRole('alert').getByText(/暂时无法读取/u).waitFor();
  assert.equal(await page.locator('.toast').count(), 0);
  const ready = page.waitForEvent('download');
  await exportButton.click();
  assert.match((await ready).suggestedFilename(), /\.csv$/u);
  await page.getByRole('status').getByText('已开始下载业务记录').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
}));

test('不完整的计划助手及知识库地址提供所属模块的恢复入口', { timeout: 35_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url);
  await login();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  for (const [hash, link] of [['project-planning', '返回项目管理'], ['product-version-planning', '返回产品管理'], ['knowledge-library/old', '返回知识库']]) {
    await page.evaluate(hash => { location.hash = hash; }, hash);
    await page.getByRole('heading', { name: '找不到这个页面' }).waitFor();
    await page.getByRole('button', { name: link, exact: true }).click();
    await page.getByRole('heading', { name: '找不到这个页面' }).waitFor({ state: 'hidden' });
  }
}));

test('从需求池进入项目计划或版本规划不再串行读取全站工作区，刷新仅预加载一次', { timeout: 40_000 }, () => workspace(async ({ app, page, url, login }) => {
  await page.goto(url);
  await login();
  const reads = [];
  app.server.prependListener('request', req => {
    if (req.url.startsWith('/api/state?')) reads.push(new URL(req.url, url).searchParams.get('module'));
  });
  for (const [name, route] of [['拟订项目计划', 'project-planning'], ['规划产品版本', 'product-version-planning']]) {
    await openSidebarItem(page, '研发交付', '需求管理');
    const entry = page.getByRole('button', { name, exact: true }).first();
    await entry.waitFor();
    reads.length = 0;
    const ready = () => page.waitForResponse(r => r.url().startsWith(url + '/api/' + route + '/') && r.ok());
    await Promise.all([ready(), entry.click()]);
    assert.deepEqual(reads, []);
    await Promise.all([ready(), page.reload()]);
    assert.deepEqual(reads, ['D02']);
    await page.getByRole('button', { name: '返回需求详情', exact: true }).waitFor();
  }
}));

test('版本规划返回已知需求时不等待工作区刷新', { timeout: 35_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url + '/#record/REQ-017');
  await login();
  const heading = page.getByRole('heading', { level: 1 }).first();
  const entry = page.getByRole('button', { name: '规划产品版本', exact: true }).first();
  await entry.waitFor();
  const requirement = await heading.innerText();
  await entry.click();
  const back = page.getByRole('button', { name: '返回需求详情', exact: true });
  await back.waitFor();
  await page.route('**/api/state?*', route => route.abort());
  await back.click();
  await page.getByRole('heading', { name: requirement, exact: true, level: 1 }).waitFor();
}));

test('全局搜索翻页定位结果，详情返回原行，窄屏可清除条件', { timeout: 45_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url);
  await login('manager');
  await page.locator('.search-trigger').click();
  const results = page.locator('.list-results');
  const rows = page.locator('.search-table tbody tr');
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await page.locator('.list-results:focus').waitFor();
  assert.match(await results.getAttribute('aria-label'), /第 2 页/);
  const top = await rows.first().boundingBox();
  assert.ok(top.y >= 64 && top.y < 400);
  const record = rows.nth(16).locator('.object-name');
  await record.click();
  await page.getByRole('tab', { name: '业务信息' }).waitFor();
  await page.goBack();
  await page.locator('.search-table .object-name:focus').waitFor();
  assert.ok(await record.evaluate(el => el === document.activeElement && el.getBoundingClientRect().top > 0));
  const field = page.getByLabel('搜索当前记录');
  await field.fill('REQ-017');
  await page.getByLabel('对象类型筛选').selectOption('Requirement');
  await page.getByLabel('包含已归档').check();
  await rows.locator('[title="编号 REQ-017"]').waitFor();
  assert.match(await rows.locator('[title="编号 REQ-017"]').locator('..').innerText(), /编号 REQ-017/);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 760 });
    assert.ok(await page.locator('.search-filters select').evaluateAll(els => els.length === 3 && els.every(el => el.clientWidth >= 130)));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  assert.equal(await field.inputValue(), 'REQ-017');
  assert.equal(await page.getByLabel('对象类型筛选').inputValue(), '');
  assert.equal(await page.getByLabel('包含已归档').isChecked(), false);
  await rows.locator('.object-name').first().click();
  await page.locator('.record-primary-action').first().waitFor();
  for (const width of [1000, 1001, 1024, 1251, 1280, 1366]) {
    await page.setViewportSize({ width, height: 760 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.ok((await page.locator('.page-heading h1').boundingBox()).height < 75);
  }
}));

test('改名后不再命中搜索，返回时聚焦原位置的邻项', { timeout: 35_000 }, () => workspace(async ({ app, page, url, login }) => {
  const original = app.store.records().find(item => item.id === 'REQ-017');
  app.store.save(Array.from({ length: 22 }, (_, i) => {
    const id = 'REQ-RETURN-' + i;
    return { ...original, id, data: { ...original.data, entityId: id, nameZh: '联验清单' + i,
      ownedBy: 'PERSON-MANAGER', currentStatus: 'STATUS-DRAFT' } };
  }));
  await page.goto(url);
  await login('manager');
  await page.locator('.search-trigger').click();
  await page.getByLabel('搜索当前记录').fill('联验清单');
  await page.getByLabel('对象类型筛选').selectOption('Requirement');
  const links = page.locator('.search-table .object-name');
  const renameAndReturn = async (link, name) => {
    await link.click();
    await page.getByRole('button', { name: '编辑需求', exact: true }).click();
    await page.locator('#field-nameZh').fill(name);
    await page.getByRole('button', { name: '保存需求', exact: true }).click();
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await page.goBack();
    await links.first().waitFor();
  };
  const next = await links.nth(2).innerText();
  await renameAndReturn(links.nth(1), '已核验回执甲');
  assert.equal(await page.locator(':focus').innerText(), next);
  const previous = await links.last().innerText();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await page.locator('.list-results:focus').waitFor();
  assert.equal(await links.count(), 1);
  await renameAndReturn(links.first(), '已核验回执乙');
  assert.equal(await links.count(), 20);
  assert.equal(await page.locator(':focus').innerText(), previous);
}));

test('待办断网保留列表并可重读，快捷确认前展示日报依据', { timeout: 45_000 }, () => workspace(async ({ page, url, login }) => {
  await page.goto(url);
  await login('manager');
  await page.locator('.search-trigger').waitFor();
  const bell = page.getByRole('button', { name: '查看待办', exact: true });
  const failed = page.getByRole('button', { name: '重新加载待办' });
  let offline = true;
  await page.route('**/api/state?**', route => offline ? route.abort('internetdisconnected') : route.continue());
  await bell.click();
  await failed.waitFor();
  const row = page.locator('.inbox-table tr[data-record-id="LOG-CHEN-1110"]');
  await row.waitFor();
  await Promise.all([page.waitForRequest(/\/api\/state\?/), failed.click()]);
  await page.locator('.inbox-refresh button:enabled').waitFor();
  offline = false;
  await bell.click();
  await failed.waitFor({ state: 'hidden' });
  await row.getByRole('button', { name: '确认日报' }).click();
  const summary = page.getByRole('group', { name: '核对日报' });
  for (const value of ['陈昱', '2026-11-10', '6.5 人时', '完成证据查询接口联调']) assert.ok((await summary.innerText()).includes(value));
  assert.ok((await summary.locator('dd').nth(2).innerText()).length > 0);
  const approval = page.getByLabel(/审批意见/);
  await approval.fill('已核对当日填报内容');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '继续填写' }).click();
  assert.equal(await approval.inputValue(), '已核对当日填报内容');
}));
