import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

async function workspace(t, run) {
  const password = randomBytes(18).toString('hex');
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'admin' }, initialPassword: password,
    seed: () => seedRecords().map(item => item.id === 'ORG-RD' ? { ...item, data: { ...item.data, nameZh: '研发中心' } } : item),
    wenceRuntimeOptions: { run } });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('navigation', { name: '主导航' }).waitFor();
  return { page, password, server: app.server };
}

test('问策在当前轮引导、排队追问，旧结果不写入，下一份草稿和处理记录都保留', { timeout: 45000 }, async t => {
  const calls = [];
  const { page, password } = await workspace(t, async ({ input }) => {
    const stream = currentAssistantStream();
    calls.push(input);
    if (calls.length === 1) {
      stream.delta('原始范围');
      await new Promise(resolve => stream.signal.addEventListener('abort', resolve, { once: true }));
      // 模拟服务商在收到取消后仍返回原文。
      return { value: { message: '这段旧结果不应保存', referenceIds: [] } };
    }
    return { value: { message: calls.length === 2 ? '已按一部汇总。' : '已补充下月安排。', referenceIds: [] } };
  });
  await openSidebarItem(page, '平台能力', '问策Agent');
  const input = page.getByLabel('向问策Agent 提问', { exact: true });
  const log = page.getByRole('log', { name: '对话消息' });
  const ask = '请按部门汇总排期';
  const guide = '只看研发一部';
  const follow = '再看下月安排';
  const draft = '请保留这行尚未发出的草稿';
  await input.fill(ask);
  const first = page.waitForResponse(response => response.url().endsWith('/api/wence/chat'));
  await input.press('Enter');
  await log.getByText('原始范围').waitFor();
  assert.equal(await input.inputValue(), '');
  assert.ok(await input.isEditable());
  const runId = (await first).headers()['x-request-id'];
  const other = await page.context().browser().newContext();
  assert.ok((await other.request.post(new URL('/api/login', page.url()).href, { data: { username: 'member', password } })).ok());
  assert.equal((await other.request.post(new URL('/api/assistant/guide', page.url()).href, { data: { runId } })).status(), 404);
  await other.close();
  await input.fill('待撤回的追问');
  await input.press('Control+Enter');
  await page.getByRole('button', { name: '撤回第 1 条排队消息' }).click();
  assert.equal(await input.inputValue(), '待撤回的追问');
  await input.fill(follow);
  await input.press('Control+Enter');
  await input.fill(guide);
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(), guide + '\n');
  assert.equal(calls.length, 1);
  await page.route('**/api/assistant/guide', async route => {
    assert.equal(route.request().postDataJSON().runId, runId);
    await route.continue();
  });
  await input.press('Enter');
  await input.fill(draft);
  await log.getByText('已补充下月安排。', { exact: true }).waitFor();
  await page.locator('.wence-form button[aria-label="发送"]').waitFor();
  assert.equal(calls.length, 3);
  assert.equal(calls[1].问题, ask + '\n\n补充要求：' + guide);
  assert.equal(calls[2].问题, follow);
  assert.ok(calls[2].对话.some(item => item.message === '已按一部汇总。'));
  assert.equal(await input.inputValue(), draft);
  await page.reload();
  await log.getByText('已按一部汇总。', { exact: true }).waitFor();
  assert.equal(await log.locator('article.user').count(), 2);
  assert.equal(await log.getByText('这段旧结果不应保存').count(), 0);
  assert.ok(await log.getByText(/处理记录/u).count() >= 1);
});

test('问策收到终稿后绘制帧暂停，仍显示完整答复并恢复输入操作', { timeout: 30000 }, async t => {
  const answer = '本轮已核对研发计划。'.repeat(50);
  const { page } = await workspace(t, async () => ({ value: { message: answer, referenceIds: [] } }));
  await openSidebarItem(page, '平台能力', '问策Agent');
  const input = page.getByLabel('向问策Agent 提问', { exact: true });
  await input.fill('核对研发计划');
  // 保持文档可见，仅让页面的绘制回调停下来。定时核对 DOM，避免检查本身依赖下一帧。
  await page.evaluate(() => { window.requestAnimationFrame = () => 1; });
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelector('.wence-turn.assistant')
    && document.querySelector('.wence-form button[aria-label="发送"]'), null, { polling: 50, timeout: 5000 });
  assert.ok((await page.getByRole('log', { name: '对话消息' }).textContent()).includes(answer));
});

test('需求分析带附件引导保留材料与办理方法，终稿收尾可立即追问，不重传附件', { timeout: 45000 }, async t => {
  const { page } = await workspace(t);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('开始分析新需求').click();
  const input = page.getByRole('textbox', { name: '需求或追问' });
  const submitted = [];
  const first = Promise.withResolvers();
  const ready = Promise.withResolvers();
  t.after(() => ready.resolve());
  t.after(() => first.resolve());
  const answer = '本轮核对交付频率和验收口径。'.repeat(38);
  const event = (name, data) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
  const thread = { id: '4395f981-4804-47a9-bdad-72631a1d5548', title: '会议材料需求', kind: 'requirement-analysis',
    updatedAt: new Date().toISOString(), messages: [], materials: [] };
  await page.route('**/api/assistant/guide', async route => {
    await route.fulfill({ json: { received: true } });
    first.resolve();
  });
  await page.route('**/api/requirement-analysis/chat', async route => {
    const body = route.request().postDataJSON();
    submitted.push(body);
    const headers = { 'content-type': 'text/event-stream', 'x-request-id': 'original' };
    if (submitted.length === 1) {
      await ready.promise;
      await route.fulfill({ headers, body: event('error', { status: 409, details: { assistantGuide: 'original' } }) });
      return;
    }
    const content = submitted.length === 2 ? answer : '已按季度列出交付日期。';
    thread.messages.push({ id: 'u' + submitted.length, role: 'user', content: body.message },
      { id: 'a' + submitted.length, role: 'assistant', content });
    await route.fulfill({ headers, body: event('delta', { text: content }) + event('result', { value: { thread } }) });
  });
  await input.fill('根据会议纪要列出需求。');
  await page.locator('.rna-composer input[type=file]').setInputFiles({
    name: '会议纪要.txt', mimeType: 'text/plain', buffer: Buffer.from('按季度交付，复核后签字。'),
  });
  for (const key of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    await input.dispatchEvent('keydown', { key: 'Enter', ...key });
  }
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(), '根据会议纪要列出需求。\n');
  assert.equal(submitted.length, 0);
  await input.press('Backspace');
  await input.press('Enter');
  await input.fill('重点核对验收口径');
  await button('引导').click();
  ready.resolve();
  await first.promise;
  await button('立即显示全文').waitFor();
  assert.equal(await page.locator('.assistant-process-status').textContent(), '答复已生成');
  await page.locator('.assistant-stream-text').waitFor();
  const visible = await page.locator('.assistant-stream-text').innerText();
  assert.ok(visible.length > 0 && visible.length < answer.length);
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[1], { ...submitted[0], message: '根据会议纪要列出需求。\n\n补充要求：重点核对验收口径' });
  assert.equal(submitted[1].materials[0].name, '会议纪要.txt');
  await input.fill('按季度列出交付日期');
  await input.press('Enter');
  await page.locator('.rna-message-assistant').getByText('已按季度列出交付日期。').waitFor();
  assert.equal(submitted.length, 3);
  assert.equal(submitted[2].threadId, thread.id);
  assert.equal(submitted[2].message, '按季度列出交付日期');
  assert.deepEqual(submitted[2].materials, []);
});

test('停止和失败均保留当前问题、队列与输入中的补充，离开页面不自动发送', { timeout: 45000 }, async t => {
  let calls = 0;
  const left = Promise.withResolvers();
  const { page, server } = await workspace(t, async () => {
    const stream = currentAssistantStream();
    calls++;
    stream.delta('核对中');
    if (calls === 2) {
      await left.promise;
      return { value: { message: '已完成核对。', referenceIds: [] } };
    }
    await new Promise(resolve => stream.signal.addEventListener('abort', resolve, { once: true }));
    throw Object.assign(new Error('停止接收'), { status: 409 });
  });
  const input = page.getByLabel('向问策Agent 提问', { exact: true });
  await openSidebarItem(page, '平台能力', '问策Agent');
  await input.fill('核对本月的任务');
  await input.press('Enter');
  await page.getByText('核对中', { exact: true }).waitFor();
  await input.fill('再汇总待办');
  await input.press('Control+Enter');
  await input.fill('只看今天');
  await page.getByRole('button', { name: '停止接收' }).click();
  await page.getByText('已停止接收', { exact: true }).waitFor();
  assert.equal(await input.inputValue(), '核对本月的任务\n\n再汇总待办\n\n只看今天');
  assert.equal(calls, 1);
  const failed = Promise.withResolvers();
  t.after(() => failed.resolve());
  await page.route('**/api/wence/chat', async route => {
    await failed.promise;
    await route.fulfill({ status: 409, json: { error: '核对未完成' } });
  });
  await input.fill('核对本周');
  await input.press('Enter');
  await input.fill('还有下周');
  failed.resolve();
  await page.getByText('核对未完成', { exact: true }).waitFor();
  assert.equal(await input.inputValue(), '核对本周\n\n还有下周');

  await page.unroute('**/api/wence/chat');
  const settled = Promise.withResolvers();
  server.on('request', (request, response) => {
    if (request.url === '/api/wence/chat') response.once('finish', settled.resolve);
  });
  await input.fill('正在办理的任务');
  await input.press('Enter');
  await page.getByText('核对中', { exact: true }).waitFor();
  await input.fill('待发消息');
  await page.getByRole('button', { name: '排队', exact: true }).click();
  await input.fill('继续编辑的草稿');
  await page.getByRole('button', { name: '我的工作台', exact: true }).click();
  const desk = page.getByLabel('向工作助手提问', { exact: true });
  await desk.waitFor();
  assert.equal(await desk.inputValue(), '');
  await openSidebarItem(page, '平台能力', '问策Agent');
  await input.waitFor();
  assert.equal(await input.inputValue(), '正在办理的任务\n\n待发消息\n\n继续编辑的草稿');
  assert.equal(calls, 2);
  left.resolve();
  await settled.promise;
});
