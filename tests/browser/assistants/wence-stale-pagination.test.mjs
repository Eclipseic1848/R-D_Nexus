import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

async function openHistory(t, count) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({
    filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' },
    seed: () => seedRecords().map(row => row.id === 'ORG-RD' ? { ...row, data: { ...row.data, nameZh: '研发中心' } } : row),
    wenceRuntimeOptions: { run: async () => ({ value: { message: '已核对项目进度。', referenceIds: [] } }) },
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => closeBrowserApp(app));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(10_000);
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();

  // 仅向本用例的内存应用按业务接口提交，使用注入的本地固定回复。
  for (let n = 1; n <= count; n++) {
    const response = await page.request.post(origin + '/api/wence/chat', {
      headers: { Origin: origin }, data: { message: '请核对项目排期 ' + n, requestId: randomUUID() },
    });
    assert.equal(response.status(), 200);
  }
  await openSidebarItem(page, '平台能力', '问策Agent');
  const history = page.locator('.wence-history');
  const older = history.getByRole('button', { name: '更早的对话', exact: true });
  const rows = history.locator('.conversation-history-open');
  const titles = () => rows.evaluateAll(items => items.map(item => item.title));
  return { page, origin, history, older, rows, titles };
}

test('问策删除后，旧分页和旧分页的网络错误均不得覆盖新列表', { timeout: 90_000 }, async t => {
  const { page, origin, history, older, rows, titles } = await openHistory(t, 35);
  const removed = [];
  for (const disconnect of [false, true]) {
    await older.waitFor();
    const initial = await titles();
    assert.equal(initial.length, 30);
    removed.push(initial[0]);
    const pending = Promise.withResolvers(), release = Promise.withResolvers();
    const routePattern = '**/api/wence?beforeTime=*';
    await page.route(routePattern, async route => {
      const response = await route.fetch();
      pending.resolve(await response.json());
      await release.promise;
      if (disconnect) await route.abort('connectionclosed');
      else await route.fulfill({ response });
    }, { times: 1 });

    const delivered = page.waitForEvent(disconnect ? 'requestfailed' : 'requestfinished',
      request => request.url().startsWith(origin + '/api/wence?beforeTime='));
    try {
      await older.click();
      const stale = await pending.promise;
      assert.equal(stale.threads.length, 35 - removed.length + 1 - 30);
      page.once('dialog', dialog => dialog.accept());
      const refresh = page.waitForResponse(origin + '/api/wence');
      await history.getByRole('button', { name: '删除对话 · ' + initial[0], exact: true }).click();
      const fresh = await (await refresh).json();
      assert.equal(fresh.threads.length, 30);
      // 删除首行后，原第二页的首行应补到第一页，旧分页若被合并则会多出其余旧行。
      assert.equal(fresh.threads.at(-1).id, stale.threads[0].id);
      await history.getByTitle(stale.threads[0].title, { exact: true }).waitFor();
      assert.deepEqual(await titles(), fresh.threads.map(row => row.title));
      // 新游标不应继续等待上一轮尚未返回的分页请求。
      assert(await older.isVisible() && await older.isEnabled());
    } finally {
      release.resolve();
    }
    await delivered;
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await older.waitFor();
    assert.equal(await history.getByRole('alert').count(), 0);
    assert.equal(await rows.count(), 30);
    for (const title of removed) assert(!(await titles()).includes(title));
  }
  // 发起请求后按钮文案会临时变为“正在读取…”，旧名称消失不能证明最后一页已经渲染。
  await older.click();
  await rows.nth(32).waitFor();
  const final = await titles();
  assert.equal(await older.count(), 0);
  assert.equal(final.length, 33);
  assert.equal(new Set(final).size, 33);
  for (const title of removed) assert(!final.includes(title));
});

test('问策加载两页后删除，重读首页期间不能用旧游标跳过中间一页', { timeout: 90_000 }, async t => {
  const { page, origin, history, older, rows, titles } = await openHistory(t, 62);
  await older.click();
  await rows.nth(59).waitFor();
  const initial = await titles();
  await page.route('**/api/wence?beforeTime=*', route => route.abort('connectionclosed'), { times: 1 });
  await older.click();
  await history.getByRole('alert').waitFor();

  const pending = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route(origin + '/api/wence', async route => {
    const response = await route.fetch();
    pending.resolve(await response.json());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    page.once('dialog', dialog => dialog.accept());
    await history.getByRole('button', { name: '删除对话 · ' + initial[0], exact: true }).click();
    const fresh = await pending.promise;
    assert.equal(fresh.threads.length, 30);
    await rows.nth(59).waitFor({ state: 'detached' });
    assert(!(await older.isVisible() && await older.isEnabled()));
  } finally {
    release.resolve();
  }
  await rows.nth(30).waitFor({ state: 'detached' });
  assert.equal(await history.getByRole('alert').count(), 0);
  await older.click();
  await rows.nth(59).waitFor();
  await older.click();
  await rows.nth(60).waitFor();
  const final = await titles();
  assert.deepEqual(final.slice(0, 59), initial.slice(1));
  assert.equal(final.length, 61);
  assert.equal(new Set(final).size, 61);
  assert(!final.includes(initial[0]));
  assert.equal(await older.count(), 0);
});
