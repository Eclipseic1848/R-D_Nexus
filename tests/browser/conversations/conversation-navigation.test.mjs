import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';

test('问策原会话读取、切页后的答复与两个助手的草稿隔离', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const read = Promise.withResolvers(), finish = Promise.withResolvers();
  const original = '里程碑排期与交付安排', previous = '第二项需要补交联调记录', followUp = '第二项为什么延期？';
  const reply = '因为联调记录尚未补交。';
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' },
    seed: () => seedRecords().map(r => r.id === 'ORG-RD' ? { ...r, data: { ...r.data, nameZh: '研发中心' } } : r),
    wenceRuntimeOptions: { run: async ({ input }) => {
      assert.equal(input.问题, followUp);
      assert.equal(input.对话.at(-1).message, previous);
      currentAssistantStream().delta('正在核对联调排期');
      await finish.promise;
      currentAssistantStream().signal.throwIfAborted();
      return { value: { message: reply, referenceIds: [] } };
    } },
  });
  const blocked = randomUUID();
  app.store.saveThread('admin', { id: blocked, kind: 'wence', title: '已封存的项目', updatedAt: new Date().toISOString(),
    messages: [{ id: randomUUID(), role: 'user', message: '已封存的项目' },
      { id: randomUUID(), role: 'assistant', message: '原项目内容', dependencies: ['missing-project'] }] });
  const id = randomUUID();
  app.store.saveThread('admin', { id, kind: 'wence', title: original, updatedAt: new Date().toISOString(),
    messages: [{ id: randomUUID(), role: 'user', message: original }, { id: randomUUID(), role: 'assistant', message: previous }] });
  app.store.saveThread('admin', { id: randomUUID(), kind: 'workbench', title: '日报历史', updatedAt: new Date().toISOString(),
    messages: [{ role: 'user', message: '日报历史' }] });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { read.resolve(); finish.resolve(); await browser.close(); await app.close(); });
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(5000);
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const nav = page.getByRole('navigation', { name: '主导航' });
  async function login(name) {
    await page.getByLabel('账号', { exact: true }).fill(name);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await nav.waitFor();
  }
  await page.goto(origin);
  await login('admin');
  await openSidebarItem(page, '平台能力', '问策Agent');
  const question = page.getByLabel('向问策Agent 提问', { exact: true });
  await page.goto(origin + '/#' + encodeURIComponent('wence?conversation=' + blocked));
  await page.getByText(/这段对话暂无可查看的内容/u).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /已封存的项目|原项目内容/u);
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await question.fill('问策新对话的草稿');
  const wenceEntry = page.getByRole('button', { name: new RegExp('^' + original) });
  await page.route('**/api/wence?threadId=*', async route => { await read.promise; await route.continue(); });
  await nav.getByRole('button', { name: '我的工作台' }).click();
  await page.goto(origin + '/#' + encodeURIComponent('wence?conversation=' + id));
  await question.fill(followUp);
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
  await question.press('Enter');
  assert.equal(await question.inputValue(), followUp);
  read.resolve();
  await page.getByRole('log').getByText(previous, { exact: true }).waitFor();
  const received = page.waitForResponse(r => r.url().endsWith('/api/wence/chat'));
  await question.press('Enter');
  await page.getByRole('log').getByText('正在核对联调排期', { exact: true }).waitFor();
  const response = await received;
  assert.equal(response.request().postDataJSON().threadId, id);
  await nav.getByRole('button', { name: '我的工作台' }).click();
  const working = page.getByRole('textbox', { name: '向工作助手提问' });
  await working.fill('工作台新对话的草稿');
  finish.resolve();
  await page.waitForFunction(async ({ id, reply }) => {
    const result = await fetch('/api/wence?threadId=' + id).then(r => r.json());
    return result.thread?.messages.at(-1)?.message === reply;
  }, { id, reply }, { polling: 80, timeout: 5000 });
  assert.equal(app.store.thread('admin', id).messages.at(-1).message, reply);
  assert.match(page.url(), /#workbench$/u);
  const deskEntry = page.getByRole('button', { name: /^日报历史\s/u });
  const startNew = page.getByRole('button', { name: '新对话', exact: true });
  await deskEntry.click();
  assert.equal(await working.inputValue(), '');
  await working.fill('工作台历史的草稿');
  await startNew.click();
  assert.equal(await working.inputValue(), '工作台新对话的草稿');
  await deskEntry.click();
  assert.equal(await working.inputValue(), '工作台历史的草稿');
  await openSidebarItem(page, '平台能力', '问策Agent');
  assert.equal(await question.inputValue(), '问策新对话的草稿');
  await wenceEntry.click();
  await page.getByRole('log').getByText(reply, { exact: true }).waitFor();
  assert.equal(await page.getByRole('list', { name: '历史对话' }).getByRole('listitem').count(), 1);
  assert.equal(await question.inputValue(), '');
  await question.fill('问策历史的草稿');
  await startNew.click();
  assert.equal(await question.inputValue(), '问策新对话的草稿');
  await wenceEntry.click();
  assert.equal(await question.inputValue(), '问策历史的草稿');
  await openSidebarItem(page, '我的账户', '退出登录');
  await login('member');
  await nav.getByRole('button', { name: '我的工作台' }).click();
  assert.equal(await working.inputValue(), '');
});
