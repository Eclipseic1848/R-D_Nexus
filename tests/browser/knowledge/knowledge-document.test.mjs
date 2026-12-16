import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

test('知识原件解析重试后，资料助手和问策保留同页的不同条款', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const administrator = { username: 'library.admin', name: '管理员' };
  const upstreamId = 'weknora-pdf-fixture';
  const provisions = ['提测前提交测试用例清单。', '变更范围较大时须附回归范围说明。'];
  const combined = provisions.join('\n');
  const answer = '提测时需要核对两项要求。';
  let status = 'processing', retries = 0, uploads = 0;
  const document = () => ({ id: upstreamId, status, ...(status === 'failed' && { message: '无法识别文件文字' }) });
  const app = createApp({ filename: ':memory:', initialAdmin: administrator, initialPassword: password,
    knowledgeRuntimeOptions: { run: async ({ tools, input }) => {
      const { passages } = await tools.find(tool => tool.name === 'search_knowledge').execute({ query: input.question });
      assert.deepEqual(passages.map(passage => passage.excerpt), provisions);
      return { value: { status: 'answered', answer, sourceIds: passages.map(passage => passage.id) } };
    } },
    wenceRuntimeOptions: { run: async ({ tools, input }) => {
      const hits = await tools.find(tool => tool.name === 'search_center_knowledge').execute({ query: input.问题 });
      assert.deepEqual(hits.map(hit => hit.excerpt), provisions);
      return { value: { message: answer, referenceIds: [hits[0].id] } };
    } },
    weknoraClient: {
      upload: async () => { uploads++; return document(); },
      document: async id => { assert.equal(id, upstreamId); return document(); },
      reparse: async id => { assert.equal(id, upstreamId); retries++; status = 'processing'; },
      search: async (_, ids) => {
        assert.deepEqual(ids, [upstreamId]);
        const location = { label: '第 2 页', page: 2 };
        return [
          { id: 'page', documentId: upstreamId, content: combined, locations: [location] },
          { id: 'main', documentId: upstreamId, content: combined, locations: provisions.map(quote => ({ ...location, quote })) },
          { id: 'overlap', documentId: upstreamId, content: combined, locations: [{ ...location, quote: provisions[1] }] },
        ];
      },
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

  await page.getByRole('button', { name: '提交发布确认', exact: true }).click();
  await page.getByRole('button', { name: '确认发布', exact: true }).click();
  await page.getByRole('button', { name: '查这份资料', exact: true }).click();
  await page.getByRole('textbox', { name: '检索问题' }).fill('提测要提交什么？');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const sources = page.getByRole('region', { name: '原文出处' });
  await sources.nth(1).waitFor();
  assert.equal(await sources.count(), 2);
  for (const [index, provision] of provisions.entries()) {
    await sources.nth(index).locator('summary').click();
    await sources.nth(index).getByText(provision, { exact: true }).waitFor();
  }
  const pdf = await sources.first().getByRole('link', { name: '打开原文' }).getAttribute('href');
  assert.match(pdf, /\?inline=1#page=2$/u);
  assert.equal(await sources.nth(1).getByRole('link', { name: '打开原文' }).getAttribute('href'), pdf);

  await navigation.click();
  await openSidebarItem(page, '平台能力', '问策Agent');
  const question = page.getByLabel('向问策Agent 提问', { exact: true });
  await question.fill('送测要随附哪些文件？');
  await question.press('Enter');
  const references = page.getByRole('list', { name: '业务依据' });
  await references.waitFor();
  assert.deepEqual(await references.locator('blockquote').allTextContents(), provisions);
  assert.deepEqual(await references.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))), [pdf, pdf]);

  await navigation.click();
  await openSidebarItem(page, '平台能力', '知识库');
  await page.getByRole('button', { name: '版本提测材料清单', exact: true }).click();
  const uploadCount = uploads;
  for (const [action, reason] of [['撤回发布', '撤回原因'], ['归档知识', '归档原因']]) {
    await page.getByRole('button', { name: action, exact: true }).click();
    await page.getByLabel(reason, { exact: true }).fill('已更换手册');
    await page.getByRole('button', { name: '确认' + action, exact: true }).click();
    await page.getByText(reason + ' 已更换手册', { exact: true }).waitFor();
    const href = await row.getByRole('link', { name: '下载 提测材料.pdf' }).getAttribute('href');
    assert.equal((await page.request.get(origin + href)).status(), 200);
    assert.equal(await row.getByRole('status').count(), 0);
    await assert.rejects(page.waitForRequest('**/api/knowledge-library?entry=*', { timeout: 4200 }), { name: 'TimeoutError' });
    assert.equal(uploads, uploadCount);
  }
  assert.deepEqual(pageErrors, []);
});
