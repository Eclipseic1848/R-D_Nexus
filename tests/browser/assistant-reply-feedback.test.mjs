import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from './returning-user.mjs';
import { createApp } from '../../server/index.mjs';
import { currentAssistantStream } from '../../server/assistant-stream.mjs';
import { seedRecords } from '../../server/seed.mjs';

test('工作助手生成中及历史均保留答复层级，评价仍可回查原回复', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const question = '帮我梳理项目进展';
  const opening = '先核对本周接口联调的完成记录。';
  const firstPart = `### 联调进展\n${opening}\n\n- 核对回执\n- 打开原记录\n`;
  const dense = '现有记录涵盖接口联调和本周提交的验收资料，可用回执确认已完成的范围。经办人已经补录日期，剩下的附件需要按同一张验收清单核对。核对过程中请保留原始记录，避免把计划日期写成实际交付日期。涉及客户确认的部分，要逐条查看相应签收单的正文和当时填写的时间。交付负责人随后把确认结果登记到本周跟进事项，并安排下一个工作日检查缺件。';
  const answer = firstPart + `\n${dense}\n\n今天还有 3 条：1. 上传回执。 2. 核对版本 1.5。 3. 确认负责人。\n\n另外核对编号 1、2、3 的记录。\n\n1）标记 **待确认** 项。\n（2）查看字面文字 <b>原文</b>。`;
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const reason = '还希望看到联调负责人。';
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' }, seed: seedRecords,
    workbenchRuntimeOptions: { run: async () => {
      const stream = currentAssistantStream();
      stream?.delta(firstPart);
      await release.promise;
      stream?.usage({ model: '业务测试模型', inputTokens: 40, outputTokens: 12 });
      return { value: { message: answer } };
    } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); app.server.closeAllConnections(); await app.close(); });
  async function login(username) {
    const page = await returningUserPage(browser, app);
    page.setDefaultTimeout(8_000);
    await page.goto('http://127.0.0.1:' + app.server.address().port);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    return page;
  }
  const member = await login('member');
  await member.setViewportSize({ width: 1920, height: 900 });
  const menu = member.getByRole('navigation', { name: '主导航' });
  assert.equal(await menu.getByRole('button', { name: '反馈管理', exact: true }).count(), 0);
  await menu.getByRole('button', { name: '我的工作台', exact: true }).click();
  const input = member.getByLabel('向工作助手提问');
  await input.fill(question);
  await input.press('Enter');
  const log = member.getByRole('log');
  const live = log.locator('.assistant-stream-text .assistant-reply-body');
  const unusedWidth = body => body.evaluate(element => element.parentElement.clientWidth - element.clientWidth);
  await live.getByRole('heading', { name: '联调进展' }).waitFor();
  assert.equal(await live.getByRole('listitem').count(), 2);
  assert.ok(await unusedWidth(live) <= 2, '生成正文应铺满消息内栏');
  release.resolve();
  const reply = log.locator('.assistant-reply-body');
  await reply.getByText('查看字面文字 <b>原文</b>。', { exact: true }).waitFor();
  assert.ok(await unusedWidth(reply) <= 22, '历史正文应铺满消息内栏，保留消息自身内边距');
  assert.equal(await reply.getByRole('listitem').count(), 7);
  assert.equal(await reply.locator('ol').first().getByRole('listitem').nth(1).innerText(), '核对版本 1.5。');
  await reply.getByText('另外核对编号 1、2、3 的记录。', { exact: true }).waitFor();
  assert.ok(await reply.locator('p').count() >= 3);
  assert.equal(await reply.locator('strong').innerText(), '待确认');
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
  await reply.getByRole('heading', { name: '联调进展' }).waitFor();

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
  for (const text of [question, opening, reason]) await panel.getByText(text, { exact: true }).waitFor();
  const replay = admin.getByRole('button', { name: '新手教程', exact: true });
  const guide = admin.locator('[data-onboarding-overlay]:modal');
  await replay.click();
  await guide.getByRole('heading', { name: '对照原问和原答' }).waitFor();
  await guide.getByRole('button', { name: '下一步' }).click();
  await guide.getByRole('heading', { name: '标为已处理' }).waitFor();
  await guide.getByRole('button', { name: '完成' }).click();
  await panel.getByRole('button', { name: '标为已处理' }).click();
  await panel.getByText('没有符合条件的反馈。').waitFor();
  await replay.click();
  await guide.getByRole('heading', { name: '筛选回复评价' }).waitFor();
  await guide.getByRole('button', { name: '跳过', exact: true }).click();
  await statusFilter.selectOption('resolved');
  await panel.getByRole('list', { name: '反馈记录' }).getByRole('button').waitFor();
  await admin.reload();
  await panel.getByRole('list', { name: '反馈记录' }).getByRole('button').click();
  await panel.getByText(question, { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: '标为已处理' }).count(), 0);
  await replay.click();
  await guide.getByRole('heading', { name: '对照原问和原答' }).waitFor();
  await guide.getByRole('button', { name: '完成' }).click();
  await member.setViewportSize({ width: 390, height: 844 });
  assert.equal(await member.evaluate(() => document.documentElement.scrollWidth), 390);
  await vote('点踩', true).click();
  await vote('点踩', false).waitFor();
});
