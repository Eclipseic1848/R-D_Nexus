import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';

test('需求分析原件在会话内可下载，关闭知识弹窗回到触发键', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const threadId = randomUUID(), fileId = randomUUID(), bytes = Buffer.from('原始需求定稿', 'utf8');
  app.store.saveThread('manager', {
    id: threadId, kind: 'requirement-analysis', title: '巡检设备需求原文', updatedAt: new Date().toISOString(),
    messages: [], materials: [{ id: fileId, name: '客户需求原件.txt', excerpts: [] }],
    analysis: { requirements: [{ id: 'inspection-requirement', title: '巡检设备需求' }] },
    savedItems: { 'inspection-requirement': { recordId: 'REQ-017' } },
  });
  app.store.saveAnalysisMaterial(threadId, fileId, bytes);
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '开始分析新需求' }).click();
  await page.getByRole('combobox', { name: '继续历史对话' }).selectOption(threadId);
  await page.getByText('本次资料', { exact: false }).click();
  const original = page.getByRole('link', { name: '客户需求原件.txt' });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), original.click()]);
  assert.equal(download.suggestedFilename(), '客户需求原件.txt');
  assert.deepEqual(await readFile(await download.path()), bytes);

  const trigger = page.getByRole('button', { name: '整理知识与办理方法' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '整理知识与办理方法' });
  await dialog.getByRole('button', { name: '关闭', exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.aln-dialog header button').disabled);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
});
