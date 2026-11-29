import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from './sidebar.mjs';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';
import { progressKey } from '../../src/onboarding/progress.ts';

const graphPage = 'ontology/graph';
const tourTitles = ['选择查看范围', '查找对象或关系', '沿关系查看定义'];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const privateName = '需管理员授权的巡检需求';

test('四岗从本体中心查看模型图，键盘和窄屏可完成并重播独立教程', { timeout: 75_000 }, async t => {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: () => {
    const records = seedRecords();
    const requirement = records.find(record => record.id === 'REQ-017');
    Object.assign(requirement.data, { nameZh: privateName, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' });
    return records;
  } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  let browser;
  t.after(async () => {
    await browser?.close();
    app.server.closeAllConnections();
    await app.close();
  });
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const url = 'http://127.0.0.1:' + app.server.address().port;

  async function enter(role, width = 1440) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6500);
    await page.addInitScript(({ origin, keys }) => {
      if (location.origin !== origin) return;
      for (const key of keys) localStorage.setItem(key, 'complete');
    }, { origin: url, keys: ['D02/requirements', 'ontology/classes'].map(key => progressKey(role, role, key)) });
    const assets = [];
    page.on('request', request => { if (request.resourceType() === 'script') assets.push(request.url()); });
    await page.goto(url);
    await page.getByLabel('账号', { exact: true }).fill(role);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button(page, '登录').click();
    if (width < 600) await button(page, '打开导航').click();
    await openSidebarItem(page, '平台能力', '本体中心');
    const tabs = page.getByRole('tablist', { name: '本体内容' });
    const defaultTab = tabs.getByRole('tab', { name: /^业务对象/u });
    await defaultTab.waitFor();
    assert.equal(await defaultTab.getAttribute('aria-selected'), 'true');
    assert.ok(!assets.some(asset => asset.includes('OntologyGraph')));
    const graph = tabs.getByRole('tab', { name: '模型图', exact: true });
    await defaultTab.press('End');
    assert.ok(await graph.evaluate(element => document.activeElement === element));
    await graph.press('Enter');
    const panel = page.getByRole('tabpanel', { name: '模型图' });
    await panel.getByLabel('搜索模型图', { exact: true }).waitFor();
    assert.ok(assets.some(asset => asset.includes('OntologyGraph')));
    const firstGraphScriptBytes = await page.evaluate(() => performance.getEntriesByType('resource')
      .filter(entry => /\/assets\/OntologyGraph[^/]*\.js$/u.test(entry.name))
      .reduce((bytes, entry) => bytes + entry.decodedBodySize, 0));
    assert.ok(firstGraphScriptBytes > 0 && firstGraphScriptBytes < 60_000,
      '领域总览应独立加载，首屏图形脚本解压后小于 60 KB，实际 ' + firstGraphScriptBytes + ' 字节');
    return { page, panel, assets, dialog: page.locator('[data-onboarding-overlay]:modal') };
  }

  async function finishTutorial(dialog, keyboard = false) {
    for (const [index, title] of tourTitles.entries()) {
      await dialog.getByRole('heading', { name: title, exact: true }).waitFor();
      if (index === tourTitles.length - 1) await button(dialog, '完成').click();
      else if (keyboard) await dialog.press('ArrowRight');
      else await button(dialog, '下一步').click();
    }
    await dialog.waitFor({ state: 'hidden' });
  }

  async function selectGraphMatch(panel, query, match) {
    await panel.getByLabel('搜索模型图', { exact: true }).fill(query);
    const item = panel.getByRole('button', { name: match });
    await item.press('Enter');
    return panel.getByRole('complementary', { name: '图中对象与关系' });
  }

  async function verifyRecordAccess(page, panel, role) {
    const details = await selectGraphMatch(panel, 'Requirement', /^需求(?:\s+)Requirement$/u);
    assert.equal(await details.getByText(privateName).count(), 0);
    await button(details, '查看对象定义').press('Enter');
    const classPage = page.getByRole('tabpanel', { name: /^业务对象/u });
    await classPage.getByRole('heading', { name: '需求', exact: true }).waitFor();
    assert.equal(await classPage.getByText(privateName, { exact: true }).count(), role === 'admin' ? 1 : 0);
    await page.goBack();
    const backHeading = details.getByRole('heading', { name: '需求', exact: true });
    await backHeading.waitFor();
    await details.locator('h3:focus').filter({ hasText: /^需求$/u }).waitFor();
  }

  const { page: admin, panel, assets, dialog } = await enter('admin');
  await finishTutorial(dialog, true);
  assert.equal(await admin.evaluate(key => localStorage.getItem(key), progressKey('admin', 'admin', graphPage)), 'complete');
  await admin.reload();
  const replay = button(admin, '新手教程');
  await panel.getByLabel('搜索模型图', { exact: true }).waitFor();
  await replay.waitFor();
  assert.equal(await dialog.count(), 0);
  await replay.click();
  await finishTutorial(dialog);
  assert.ok(await replay.evaluate(element => document.activeElement === element));
  const overview = panel.locator('.ontology-graph-viewport svg');
  await overview.waitFor();
  assert.equal(await overview.locator('[data-overview-group]').count(), 12);
  const zoomLayer = overview.locator(':scope > g');
  const initialView = await zoomLayer.getAttribute('transform');
  await button(panel, '放大').click();
  assert.notEqual(await zoomLayer.getAttribute('transform'), initialView);
  await button(panel, '还原画布').click();
  assert.equal(await zoomLayer.getAttribute('transform'), initialView);
  await button(panel, '全屏查看').click();
  await button(panel, '退出全屏').waitFor();
  assert.ok(await admin.evaluate(() => document.fullscreenElement?.matches('.ontology-graph-page')));
  assert.equal(await admin.evaluate(() => getComputedStyle(document.fullscreenElement).backgroundColor), 'rgb(255, 255, 255)');
  await panel.getByLabel('搜索模型图', { exact: true }).waitFor();
  const allTypes = button(panel.getByLabel('模型图视图', { exact: true }), '全部类型');
  await panel.getByLabel('搜索模型图', { exact: true }).fill('TestCase');
  await panel.getByRole('button', { name: /^测试用例.*TestCase$/u }).waitFor();
  await allTypes.hover();
  assert.ok(!assets.some(url => /\/assets\/OntologyGraphCanvas-[^/]*\.js$/u.test(url)));
  await allTypes.press('Enter');
  const detailed = panel.locator('.ontology-graph-viewport svg');
  await detailed.waitFor();
  const detailScriptBytes = await admin.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => /\/assets\/OntologyGraphCanvas-[^/]*\.js$/u.test(entry.name))
    .reduce((bytes, entry) => bytes + entry.decodedBodySize, 0));
  assert.ok(detailScriptBytes > 0 && detailScriptBytes < 45_000,
    '详细图加载后应可交互，图形脚本解压后小于 45 KB，实际 ' + detailScriptBytes + ' 字节');
  await button(panel, '退出全屏').click();
  await button(panel, '全屏查看').waitFor();
  assert.equal(await admin.evaluate(() => document.fullscreenElement), null);
  await button(panel, '全屏查看').press('Enter');
  await button(panel, '退出全屏').waitFor();
  await admin.keyboard.press('Escape');
  await button(panel, '全屏查看').waitFor();
  const domains = panel.getByRole('tablist', { name: '筛选模型图领域' });
  const allDomains = domains.getByRole('tab', { name: '全部领域', exact: true });
  await allDomains.waitFor();
  assert.equal(await domains.getByRole('tab').count(), 13);
  const scrollLeft = button(panel, '向左滚动标签');
  const scrollRight = button(panel, '向右滚动标签');
  assert.equal(await scrollLeft.isDisabled(), true);
  await scrollRight.click();
  assert.ok(await domains.evaluate(element => element.scrollLeft > 0));
  assert.equal(await allDomains.getAttribute('aria-selected'), 'true');
  await scrollLeft.click();
  assert.equal(await domains.evaluate(element => element.scrollLeft), 0);
  await allDomains.press('ArrowRight');
  const peopleDomain = domains.getByRole('tab', { name: '组织人才', exact: true });
  assert.ok(await peopleDomain.evaluate(element => document.activeElement === element));
  await peopleDomain.press('Enter');
  assert.equal(await peopleDomain.getAttribute('aria-selected'), 'true');
  await panel.getByText('21 个类型', { exact: true }).waitFor();
  await allDomains.click();
  await panel.getByText('160 个类型', { exact: true }).waitFor();
  await panel.getByText('159 条继承', { exact: true }).waitFor();
  await panel.getByText('332 条关系连接', { exact: true }).waitFor();
  assert.equal(await detailed.locator('[data-graph-node]').count(), 160);
  assert.equal(await detailed.locator('[data-graph-edge]').count(), 491);
  const loop = detailed.locator('[data-graph-edge="relation/Task/parentTask/Task"]');
  await loop.waitFor();
  assert.ok(await loop.evaluate(element => [...element.querySelectorAll('path')].every(path =>
    !/NaN|Infinity/u.test(path.getAttribute('d')))));
  await panel.getByLabel('继承关系', { exact: true }).uncheck();
  await panel.getByText('0 条继承', { exact: true }).waitFor();
  await panel.getByText('332 条关系连接', { exact: true }).waitFor();
  assert.equal(await detailed.locator('[data-graph-edge]').count(), 332);
  await panel.getByLabel('继承关系', { exact: true }).check();
  await panel.getByLabel('对象关系', { exact: true }).uncheck();
  await panel.getByText('159 条继承', { exact: true }).waitFor();
  await panel.getByText('0 条关系连接', { exact: true }).waitFor();
  await panel.getByLabel('对象关系', { exact: true }).check();
  await loop.dispatchEvent('click');
  await panel.getByRole('heading', { name: '父任务', exact: true }).waitFor();
  await panel.getByLabel('搜索模型图', { exact: true }).fill('parentTask');
  await panel.getByRole('button', { name: /^父任务.*parentTask$/u }).press('Enter');
  await button(panel, '适应画布').click();
  const [loopBox, graphBox] = await Promise.all([loop.boundingBox(), detailed.boundingBox()]);
  assert.ok(loopBox && graphBox && loopBox.x >= graphBox.x && loopBox.x + loopBox.width <= graphBox.x + graphBox.width,
    '只查看父任务关系时，环形连线应完整落在画布内');
  const relation = await selectGraphMatch(panel, 'versionOf', /^版本所属产品.*versionOf$/u);
  const version = detailed.locator('[data-graph-node="ProductVersion"]');
  const product = detailed.locator('[data-graph-node="Product"]');
  const versionEdge = detailed.locator('[data-graph-edge="relation/ProductVersion/versionOf/Product"]');
  await relation.getByRole('heading', { name: '版本所属产品', exact: true }).waitFor();
  await button(panel, '适应画布').click();
  await detailed.scrollIntoViewIfNeeded();
  const [versionBox, productBox] = await Promise.all([version.boundingBox(), product.boundingBox()]);
  assert.ok(versionBox && productBox);
  const fromX = versionBox.x + versionBox.width / 2;
  const toX = productBox.x + productBox.width / 2;
  const y = versionBox.y + versionBox.height / 2;
  assert.equal(y, productBox.y + productBox.height / 2);
  assert.equal(await admin.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-graph-node]')?.getAttribute('data-graph-node'), { x: fromX, y }), 'ProductVersion');
  await admin.mouse.move(fromX, y);
  await admin.mouse.down();
  await admin.mouse.move(toX, y, { steps: 8 });
  await admin.mouse.up();
  const movedBox = await version.boundingBox();
  assert.ok(movedBox && Math.abs(movedBox.x + movedBox.width / 2 - toX) < 2,
    '鼠标拖拽应把产品版本移到产品的中心，实际 ' + JSON.stringify({ fromX, toX, movedBox }));
  assert.equal(await versionEdge.count(), 0, '两个不同对象重叠时，连线不能画成自环或反向箭头');
  assert.equal(await version.locator('text').first().evaluate(element => getComputedStyle(element).userSelect), 'none');
  assert.equal(await admin.evaluate(() => getSelection()?.toString()), '', '拖拽节点不能选中文字');
  await relation.getByRole('heading', { name: '版本所属产品', exact: true }).waitFor();
  await admin.mouse.down();
  await admin.mouse.move(fromX, y, { steps: 8 });
  await admin.mouse.up();
  assert.equal(await versionEdge.count(), 1, '分开后恢复原关系连线');
  await verifyRecordAccess(admin, panel, 'admin');
  await admin.close();

  for (const role of ['manager', 'member', 'viewer']) {
    const width = role === 'viewer' ? 390 : 1440;
    const session = await enter(role, width);
    if (role === 'viewer') {
      const note = session.dialog.locator('.tour-note');
      await note.waitFor();
      const box = await note.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 844);
    }
    await finishTutorial(session.dialog);
    const graphViews = session.panel.getByLabel('模型图视图', { exact: true });
    await button(graphViews, '全部类型').press('Enter');
    await session.panel.getByLabel('继承关系', { exact: true }).waitFor();
    await session.panel.getByLabel('对象关系', { exact: true }).waitFor();
    if (role === 'manager') {
      await button(graphViews, '业务场景').press('Enter');
      const sceneTabs = session.panel.getByRole('tablist', { name: '业务场景', exact: true });
      const release = sceneTabs.getByRole('tab', { name: '需求到发布', exact: true });
      await release.waitFor();
      assert.equal(await sceneTabs.getByRole('tab').count(), 9);
      await release.press('End');
      const achievement = sceneTabs.getByRole('tab', { name: '成果与资质', exact: true });
      assert.ok(await achievement.evaluate(element => document.activeElement === element));
      await achievement.press('Enter');
      assert.equal(await achievement.getAttribute('aria-selected'), 'true');
      const implementation = sceneTabs.getByRole('tab', { name: '商机与实施', exact: true });
      await implementation.click();
      assert.equal(await implementation.getAttribute('aria-selected'), 'true');
      await session.page.reload();
      await implementation.waitFor();
      assert.equal(await implementation.getAttribute('aria-selected'), 'true');
      const details = session.panel.getByRole('complementary', { name: '图中对象与关系' });
      await details.getByRole('button', { name: /任务所属项目.*部署任务.*项目/u }).press('Enter');
      await details.getByText('此场景沿用父类的关系声明。', { exact: true }).waitFor();
    }
    if (role === 'viewer') {
      assert.equal(await session.page.evaluate(() => document.documentElement.scrollWidth), width);
      const sheet = session.panel.getByRole('tablist', { name: '筛选模型图领域' });
      await sheet.getByRole('tab', { name: '全部领域', exact: true }).press('End');
      const core = sheet.getByRole('tab', { name: '基础对象', exact: true });
      await core.press('Enter');
      assert.equal(await core.getAttribute('aria-selected'), 'true');
      assert.ok(await sheet.evaluate(element => element.scrollWidth > element.clientWidth && element.scrollLeft > 0));
      assert.equal(await session.page.evaluate(() => document.documentElement.scrollWidth), width);
      const relationships = await selectGraphMatch(session.panel, '覆盖需求修订', /^覆盖需求修订.*coversRequirement$/u);
      await relationships.getByRole('heading', { name: '覆盖需求修订', exact: true }).waitFor();
      assert.match(await relationships.ariaSnapshot(), /测试用例.*需求修订.*1\.\.\*/su);
      assert.equal(await session.panel.getByRole('button', { name: /新增|编辑/u }).count(), 0);
      await verifyRecordAccess(session.page, session.panel, role);
    }
    await session.page.close();
  }
});
