import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('从我的记忆打开工作台，输入框首次出现就有偏好示例，已有草稿不被覆盖', { timeout: 30_000 }, async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, memoryBackend: null });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  await page.context().addCookies([{ url, name: 'rd_session', value: app.store.createSession({ id: 'member' }) }]);
  await page.goto(url);
  for (const expected of ['以后汇报项目先讲风险。', '保留我的原草稿']) {
    await openSidebarItem(page, '我的账户', '我的记忆');
    const start = page.getByRole('button', { name: '去工作台设置偏好' });
    await start.waitFor();
    const first = await start.evaluate(button => new Promise(resolve => {
      const observer = new MutationObserver(() => {
        const field = document.querySelector('main textarea');
        if (!field) return;
        observer.disconnect();
        resolve([field.value, document.activeElement === field]);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      button.click();
    }));
    assert.deepEqual(first, [expected, true]);
    await page.getByRole('textbox', { name: '向工作助手提问' }).fill('保留我的原草稿');
  }
});

test('工作台和审计按需加载，首次打开无需等待额外定时器', { timeout: 30_000 }, async () => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
    const page = await returningUserPage(browser, app);
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    const nav = page.getByRole('navigation', { name: '主导航' });
    const enter = name => nav.getByRole('button', { name, exact: true }).dispatchEvent('click');
    const chunk = Promise.withResolvers();
    await page.route('**/assets/WorkBench-*.js', route => chunk.resolve(route));
    await page.clock.install();
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();

    // 暂停页面时钟，但仍由真实服务返回脚本与数据。避免用机器运行速度判断加载是否及时。
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    await enter('我的工作台');
    const route = await chunk.promise;
    assert.ok(await page.getByText('正在打开工作台…', { exact: true }).isVisible());
    await route.continue();
    await page.getByRole('region', { name: '待办事项' }).waitFor({ timeout: 5000 });
    await enter('数据与治理');
    await enter('操作审计');
    await page.getByRole('textbox', { name: '搜索审计记录' }).waitFor({ timeout: 5000 });
    await page.clock.runFor(1);
    await page.getByRole('row').filter({ hasText: '登录' }).first().waitFor({ timeout: 5000 });
  } finally {
    await browser?.close();
    await app.close();
  }
});
