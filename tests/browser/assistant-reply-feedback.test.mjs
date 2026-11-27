import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { currentAssistantStream } from '../../server/assistant-stream.mjs';
import { seedRecords } from '../../server/seed.mjs';

test('业务成员评价工作助手、重开历史，管理员从反馈列表处理原回复', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const question = '帮我梳理项目进展';
  const answer = '先核对本周接口联调的完成记录。';
  const reason = '还希望看到联调负责人。';
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' }, seed: seedRecords,
    workbenchRuntimeOptions: { run: async () => {
      currentAssistantStream()?.usage?.({ model: '业务测试模型', inputTokens: 40, outputTokens: 12 });
      return { value: { message: answer } };
    } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); app.server.closeAllConnections(); await app.close(); });
  async function login(username) {
    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    await page.goto('http://127.0.0.1:' + app.server.address().port);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    return page;
  }
  const member = await login('member');
  const menu = member.getByRole('navigation', { name: '主导航' });
  assert.equal(await menu.getByRole('button', { name: '反馈管理', exact: true }).count(), 0);
  await menu.getByRole('button', { name: '我的工作台', exact: true }).click();
  const input = member.getByLabel('向工作助手提问');
  await input.fill(question);
  await input.press('Enter');
  const log = member.getByRole('log');
  await log.getByText(answer, { exact: true }).waitFor();
  const actions = log.getByRole('group', { name: '回复操作' });
  const vote = (name, pressed) => actions.getByRole('button', { name, exact: true, pressed });
  const stamp = actions.locator('time');
  assert.ok(await stamp.getAttribute('datetime'));
  await actions.getByRole('button', { name: '本次用量' }).click();
  for (const [label, value] of [['输入 Token', '40'], ['输出 Token', '12'], ['总 Token', '52']]) {
    assert.equal(await actions.locator('dl > div').filter({ hasText: label }).locator('dd').innerText(), value);
  }
  // 走内网 HTTP 的复制入口，并拦截浏览器复制事件，保留本机剪贴板。
  await member.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    }, { once: true });
  });
  await actions.getByRole('button', { name: '复制回复' }).click();
  await actions.getByText('已复制', { exact: true }).waitFor();
  assert.equal(await member.locator('body').getAttribute('data-copied'), answer);
  await vote('点赞', false).click();
  await vote('点赞', true).waitFor();
  await vote('点踩', false).focus();
  await vote('点踩', false).press('Enter');
  await vote('点踩', true).waitFor();
  assert.equal(await vote('点赞', false).count(), 1);
  await actions.getByRole('button', { name: '补充原因' }).click();
  await actions.getByLabel('评价原因（选填）').fill(reason);
  await actions.getByRole('button', { name: '保存原因' }).click();
  await actions.getByRole('button', { name: '评价原因', exact: true }).waitFor();
  const history = member.getByRole('region', { name: '工作助手历史对话' });
  await history.getByRole('button', { name: '新对话', exact: true }).click();
  await history.getByRole('button', { name: new RegExp('^' + question) }).click();
  await vote('点踩', true).waitFor();
  await member.reload();
  await history.getByRole('button', { name: new RegExp('^' + question) }).click();
  await vote('点踩', true).waitFor();

  const admin = await login('admin');
  await admin.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '反馈管理', exact: true }).click();
  const panel = admin.getByRole('region', { name: '助手回复反馈' });
  const ratingFilter = panel.getByRole('combobox', { name: '评价', exact: true });
  const statusFilter = panel.getByRole('combobox', { name: '处理状态', exact: true });
  await ratingFilter.selectOption('up');
  await panel.getByText('没有符合条件的反馈。').waitFor();
  await ratingFilter.selectOption('down');
  await statusFilter.selectOption('pending');
  await panel.getByRole('list', { name: '反馈记录' }).getByRole('button').click();
  for (const text of [question, answer, reason]) await panel.getByText(text, { exact: true }).waitFor();
  await panel.getByRole('button', { name: '标为已处理' }).click();
  await panel.getByText('没有符合条件的反馈。').waitFor();
  await statusFilter.selectOption('resolved');
  await panel.getByRole('list', { name: '反馈记录' }).getByRole('button').waitFor();
  await member.setViewportSize({ width: 390, height: 844 });
  assert.equal(await member.evaluate(() => document.documentElement.scrollWidth), 390);
  await vote('点踩', true).click();
  await vote('点踩', false).waitFor();
});
