import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';
import { assistantRecordTabs, businessModules } from '../../src/management.js';
import { pageTourContext } from '../../src/onboarding/page-context.js';
import { businessTourSteps } from '../../src/onboarding/businessTours.ts';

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
  t.after(() => app.close());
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
  for (const [id, module] of Object.entries(modules)) {
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: module.label, exact: true }).click();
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
  t.after(() => app.close());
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
  t.after(() => app.close());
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
