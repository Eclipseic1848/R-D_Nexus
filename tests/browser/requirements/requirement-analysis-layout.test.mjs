import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('需求池进入空白分析，长历史独立于对话，电脑与手机均可切换并找回草稿', { timeout: 50_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  const title = n => '巡检设备与工单协作需求 ' + n;
  const question = n => '请核对巡检到期时间 ' + n;
  const summary = n => '设备台账需核对的范围 ' + n;
  for (let n = 1; n <= 36; n++) {
    app.store.saveThread('manager', {
      id: randomUUID(), kind: 'requirement-analysis', title: title(n), updatedAt: new Date(Date.UTC(2026, 10, 23, 1, n)).toISOString(),
      messages: [{ id: randomUUID(), role: 'user', content: question(n) }], materials: [],
      analysis: { summary: summary(n), requirements: [] },
    });
  }
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); await app.close(); });
  const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(8_000);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '开始分析新需求' }).click();

  const chat = page.getByRole('region', { name: '需求分析对话' });
  const log = chat.getByRole('log', { name: '对话消息' });
  const questionBox = chat.getByRole('textbox', { name: '需求或追问' });
  const send = chat.getByRole('button', { name: '发送', exact: true });
  const assessment = page.getByRole('region', { name: '当前评估' });
  const history = page.getByRole('list', { name: /历史对话/ });
  const toggle = page.locator('summary').filter({ hasText: /历史对话/ });
  const details = toggle.locator('..');
  await history.waitFor();
  assert.equal(await details.evaluate(element => element.open), true);
  assert.equal(await history.locator('[aria-current="true"]').count(), 0);
  await log.getByText('客户想做什么？', { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '');
  assert.equal(await chat.getByRole('list', { name: /历史对话/ }).count(), 0);

  for (const [width, height] of [[1366, 768], [1280, 650]]) {
    await page.setViewportSize({ width, height });
    const panel = await chat.boundingBox(), messages = await log.boundingBox();
    const list = await history.boundingBox(), review = await assessment.boundingBox();
    const submit = await send.boundingBox(), input = await questionBox.boundingBox();
    assert.ok(list.x >= panel.x + panel.width - 1 && review.x >= panel.x + panel.width - 1);
    assert.ok(messages.height >= panel.height * 0.4, '长历史展开后，对话正文仍占据主要空间');
    assert.ok(input.y >= 0 && submit.y + submit.height <= height, '输入和发送应完整位于桌面首屏');
    await toggle.click();
    const collapsed = await log.boundingBox();
    assert.ok(Math.abs(collapsed.height - messages.height) <= 1, '收起辅助区不会改变消息区高度');
    await toggle.click();
  }
  await questionBox.fill('新需求草稿：保留巡检设备编号');
  const openThread = n => history.getByRole('button', { name: new RegExp('^' + title(n) + '\\s') });
  await openThread(36).click();
  await log.getByText(question(36), { exact: true }).waitFor();
  await assessment.getByText(summary(36), { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '');
  await questionBox.fill('历史会话草稿：补充责任人');
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileChat = await chat.boundingBox(), mobileAssessment = await assessment.boundingBox(), mobileHistory = await history.boundingBox();
  assert.ok(mobileAssessment.y >= mobileChat.y + mobileChat.height - 1 && mobileHistory.y >= mobileAssessment.y + mobileAssessment.height - 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await log.getByText('客户想做什么？', { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '新需求草稿：保留巡检设备编号');
  await page.getByRole('button', { name: '更早对话', exact: true }).click();
  await openThread(1).click();
  await log.getByText(question(1), { exact: true }).waitFor();
  await assessment.getByText(summary(1), { exact: true }).waitFor();
  await openThread(36).focus();
  await openThread(36).press('Enter');
  await log.getByText(question(36), { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '历史会话草稿：补充责任人');
});
