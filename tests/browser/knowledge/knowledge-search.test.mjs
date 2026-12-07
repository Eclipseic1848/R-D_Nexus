import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { answerFromRetrievedPassage } from './knowledge-model.mjs';

test('只读员工从知识列表和详情检索，刷新后返回原列表或原记录', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords, knowledgeRuntimeOptions: { run: answerFromRetrievedPassage } });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const search = page.getByRole('textbox', { name: '检索问题' });
  const listAction = page.locator('.management-toolbar').getByRole('button', { name: '查研发知识' });

  // 模拟用户在浏览器派发页签的 hashchange 事件前开始筛选。
  await page.addInitScript(() => {
    window.addEventListener('hashchange', function delay(event) {
      if (decodeURIComponent(new URL(event.newURL).hash) !== '#D07/knowledge') return;
      window.removeEventListener('hashchange', delay, true);
      event.stopImmediatePropagation();
      window.addEventListener('input', () => setTimeout(() => {
        window.dispatchEvent(new HashChangeEvent('hashchange', event));
      }, 0), { once: true });
    }, true);
  });
  await page.goto(`http://127.0.0.1:${app.server.address().port}`);
  await page.getByLabel('账号', { exact: true }).fill('viewer');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '知识成果' }).click();
  await page.getByRole('heading', { name: '文档与报告', exact: true }).waitFor();
  await listAction.click({ timeout: 5_000 });
  await search.fill('本体关系建模规范');
  await button('发送').click();
  const reference = page.getByRole('region', { name: '原文出处' }).getByRole('button', { name: /本体关系建模规范/u });
  await reference.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.getByText('本人可查看的知识条目、经验教训、论文及其文字附件').isVisible());
  await page.setViewportSize({ width: 1280, height: 720 });
  const queryPage = page.url();
  await reference.click();
  await page.getByRole('heading', { name: '本体关系建模规范', exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL(queryPage);
  await page.reload();
  await page.getByRole('button', { name: /^返回/u }).click();
  await page.getByRole('heading', { name: '文档与报告', exact: true }).waitFor();

  await page.getByRole('tab', { name: /知识与代码/u }).click();
  const filter = page.getByRole('textbox', { name: '搜索当前记录' });
  await filter.fill('本体关系建模规范');
  const recordButton = button('本体关系建模规范');
  await recordButton.waitFor();
  const filteredList = page.url();
  await listAction.click();
  await search.waitFor();
  await page.reload();
  await page.getByRole('button', { name: /^返回/u }).click();
  await page.waitForURL(filteredList);
  assert.equal(await filter.inputValue(), '本体关系建模规范');

  await recordButton.click();
  await page.getByRole('tab', { name: '历史记录', exact: true }).click();
  const detail = page.url();
  await button('查研发知识').click();
  await search.fill('zxqv9876');
  await button('发送').click();
  await page.getByText(/没有找到相关记录/u).waitFor();
  assert.equal(await reference.count(), 0);
  await page.reload();
  await page.getByRole('button', { name: /^返回/u }).click();
  await page.waitForURL(detail);
  await page.getByRole('heading', { name: '历史与追溯', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
