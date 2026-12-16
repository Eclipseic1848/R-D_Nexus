import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

const build = new URL('../../../deliverables/device-booking/device-booking-0.1.1.html', import.meta.url);
const day = '2026-12-02T';
const cases = [
  ['BOOK-01 完全重复', 'terminal-a', '09:00', '11:00', false],
  ['BOOK-02 部分重叠', 'terminal-a', '10:00', '12:00', false],
  ['BOOK-03 包含已有时段', 'terminal-a', '08:30', '11:30', false],
  ['BOOK-04 紧接已有时段之后', 'terminal-a', '11:00', '12:00', true],
  ['BOOK-05 不同设备同一时段', 'terminal-b', '09:00', '11:00', true],
  ['BOOK-06 起止颠倒', 'terminal-a', '11:00', '10:30', false],
  ['在已有时段内', 'terminal-a', '09:30', '10:30', false],
  ['从前方部分重叠', 'terminal-a', '08:30', '09:01', false],
  ['紧接已有时段之前', 'terminal-a', '08:30', '09:00', true],
  ['零时长', 'terminal-a', '12:00', '12:00', false],
];

test('设备预约修复构建按设备核对实际重叠时间', async t => {
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: 'Asia/Shanghai' });
  const rows = page.locator('#reservations tr');
  async function submit(device, start, end, accepted) {
    const count = await rows.count();
    await page.getByLabel('设备', { exact: true }).selectOption(device);
    await page.getByLabel('开始时间').fill(start);
    await page.getByLabel('结束时间').fill(end);
    await page.getByRole('button', { name: '登记预约' }).click();
    const message = page.getByRole('status');
    assert.equal(await message.getAttribute('data-outcome'), accepted ? 'accepted' : 'rejected');
    assert.match(await message.innerText(), accepted ? /已登记/ : end <= start ? /结束时间必须晚于/ : /已有预约/);
    assert.equal(await rows.count(), count + Number(accepted));
  }
  for (const [label, device, from, to, accepted] of cases) {
    await t.test(label, async () => {
      await page.goto(build.href);
      assert.equal(await rows.count(), 1);
      assert.deepEqual(await rows.first().locator('td').allTextContents(),
        ['联调终端 A', '2026-12-02 09:00', '2026-12-02 11:00']);
      await submit(device, day + from, day + to, accepted);
    });
  }
  await t.test('连续登记时也检查刚刚新增的跨日预约', async () => {
    await page.goto(build.href);
    await submit('terminal-b', day + '23:00', '2026-12-03T01:00', true);
    await submit('terminal-b', '2026-12-03T00:59', '2026-12-03T02:00', false);
    await submit('terminal-b', '2026-12-03T01:00', '2026-12-03T02:00', true);
  });
});

test('产品版本可附上 HTML 修复构建，重新打开后只按原件下载', { timeout: 35_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await openSidebarItem(page, '研发交付', '产品管理');
  await page.getByRole('tab', { name: /产品版本/u }).click();
  await page.locator('tr[data-record-id="VER-012"] .object-name').click();
  await page.getByRole('tab', { name: '证据附件' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '上传文件' }).click();
  const picker = await chooser;
  assert.ok((await picker.element().getAttribute('accept')).split(',').includes('.html'));
  await picker.setFiles(fileURLToPath(build));
  const link = page.getByRole('link', { name: '下载 device-booking-0.1.1.html' });
  await link.waitFor();
  await page.reload();
  const url = await link.getAttribute('href');
  const response = await page.request.get(new URL(url + '?inline=1', page.url()).href);
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['content-type'], 'application/octet-stream');
  assert.match(response.headers()['content-disposition'], /^attachment;/);
  assert.deepEqual(await response.body(), await readFile(build));
});
