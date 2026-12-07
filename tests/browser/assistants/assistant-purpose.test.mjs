import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('同一助手在列表、记录和详情说明一致，键盘和窄屏滚动均可办理', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const seed = () => {
    const records = seedRecords();
    const item = records.find(record => record.type === 'KnowledgeItem');
    for (let i = 1; i <= 8; i++) {
      const id = 'PURPOSE-KNOWLEDGE-' + i;
      records.push({ ...item, id, data: { ...item.data, entityId: id, nameZh: '巡检知识条目 ' + i } });
    }
    return records;
  };
  const app = createApp({ filename: ':memory:', initialPassword: password, seed });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10_000);
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const tooltip = page.getByRole('tooltip');
  async function readPurpose(trigger) {
    await tooltip.waitFor();
    const key = await trigger.getAttribute('data-assistant-purpose');
    assert.ok(key);
    const id = 'assistant-purpose-' + key;
    assert.ok((await trigger.getAttribute('aria-describedby')).split(/\s+/u).includes(id));
    const text = (await tooltip.innerText()).trim();
    assert.equal(await page.locator('[id="' + id + '"]').textContent(), text);
    return text;
  }
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button(page, '登录').click();
  const nav = page.getByRole('navigation', { name: '主导航' });
  const desk = button(nav, '我的工作台');
  await desk.hover();
  assert.match(await readPurpose(desk), /待办/u);
  await button(nav, '知识成果').click();
  const toolbar = page.locator('.management-toolbar');
  const list = button(toolbar, '查研发知识');
  await list.hover();
  const purpose = await readPurpose(list);
  assert.match(purpose, /原文|出处|来源/u);
  await tooltip.hover();
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  await page.mouse.move(0, 0);
  await list.hover();
  assert.equal(await readPurpose(list), purpose);

  await page.mouse.move(0, 0);
  await list.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert.ok(await list.evaluate(el => el === document.activeElement));
  assert.equal(await readPurpose(list), purpose);
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: '检索问题' }).waitFor();
  await page.getByRole('button', { name: /^返回/u }).click();

  await page.getByRole('tab', { name: /知识与代码/u }).click();
  const row = page.getByRole('row').filter({ has: button(page, '巡检知识条目 5') });
  const rowAction = button(row, '查研发知识');
  await page.setViewportSize({ width: 320, height: 520 });
  await rowAction.evaluate(el => el.scrollIntoView({ block: 'end' }));
  await button(row, '巡检知识条目 5').focus();
  await page.keyboard.press('Tab');
  assert.ok(await rowAction.evaluate(el => el === document.activeElement));
  assert.equal(await readPurpose(rowAction), purpose);
  async function checkPosition() {
    const box = await tooltip.boundingBox(), anchor = await rowAction.boundingBox();
    assert.ok(box && anchor);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 320 && box.y + box.height <= 520);
    assert.ok(Math.max(box.y - anchor.y - anchor.height, anchor.y - box.y - box.height) <= 24);
    assert.ok(await tooltip.evaluate(el => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return [[left + 6, top + 6], [right - 6, bottom - 6]].every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
    }));
  }
  await checkPosition();
  const beforeScroll = await rowAction.boundingBox();
  await page.evaluate(() => window.scrollBy(0, 75));
  await page.waitForFunction(before => document.activeElement.getBoundingClientRect().y < before - 50, beforeScroll.y);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkPosition();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  await button(row, '巡检知识条目 5').click();
  await page.getByRole('heading', { name: '巡检知识条目 5', exact: true }).waitFor();
  const detail = button(page, '查研发知识');
  await detail.hover();
  assert.equal(await readPurpose(detail), purpose);
  await detail.click();
  await page.getByRole('textbox', { name: '检索问题' }).waitFor();
  assert.match(decodeURIComponent(new URL(page.url()).hash), /assistant\/knowledge\/PURPOSE-KNOWLEDGE-5/u);
  await tooltip.waitFor({ state: 'hidden' });
});
