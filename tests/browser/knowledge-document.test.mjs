import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { closeBrowserApp } from './close-app.mjs';
import { returningUserPage } from './returning-user.mjs';
import { openSidebarItem } from './sidebar.mjs';

test('知识草稿可只填标题，上传原件后查看解析结果并重试', { timeout: 30_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const administrator = { username: 'library.admin', name: '管理员' };
  const upstreamId = 'weknora-pdf-fixture';
  let status = 'processing', retries = 0;
  const document = () => ({ id: upstreamId, status, ...(status === 'failed' && { message: '无法识别文件文字' }) });
  const app = createApp({ filename: ':memory:', initialAdmin: administrator, initialPassword: password,
    weknoraClient: {
      upload: async () => document(),
      document: async id => { assert.equal(id, upstreamId); return document(); },
      reparse: async id => { assert.equal(id, upstreamId); retries++; status = 'processing'; },
      search: async () => [],
      remove: async () => {},
    },
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => closeBrowserApp(app));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { viewport: { width: 390, height: 840 } });
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill(administrator.username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  const navigation = page.getByRole('button', { name: '打开导航', exact: true });
  await navigation.waitFor();
  const center = await page.request.post(origin + '/api/records', { headers: { Origin: origin },
    data: { type: 'OrganizationalUnit', data: { nameZh: '研发中心' } } });
  assert.ok(center.ok(), await center.text());

  await navigation.click();
  await openSidebarItem(page, '平台能力', '知识库');
  await page.getByRole('button', { name: '起草知识' }).click();
  await page.getByLabel('标题', { exact: true }).fill('版本提测材料清单');
  assert.equal(await page.getByLabel('正文', { exact: true }).inputValue(), '');
  await page.getByRole('button', { name: '保存草稿' }).click();
  await page.getByText('草稿已保存', { exact: true }).waitFor();

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '上传文件' }).click();
  await (await chooser).setFiles({ name: '提测材料.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n', 'utf8') });
  const row = page.locator('.file-list > div').filter({ hasText: '提测材料.pdf' });
  await row.getByText('正在解析', { exact: true }).waitFor();
  status = 'failed';
  await row.getByText('解析失败：无法识别文件文字', { exact: true }).waitFor();
  assert.ok(await row.evaluate(element => element.scrollWidth <= element.clientWidth));
  await row.getByRole('button', { name: '重新解析 提测材料.pdf' }).click();
  await row.getByText('正在解析', { exact: true }).waitFor();
  status = 'completed';
  await row.getByText('解析完成', { exact: true }).waitFor();
  assert.equal(retries, 1);
  assert.equal(await row.getByRole('button', { name: '重新解析 提测材料.pdf' }).count(), 0);
  assert.deepEqual(pageErrors, []);
});
