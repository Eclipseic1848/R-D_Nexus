import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';

test('成员从我的工作台询问待办、查看提醒并打开原任务', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const futureTask = '核对后续接口文档';
  const seed = () => {
    const records = seedRecords();
    const task = records.find(record => record.id === 'TASK-032');
    task.data.plannedStart = '2000-01-01';
    task.data.plannedEnd = '2000-01-02';
    const upcoming = records.find(record => record.id === 'TASK-034');
    Object.assign(upcoming.data, { nameZh: futureTask, ownedBy: 'PERSON-CHEN', plannedEnd: '2099-01-01' });
    return records;
  };
  const app = createApp({ filename: ':memory:', initialPassword: password, seed });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const page = await browser.newPage({ viewport: { width: 1366, height: 840 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('member');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  await page.getByRole('link', { name: /^研发管理/u }).waitFor();
  assert.equal(await page.getByText('统一业务工作空间', { exact: true }).count(), 0);

  const nav = page.getByRole('navigation', { name: '主导航' });
  const workbench = nav.getByRole('button', { name: '我的工作台', exact: true });
  const inbox = nav.getByRole('button', { name: /^我的待办/u });
  await inbox.waitFor();
  await workbench.click();
  await page.getByRole('heading', { name: '我的工作台', exact: true }).waitFor();
  assert.equal(await workbench.getAttribute('aria-current'), 'page');

  const ownTask = '修复跨版本证据筛选';
  const otherTask = '完成历史修订回归验证';
  const taskButton = scope => scope.getByRole('button', { name: /^修复跨版本证据筛选/u });
  await taskButton(page.getByRole('region', { name: '近期提醒' })).waitFor();
  await page.getByRole('region', { name: '待办事项' }).getByText(futureTask, { exact: true }).waitFor();
  assert.equal(await page.locator('main').getByText(otherTask, { exact: true }).count(), 0);

  const question = page.getByRole('textbox', { name: '向工作助手提问' });
  await question.fill('哪些事项已经逾期？');
  await question.press('Enter');
  const conversation = page.getByRole('log');
  await taskButton(conversation).waitFor();
  assert.equal(await conversation.getByText(futureTask, { exact: true }).count(), 0);
  await taskButton(conversation).click();
  await page.getByRole('heading', { name: ownTask, exact: true }).waitFor();
  assert.match(decodeURIComponent(new URL(page.url()).hash), /^#record\/TASK-032\?/u);
  const action = page.getByRole('dialog', { name: '提交任务成果验收' });
  await action.waitFor();
  await page.keyboard.press('Escape');
  await action.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '返回我的工作台', exact: true }).click();
  await taskButton(conversation).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.getByRole('button', { name: '打开导航' }).click();
  await inbox.click();
  await page.getByRole('heading', { name: '我的待办', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
