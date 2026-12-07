import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { assistantRecordTabs, businessModules } from '../../../src/management/management.js';
import { pageTourContext } from '../../../src/onboarding/page-context.js';
import { businessTourSteps } from '../../../src/onboarding/businessTours.ts';

test('项目计划教程随实际可用操作变化，访客看建议、成员编辑草稿、经理确认保存', { timeout: 65_000 }, async t => {
  const run = async ({ input, tools }) => {
    const { documents } = await tools[0].execute({});
    const proof = documents.find(item => item.id === 'REV-017-2');
    return { value: { reply: input.previousPlan ? '已核对交付顺序。' : '先核对验收范围。',
      plan: { tasks: [{ key: 'verify', title: '复核交付范围', evidence: proof ? [{ sourceId: proof.id, quote: proof.text.slice(0, 10) }] : [] }], milestones: [] } } };
  };
  const app = createApp({ filename: ':memory:', seed: seedRecords, projectPlanningRuntimeOptions: { run } });
  t.after(() => closeBrowserApp(app));
  const version = app.store.records().find(record => record.id === 'VER-012');
  const planId = 'VersionPlan-guide';
  app.store.save([{ ...version, id: planId, type: 'ProductPlan', frozen: true, data: { entityId: planId,
    nameZh: '交付范围核对', plansFor: [version.id], aboutEntity: ['REQ-017', 'REV-017-2'] } }]);
  const time = '2026-11-20T08:00:00Z';
  app.store.saveThread('manager', { id: 'guide-version', kind: 'product-version-planning', requirementId: 'REQ-017',
    revisionId: 'REV-017-2', updatedAt: time, selection: { productId: version.data.versionOf, targetVersionId: version.id, referenceVersionId: version.id },
    items: [{ title: '验收范围', scope: '核对交付清单', acceptanceCriteria: '逐项核对', disposition: 'include' }],
    receipt: { recordId: planId, targetVersionId: version.id, savedAt: time } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  for (const role of ['viewer', 'member', 'manager']) {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6_000);
    await page.context().addCookies([{ url: origin, name: 'rd_session', value: app.store.createSession({ id: role }) }]);
    const button = name => page.getByRole('button', { name, exact: true });
    const skip = () => page.locator('.tour-overlay:modal').getByRole('button', { name: '跳过', exact: true }).click();
    const viewer = role === 'viewer', manager = role === 'manager';
    await page.goto(origin + '/#' + (manager ? 'D04/projects' : 'D04/project-plans'));
    await skip();
    if (manager) {
      await page.locator('[data-record-id="PRJ-A"]').getByRole('button', { name: '按目标拆解任务' }).click();
    } else {
      const label = viewer ? '查看计划建议' : '讨论项目计划';
      const row = page.locator('[data-record-id="REQ-017"]');
      await row.getByRole('button', { name: label, exact: true }).waitFor();
      await row.locator('.object-name').click();
      await skip();
      await button(label).waitFor();
      await button('查看版本范围').click();
      await skip();
      await button(label).click();
    }
    assert.ok(!(await completeTour(page)).includes('确认并保存项目计划'));
    await button(viewer ? '生成计划建议' : '拟订计划').click();
    await page.getByText('先核对验收范围。', { exact: true }).waitFor();
    if (viewer) {
      await page.getByRole('heading', { name: '项目计划建议' }).waitFor();
      assert.equal(await page.locator('.pplan-draft input, .pplan-draft select, .pplan-draft textarea, .pplan-draft button').count(), 0);
      await page.getByText('查看计划引用', { exact: true }).first().click();
      assert.equal(await page.locator('.pplan-evidence a').first().getAttribute('href'), '#record%2FREV-017-2');
      await page.getByLabel('给项目计划助手的消息').fill('这项建议应先做什么？');
      await button('发送').click();
      await page.getByText('已核对交付顺序。', { exact: true }).waitFor();
    } else {
      await page.getByLabel('任务名称').first().fill('复核交付清单');
    }
    await button('新手教程').click();
    const steps = await completeTour(page);
    assert.equal(steps.includes('调整计划草稿'), !viewer, role);
    assert.equal(steps.includes('确认并保存项目计划'), manager, role);
    if (manager) {
      await button('确认并保存项目计划').click();
      await page.getByRole('heading', { name: '已保存项目计划' }).waitFor();
      await button('复核交付清单').waitFor();
    } else assert.equal(await button('确认并保存项目计划').count(), 0);
    await page.close();
  }
});

async function completeTour(page) {
  const tutorial = page.locator('.tour-overlay:modal');
  const titles = [];
  for (let i = 0; i < 20; i++) {
    titles.push(await tutorial.getByRole('heading').innerText());
    const finish = tutorial.getByRole('button', { name: '完成', exact: true });
    if (await finish.count()) {
      await finish.click();
      await tutorial.waitFor({ state: 'detached' });
      return titles;
    }
    await tutorial.getByRole('button', { name: '下一步', exact: true }).click();
  }
  assert.fail('引导未结束');
}

test('业务管理每个分类有独立教程，模块首页与首个分类共用完成状态', () => {
  const keys = new Set();
  for (const [id, module] of Object.entries({ ...businessModules, work: { tabs: [{ id: 'logs', label: '工作日报' }, { id: 'allocations', label: '工作安排' }] } })) {
    const page = route => pageTourContext({ route, title: module.label || '工作填报', state: { user: { role: 'member' } } });
    assert.equal(page(id).pageKey, page(id + '/' + module.tabs[0].id).pageKey);
    for (const tab of [...module.tabs, assistantRecordTabs[id]].filter(Boolean)) {
      const context = page(id + '/' + tab.id);
      assert.ok(!keys.has(context.pageKey), context.pageKey);
      keys.add(context.pageKey);
      const steps = businessTourSteps(context);
      assert.equal(steps[0].title, tab.label);
      assert.ok(steps.every(step => step.target && step.title && step.body), context.pageKey);
    }
  }
});

test('从侧栏逐个进入全部业务分类并播放对应教程', { timeout: 120_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto('http://127.0.0.1:' + app.server.address().port + '/#home');
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  const guide = page.locator('[data-onboarding-overlay]:modal');
  const skip = guide.getByRole('button', { name: '跳过', exact: true });
  await skip.click();
  const modules = { ...businessModules, work: { label: '工作填报', tabs: [{ label: '工作日报' }, { label: '工作安排' }] } };
  const groups = { D01: '组织与资源', D02: '研发交付', D03: '研发交付', D04: '研发交付', D05: '研发交付',
    D06: '组织与资源', D07: '研发交付', D08: '经营管理', D09: '经营管理', D10: '经营管理', D11: '数据与治理' };
  for (const [id, module] of Object.entries(modules)) {
    await openSidebarItem(page, groups[id], module.label);
    for (const [index, tab] of [...module.tabs, assistantRecordTabs[id]].filter(Boolean).entries()) {
      if (index) await page.getByRole('tab', { name: new RegExp('^' + tab.label + '(?:\\s|$)') }).click();
      await guide.getByRole('heading', { name: tab.label, exact: true }).waitFor();
      await skip.click();
    }
  }
});

test('手机从已批准修订打开测试设计教程，记录表单可重播，访客只学习可见操作', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());

  async function login(user, route) {
    const page = await browser.newPage({ viewport: { width: 390, height: 720 } });
    page.setDefaultTimeout(7000);
    await page.goto(url + '/#' + route);
    await page.getByLabel('账号', { exact: true }).fill(user);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    return page;
  }
  const member = await login('member', 'D05/test-design');
  const tour = member.locator('.tour-overlay:modal');
  const skip = () => tour.getByRole('button', { name: '跳过', exact: true }).click();
  await skip();
  await member.locator('[data-record-id="REV-017-2"]').getByRole('button', { name: '拟订测试用例', exact: true }).click();
  await tour.getByRole('heading', { name: '测试设计助手' }).waitFor();
  assert.ok(await member.locator('[data-tour-ready="assistant"]').count());
  await skip();

  await member.goto(url + '/#D02/requirements');
  await skip();
  await member.locator('.management-buttons [data-create-type="Requirement"]').click();
  const form = member.locator('dialog.dialog:modal');
  await tour.getByRole('heading', { name: '填写业务信息' }).waitFor();
  await skip();
  await form.getByRole('button', { name: '新手教程' }).click();
  await tour.getByRole('heading', { name: '填写业务信息' }).waitFor();
  await member.keyboard.press('Escape');
  await form.getByRole('button', { name: '取消', exact: true }).click();
  await form.waitFor({ state: 'hidden' });

  const viewer = await login('viewer', 'D02/requirements');
  const titles = await completeTour(viewer);
  assert.ok(titles.includes('打开一条记录'));
  assert.ok(!titles.includes('新建需求') && !titles.includes('开始分析新需求'));
  assert.equal(await viewer.locator('.management-buttons [data-create-type]').count(), 0);

  const admin = await login('admin', 'record/REQ-017');
  const actionTour = admin.locator('.tour-overlay:modal');
  await actionTour.getByRole('button', { name: '跳过', exact: true }).click();
  await admin.locator('.bd-action-button[data-action="requirement.change"]').click();
  await actionTour.getByRole('heading', { name: '申请需求变更' }).waitFor();
  await actionTour.getByRole('button', { name: '下一步' }).click();
  await actionTour.getByRole('heading', { name: '确认提交' }).waitFor();
  await actionTour.getByRole('button', { name: '完成' }).click();
  await admin.locator('[data-submit-action="requirement.change"]').waitFor();
  await admin.keyboard.press('Escape');
  await admin.locator('dialog.dialog:modal').waitFor({ state: 'hidden' });
});

test('列表按按钮顺序讲解当前岗位的全部助手，访客只看自己能用的入口', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const cases = {
    member: [['D01/worklogs', ['帮我填日报']], ['D02/requirements', ['整理需求草稿', '开始分析新需求']]],
    manager: [['D01/worklogs', ['核对本周人员投入', '帮我填日报']], ['D01/allocations', ['核对本周人员投入', '匹配人员与排期']]],
    viewer: [['D01/worklogs', []], ['D10/observations', ['查看本月经营简报', '经营问数']]],
  };
  const knownActions = new Set(Object.values(cases).flatMap(items => items.flatMap(([, actions]) => actions)));
  for (const [user, routes] of Object.entries(cases)) {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6_000);
    await page.goto(url + '/#' + routes[0][0]);
    await page.getByLabel('账号', { exact: true }).fill(user);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    for (const [index, [route, expected]] of routes.entries()) {
      if (index) await page.goto(url + '/#' + route);
      const titles = await completeTour(page);
      const buttons = await page.locator('.management-buttons [data-assistant-purpose]:visible:enabled').allTextContents();
      assert.deepEqual(buttons, expected, user + ' ' + route);
      assert.deepEqual(titles.filter(title => knownActions.has(title)), buttons, user + ' ' + route);
      assert.ok(titles.includes('导出筛选结果'));
      if (route === 'D01/worklogs') assert.equal(titles.includes('填写日报'), user !== 'viewer');
    }
    if (user === 'viewer') {
      await page.goto(url + '/#D11/sources');
      await completeTour(page);
      await page.locator('.management-buttons [data-assistant-purpose="governance.review"]').click();
      const titles = await completeTour(page);
      assert.ok(titles.includes('向治理助手提问'));
      assert.ok(!titles.includes('保存核对结果'));
      await page.locator('#governance-question').fill('哪些字段有冲突？');
    }
    await page.close();
  }
});
