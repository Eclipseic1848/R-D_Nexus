import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { progressKey } from '../../../src/onboarding/progress.ts';

const graphPage = 'ontology/graph';
const tourTitles = ['选择查看范围', '查找对象或关系', '沿关系查看定义'];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const privateName = '需管理员授权的巡检需求';
const center = node => node.evaluate(element => {
  const { a: scale, e: x, f: y } = element.getScreenCTM();
  return { x, y, scale };
});
const canvasState = graph => graph.evaluate(element => ({
  viewBox: element.getAttribute('viewBox'),
  transform: element.querySelector(':scope > g').getAttribute('transform'),
  nodes: Array.from(element.querySelectorAll('[data-graph-node]'), node => [node.dataset.graphNode, node.getAttribute('transform')]),
  scroll: [window.scrollX, window.scrollY],
}));

async function checkGraphInteraction(page, graph, node) {
  const blank = await graph.evaluate(element => {
    const { left, top } = element.getBoundingClientRect();
    for (const offset of [12, 36, 64, 90]) {
      const x = left + offset, y = top + 18;
      if (document.elementFromPoint(x, y) === element) return { x, y };
    }
  });
  assert.ok(blank, '画布应提供可拖动的空白区域');
  await page.mouse.move(blank.x, blank.y);
  const original = await canvasState(graph);
  const start = await center(node);
  await page.mouse.down();
  await page.mouse.move(blank.x + 24, blank.y + 30, { steps: 8 });
  const layerHint = () => graph.locator(':scope > g').evaluate(group => getComputedStyle(group).willChange);
  assert.equal(await layerHint(), 'transform');
  await page.mouse.up();
  assert.equal(await layerHint(), 'auto', '拖动结束后应释放图层，让后续缩放按新倍率清晰绘制');
  const panned = await canvasState(graph);
  assert.notEqual(panned.transform, original.transform);
  assert.deepEqual(panned.nodes, original.nodes);

  const anchor = await center(node);
  assert.ok(Math.hypot(anchor.x - start.x - 24, anchor.y - start.y - 30) < 1.5, '连续平移应保留每段位移');
  await page.mouse.move(anchor.x, anchor.y);
  const tip = page.getByRole('tooltip').filter({ hasText: '需求修订' });
  await tip.waitFor();
  const neighbor = graph.locator('[data-graph-node="TestCase"]');
  const other = graph.locator('[data-graph-node="Project"]');
  const visible = mark => mark.evaluate(element => Number(getComputedStyle(element).opacity));
  assert.ok(await visible(neighbor) > await visible(other), '悬停对象时应突出直接邻居');
  const connected = graph.locator('[data-graph-edge="relation/TestCase/coversRequirement/RequirementRevision"]');
  const unrelated = graph.locator('[data-graph-edge="relation/Task/parentTask/Task"]');
  assert.ok(await visible(connected) > await visible(unrelated), '只突出指入或指向当前对象的关系');
  await page.mouse.wheel(0, -100);
  await page.waitForFunction(previous => document.querySelector('.ontology-graph-viewport svg > g')?.getAttribute('transform') !== previous,
    panned.transform);
  const zoomed = await center(node);
  assert.ok(Math.hypot(zoomed.x - anchor.x, zoomed.y - anchor.y) < 1.5, '滚轮缩放时指针下的节点应保持原位');
  await page.mouse.move(blank.x, blank.y);
  await tip.waitFor({ state: 'hidden' });
  assert.equal(await visible(neighbor), await visible(other));

  await page.mouse.move(zoomed.x, zoomed.y);
  await page.mouse.down();
  await page.mouse.move(zoomed.x + 18, zoomed.y + 20, { steps: 4 });
  await page.mouse.up();
  const dragged = await center(node);
  assert.ok(Math.hypot(dragged.x - zoomed.x - 18, dragged.y - zoomed.y - 20) < 2, '对象能够拖到新位置');
  const detail = page.getByRole('dialog', { name: '对象详情' });
  const waitForClosedDetail = () => page.locator('dialog.ontology-object-dialog header').waitFor({ state: 'detached' });
  assert.equal(await detail.count(), 0, '拖动后松开不能误开详情');
  const beforeOpen = await canvasState(graph);
  await page.mouse.click(dragged.x, dragged.y);
  await detail.getByRole('heading', { name: '需求修订', exact: true }).waitFor();
  assert.match(await detail.ariaSnapshot(), /RequirementRevision[\s\S]*需求管理[\s\S]*入向 2 条 · 出向 4 条/u);
  await page.keyboard.press('Escape');
  await waitForClosedDetail();
  assert.deepEqual(await canvasState(graph), beforeOpen, '关闭详情后，缩放、平移、每个节点和页面滚动位置应全部恢复');
  await node.press('Enter');
  await button(detail, '关闭对象详情').click();
  await waitForClosedDetail();
  assert.deepEqual(await canvasState(graph), beforeOpen);

  await node.evaluate((element, wheelAnchor) => {
    for (let i = 0; i < 4; i++) {
      element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: wheelAnchor.x, clientY: wheelAnchor.y, deltaY: -100 }));
    }
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, dragged);
  await button(detail, '关闭对象详情').click();
  await waitForClosedDetail();
  const afterBurst = await center(node);
  const expectedScale = dragged.scale * (zoomed.scale / anchor.scale) ** 4;
  assert.ok(Math.abs(afterBurst.scale - expectedScale) < 1e-5, '连续滚轮后立即打开详情，返回时应保留全部缩放量');
  assert.ok(Math.hypot(afterBurst.x - dragged.x, afterBurst.y - dragged.y) < 1.5, '连续缩放后指针下的对象仍应位于原处');
}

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
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 600, reducedMotion: 'reduce' });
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
    await panel.locator('[data-graph-node="RequirementRevision"]').waitFor({ state: 'attached' });
    assert.equal(await panel.locator('[data-graph-node]').count(), 160);
    const firstGraphScriptBytes = await page.evaluate(() => performance.getEntriesByType('resource')
      .filter(entry => /\/assets\/OntologyGraph[^/]*\.js$/u.test(entry.name))
      .reduce((bytes, entry) => bytes + entry.decodedBodySize, 0));
    assert.ok(firstGraphScriptBytes > 0 && firstGraphScriptBytes < 60_000,
      '模型图首屏图形脚本解压后小于 60 KB，实际 ' + firstGraphScriptBytes + ' 字节');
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
  await button(panel.getByLabel('模型图视图', { exact: true }), '领域总览').click();
  assets.length = 0;
  await admin.reload();
  const overview = panel.locator('.ontology-graph-viewport svg');
  await overview.waitFor();
  assert.equal(await overview.locator('[data-overview-group]').count(), 12);
  const requirementGroup = overview.getByRole('button', { name: '需求管理，10 个类型' });
  await admin.keyboard.press('Tab');
  await requirementGroup.focus();
  const groupTip = admin.getByRole('tooltip').filter({ hasText: '需求管理' });
  await groupTip.waitFor();
  assert.ok(await overview.locator('[data-overview-edge][data-emphasis="neighbor"]').count() > 0);
  assert.ok(await overview.locator('[data-overview-edge][data-emphasis="muted"]').count() > 0);
  await button(panel, '放大').focus();
  await groupTip.waitFor({ state: 'hidden' });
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
  const revision = detailed.locator('[data-graph-node="RequirementRevision"]');
  await checkGraphInteraction(admin, detailed, revision);
  assert.ok(await admin.evaluate(() => document.fullscreenElement?.matches('.ontology-graph-page')));
  await admin.keyboard.press('Escape');
  await button(panel, '全屏查看').waitFor();
  await button(panel, '图谱目录').click();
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
  const [from, to] = await Promise.all([center(version), center(product)]);
  const label = await version.locator('text').boundingBox();
  const textStart = { x: label.x + label.width / 2, y: label.y + label.height / 2 };
  assert.equal(await admin.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.localName, textStart), 'text');
  await admin.mouse.move(textStart.x, textStart.y);
  await admin.mouse.down();
  await admin.mouse.move(textStart.x + to.x - from.x, textStart.y + to.y - from.y, { steps: 8 });
  await admin.mouse.up();
  const moved = await center(version);
  assert.ok(Math.hypot(moved.x - to.x, moved.y - to.y) < 2,
    '鼠标拖拽应把产品版本移到产品的中心，实际 ' + JSON.stringify({ from, to, moved }));
  assert.equal(await versionEdge.count(), 0, '两个不同对象重叠时，连线不能画成自环或反向箭头');
  assert.equal(await version.locator('text').first().evaluate(element => getComputedStyle(element).userSelect), 'none');
  assert.equal(await admin.evaluate(() => getSelection()?.toString()), '', '拖拽节点不能选中文字');
  await relation.getByRole('heading', { name: '版本所属产品', exact: true }).waitFor();
  await admin.mouse.move(to.x, to.y);
  await admin.mouse.down();
  await admin.mouse.move(from.x, from.y, { steps: 8 });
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
      await button(session.panel, '图谱目录').click();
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
      const svg = session.panel.locator('.ontology-graph-viewport svg');
      await svg.scrollIntoViewIfNeeded();
      const touchNode = svg.locator('[data-graph-node="Entity"]');
      const beforePinch = await center(touchNode);
      const box = await svg.boundingBox();
      const mid = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      const fingers = radius => [-1, 1].map((side, id) => ({ x: mid.x + side * radius, y: mid.y, id }));
      const cdp = await session.page.context().newCDPSession(session.page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(32) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(24) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
      const target = await center(touchNode);
      assert.ok(Math.abs(target.scale / beforePinch.scale - .75) < .001, '双指收拢应保留最后的缩放比例');
      assert.ok(Math.hypot(target.x - mid.x - (beforePinch.x - mid.x) * .75,
        target.y - mid.y - (beforePinch.y - mid.y) * .75) < 1.5, '双指收拢应围绕两指中点缩放');
      const beforeTap = await canvasState(svg);
      await session.page.touchscreen.tap(target.x, target.y);
      const info = session.page.getByRole('dialog', { name: '对象详情' });
      await button(info, '关闭对象详情').tap();
      await info.waitFor({ state: 'hidden' });
      assert.deepEqual(await canvasState(svg), beforeTap);
      const relationships = await selectGraphMatch(session.panel, '覆盖需求修订', /^覆盖需求修订.*coversRequirement$/u);
      await relationships.getByRole('heading', { name: '覆盖需求修订', exact: true }).waitFor();
      assert.match(await relationships.ariaSnapshot(), /测试用例.*需求修订.*1\.\.\*/su);
      assert.equal(await session.panel.getByRole('button', { name: /新增|编辑/u }).count(), 0);
      await verifyRecordAccess(session.page, session.panel, role);
      await button(graphViews, '领域总览').click();
      await session.panel.getByText('双指缩放 · 单指平移 · 点按打开领域', { exact: true }).waitFor();
      const overview = session.panel.locator('.ontology-graph-viewport svg');
      await overview.scrollIntoViewIfNeeded();
      const group = overview.locator('[data-overview-group]').first();
      const overviewBefore = await center(group);
      const bounds = await overview.boundingBox();
      const anchor = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
      const touch = (x, dx) => [{ x, y: anchor.y, id: 1 }, { x: x + dx, y: anchor.y, id: 2 }];
      const overviewCdp = await session.page.context().newCDPSession(session.page);
      await overviewCdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(anchor.x - 32, 64) });
      await overviewCdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(anchor.x - 48, 96) });
      await overviewCdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.ok(Math.abs((await center(group)).scale / overviewBefore.scale - 1.5) < .001);
      const panned = await center(group);
      await overviewCdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(anchor.x, 0).slice(0, 1) });
      await overviewCdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(anchor.x + 35, 0).slice(0, 1) });
      await overviewCdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await overviewCdp.detach();
      assert.ok(Math.abs((await center(group)).x - panned.x - 35) < 1.5);
    }
    await session.page.close();
  }
});
