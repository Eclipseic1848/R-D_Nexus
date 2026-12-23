import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('工作台与问策历史的长标题、移动定位、翻页和键盘删除', { timeout: 35_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, initialAdmin: { username: 'admin' } });
  const prefix = '请依据研发中心本周已确认的业务记录核对此次产品发布前需要复查的巡检项目风险，并分别说明';
  for (const kind of ['wence', 'workbench']) {
    const count = kind === 'wence' ? 35 : 2;
    for (let i = count; i >= 1; i--) {
      const title = i === 1 ? prefix + '备件到货时间' : i === 2 ? prefix + '设备验收负责人' : '项目排期 ' + i;
      app.store.saveThread('admin', { id: randomUUID(), kind, title: title.slice(0, 45), updatedAt: new Date(Date.UTC(2026, 9, 10, 2, 60 - i)).toISOString(),
        messages: [{ id: randomUUID(), role: 'user', message: title }] });
    }
  }
  const older = Promise.withResolvers();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { older.resolve(); await browser.close(); await app.close(); });
  const page = await returningUserPage(browser, app, { viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '主导航' });
  const list = page.getByRole('list', { name: '历史对话', exact: true });
  const rows = list.getByRole('listitem');
  async function checkTitles() {
    for (const [i, suffix] of ['备件到货时间', '设备验收负责人'].entries()) {
      const label = rows.nth(i).getByRole('button').first().locator('> span');
      await label.waitFor();
      const result = await label.evaluate((span, suffix) => {
        const line = span.lastElementChild;
        if (!line?.textContent.endsWith(suffix)) return { visible: false, label: span.textContent };
        const range = document.createRange();
        range.selectNodeContents(line);
        const text = range.getBoundingClientRect(), box = span.getBoundingClientRect();
        const lineHeight = line.getBoundingClientRect().height;
        return { visible: text.right <= box.right + 1 && text.bottom <= box.bottom + 1 && box.height <= 2 * lineHeight + 1,
          text: text.toJSON(), box: box.toJSON(), lineHeight };
      }, suffix);
      assert.ok(result.visible, '应看清长标题结尾的业务区别 ' + JSON.stringify(result));
    }
  }
  await nav.getByRole('button', { name: '我的工作台' }).click();
  async function checkLeftHistory(dialogue) {
    const toggle = page.locator('#personal-chat-history summary');
    const panel = page.locator('#personal-chat-history');
    const before = await dialogue.boundingBox();
    const side = await panel.boundingBox();
    assert.ok(side.x + side.width <= before.x, '桌面端历史栏应完整位于对话左侧');
    await toggle.press('Space');
    assert.equal(await list.isVisible(), false);
    const after = await dialogue.boundingBox();
    assert.ok(after.width > before.width + 100 && after.x < before.x, '收起历史后对话向左扩展');
    await toggle.press('Enter');
    assert.equal(await list.isVisible(), true);
    assert.equal((await dialogue.boundingBox()).x, before.x);
  }
  await checkTitles();
  await checkLeftHistory(page.locator('.workbench-dialogue'));
  await openSidebarItem(page, '平台能力', '问策Agent');
  await checkTitles();
  assert.equal(await rows.count(), 30);
  const toggle = page.locator('#personal-chat-history summary');
  await checkLeftHistory(page.locator('.wence-dialogue'));
  assert.equal(await rows.count(), 30);
  await toggle.click();
  await page.setViewportSize({ width: 390, height: 844 });
  const jump = page.getByRole('button', { name: '历史对话', exact: true });
  const header = page.getByRole('heading', { name: '问策Agent', exact: true });
  assert.ok(Math.abs((await jump.boundingBox()).y - (await header.boundingBox()).y) < 45);
  await jump.click();
  assert.equal(await list.evaluate(element => element === document.activeElement), true);
  assert.equal(await list.locator('[aria-current="true"]').count(), 0);
  const box = await list.boundingBox();
  assert.ok(box.y >= 0 && box.y < 844);
  await checkTitles();
  let pages = 0;
  await page.route('**/api/wence?beforeTime=*', async route => {
    pages++;
    await older.promise;
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ json: { ...body, threads: [body.threads[0], ...body.threads] } });
  });
  await page.getByRole('button', { name: '更早的对话' }).evaluate(button => { button.click(); button.click(); });
  await page.getByRole('button', { name: '正在读取…' }).waitFor();
  older.resolve();
  await list.getByText('项目排期 35', { exact: true }).waitFor();
  assert.equal(pages, 1);
  assert.equal(await rows.count(), 35);
  assert.equal(new Set(await rows.locator('.conversation-history-open').evaluateAll(buttons => buttons.map(b => b.title))).size, 35);

  await page.setViewportSize({ width: 1280, height: 720 });
  await nav.getByRole('button', { name: '我的工作台' }).click();
  page.on('dialog', dialog => dialog.accept());
  for (const remaining of [1, 0]) {
    const remove = rows.first().getByRole('button', { name: /^删除对话/ });
    await remove.focus();
    await remove.press('Enter');
    await page.waitForFunction(n => document.querySelectorAll('#personal-chat-history li').length === n, remaining);
    if (remaining) assert.equal(await rows.first().getByRole('button').first().evaluate(b => b === document.activeElement), true);
    else assert.equal(await page.locator('#personal-chat-history summary').evaluate(e => e === document.activeElement), true);
  }
});
