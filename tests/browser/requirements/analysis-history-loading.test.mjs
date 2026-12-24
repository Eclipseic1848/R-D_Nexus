import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';

const analysisUrl = '**/api/requirement-analysis';
const historyUrl = analysisUrl + '?view=summary';

async function setup(t) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  const previous = { id: randomUUID(), kind: 'requirement-analysis', title: '旧巡检需求',
    updatedAt: new Date().toISOString(), messages: [{ role: 'user', content: '请核对业务内容' }], materials: [] };
  app.store.saveThread('manager', previous);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const release = Promise.withResolvers();
  t.after(async () => { release.resolve(); await browser.close(); await app.close(); });
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(7000);
  const button = name => page.getByRole('button', { name, exact: true });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await button('开始分析新需求').waitFor();
  return { page, origin, previous, button, release, store: app.store, input: page.getByLabel('需求或追问') };
}

test('历史分析追加资料后仍可采用追问建议，草稿和附件随会话保留', { timeout: 35000 }, async t => {
  const { page, input, button, previous, store } = await setup(t);
  const prediction = '请按新版逐条核对验收条件。';
  store.saveThread('manager', { ...previous, messages: [
    { id: randomUUID(), role: 'assistant', content: '已整理第一版。', replyMeta: { id: randomUUID(), prediction } },
  ] });
  const sent = [];
  await page.route(analysisUrl + '/chat', route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ contentType: 'text/event-stream', body: 'event: result\ndata: ' + JSON.stringify({ value: { thread: previous } }) + '\n\n' });
  });
  await button('开始分析新需求').click();
  const entry = page.getByRole('button', { name: /^旧巡检需求/ });
  await entry.click();
  const accept = button('采用追问建议');
  await accept.waitFor();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('上传资料').click()]);
  const file = { name: '巡检手册V2.txt', mimeType: 'text/plain', buffer: Buffer.from('新增复核条件') };
  await chooser.setFiles(file);
  const remove = button('移除 ' + file.name);
  await remove.waitFor();
  assert.equal(await input.getAttribute('placeholder'), prediction);
  assert.equal(await input.inputValue(), '');
  await input.press('Tab');
  assert.equal(await input.inputValue(), prediction);
  assert.equal(await remove.isVisible(), true);
  await input.fill('只核对新增条件');
  assert.equal(await accept.count(), 0);
  await button('新对话').click();
  assert.equal(await remove.count(), 0);
  assert.equal(await accept.count(), 0);
  await entry.click();
  await remove.waitFor();
  assert.equal(await input.inputValue(), '只核对新增条件');
  await input.clear();
  await remove.click();
  assert.equal(await input.getAttribute('placeholder'), prediction);
  await page.locator('.rna-composer input[type=file]').setInputFiles(file);
  await accept.click();
  assert.equal(await input.inputValue(), prediction);
  assert.equal(sent.length, 0);
  await button('发送').click();
  await remove.waitFor({ state: 'detached' });
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].threadId, sent[0].message, sent[0].materials.map(item => item.name)],
    [previous.id, prediction, [file.name]]);
});

test('新分析可在历史返回前上传并发送，迟到的历史不覆盖新答复和待发追问', { timeout: 35000 }, async t => {
  const { page, input, button, release, previous } = await setup(t);
  const received = Promise.withResolvers();
  await page.route(historyUrl, async route => {
    const response = await route.fetch();
    received.resolve();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  let sent;
  await page.route(analysisUrl + '/chat', route => {
    sent = route.request().postDataJSON();
    const thread = { ...previous, id: randomUUID(), title: sent.message,
      messages: [{ id: randomUUID(), role: 'assistant', content: '已整理新工单。' }] };
    return route.fulfill({ contentType: 'text/event-stream', body: 'event: result\ndata: ' + JSON.stringify({ value: { thread } }) + '\n\n' });
  });
  await button('开始分析新需求').click();
  await received.promise;
  assert.equal(await input.isEditable(), true);
  await input.fill('新工单需求');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('上传资料').click()]);
  await chooser.setFiles({ name: '工单.txt', mimeType: 'text/plain', buffer: Buffer.from('核对签收条件') });
  await button('发送').click();
  await page.getByText('已整理新工单。', { exact: true }).waitFor();
  assert.deepEqual([sent.threadId, sent.message, sent.materials[0].name], [undefined, '新工单需求', '工单.txt']);
  await input.fill('还有哪些验收条件？');
  release.resolve();
  await page.getByText(previous.title, { exact: true }).waitFor();
  assert.equal(await page.locator('.rna-history [aria-current=true]').getAttribute('title'), '新工单需求');
  assert.equal(await input.inputValue(), '还有哪些验收条件？');
  assert.equal(await page.getByText('已整理新工单。', { exact: true }).isVisible(), true);
});

test('新分析的历史读取失败可单独重试，指定原会话在完成读取前不能误发', { timeout: 35000 }, async t => {
  const { page, origin, input, button, release, previous } = await setup(t);
  await page.route(historyUrl, route => route.fulfill({ status: 503, json: { error: '历史服务暂时不可用' } }), { times: 1 });
  await button('开始分析新需求').click();
  await page.getByRole('alert').filter({ hasText: '历史服务暂时不可用' }).waitFor();
  assert.equal(await input.isEditable(), true);
  await input.fill('请核对以下工单');
  await page.locator('.rna-composer input[type=file]').setInputFiles({
    name: '签收记录.txt', mimeType: 'text/plain', buffer: Buffer.from('验收签字'),
  });
  await button('重试读取对话').click();
  await page.getByText(previous.title, { exact: true }).waitFor();
  assert.equal(await input.inputValue(), '请核对以下工单');
  await button('移除 签收记录.txt').waitFor();
  assert.equal(await button('发送').isEnabled(), true);

  await page.route(historyUrl, async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await page.goto(origin + '/#analysis/' + previous.id);
  await page.getByText('正在读取对话', { exact: true }).waitFor();
  assert.equal(await input.isEditable(), false);
  assert.equal(await button('上传资料').isDisabled(), true);
  release.resolve();
  await page.locator('.rna-history [aria-current=true]').waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.isEditable(), true);
});

test('历史返回权限错误时不能继续发送或上传', { timeout: 35000 }, async t => {
  const { page, input, button, release, previous } = await setup(t);
  await page.route(historyUrl, route => route.fulfill({ status: 403, json: { error: '当前岗位无权分析需求' } }), { times: 1 });
  await button('开始分析新需求').click();
  await page.getByRole('alert').filter({ hasText: '当前岗位无权分析需求' }).waitFor();
  assert.equal(await input.isEditable(), false);
  assert.equal(await button('上传资料').isDisabled(), true);
  assert.equal(await button('发送').isDisabled(), true);
  await page.route(historyUrl, async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await button('重试读取对话').click();
  await page.getByText('正在读取对话', { exact: true }).waitFor();
  assert.equal(await input.isEditable(), false);
  release.resolve();
  await page.getByText(previous.title, { exact: true }).waitFor();
  assert.equal(await input.isEditable(), true);
});

test('历史仅取摘要，切换时忽略迟到正文，失败后按当前权限重读并保留追问', { timeout: 35000 }, async t => {
  const { page, input, store, button, previous, release } = await setup(t);
  const title = '巡检班组归档工单'.repeat(8);
  const next = { ...previous, id: randomUUID(), title: title.slice(0, 45),
    messages: [{ id: randomUUID(), role: 'user', content: title + '\n客户的详细说明' }] };
  store.saveThread('manager', next);
  const paths = [];
  page.on('request', request => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith('/api/requirement-analysis')) paths.push(pathname + search);
  });
  const response = page.waitForResponse(historyUrl);
  await button('开始分析新需求').click();
  const { threads } = await (await response).json();
  assert.deepEqual(threads.find(row => row.id === next.id), { id: next.id, title, updatedAt: next.updatedAt });
  const choose = name => page.locator('.conversation-history-open[title="' + name + '"]').click();
  const slow = analysisUrl + '/' + previous.id;
  const received = Promise.withResolvers();
  await page.route(slow, async route => {
    const result = await route.fetch();
    received.resolve();
    await release.promise;
    await route.fulfill({ response: result });
  }, { times: 1 });
  assert.deepEqual(paths, ['/api/requirement-analysis?view=summary']);
  await choose(previous.title);
  await received.promise;
  assert.equal(await input.isEditable(), false);
  await choose(previous.title);
  await choose(title);
  const message = page.getByRole('log').getByText('客户的详细说明');
  await message.waitFor();
  assert.equal(paths.filter(path => path.endsWith('/' + previous.id)).length, 1, '读取中重复点同一行不再请求');
  await input.fill('补充归档时间');
  const late = page.waitForResponse(slow);
  release.resolve();
  await (await late).finished();
  await page.waitForFunction(() => document.activeElement?.value === '补充归档时间');
  assert.equal(await message.isVisible(), true);
  await button('新对话').click();
  assert.equal(await input.inputValue(), '');
  const url = analysisUrl + '/' + next.id;
  await page.route(url, route => route.fulfill({ status: 503, json: { error: '正文暂时无法读取' } }), { times: 1 });
  await choose(title);
  await page.getByRole('alert').filter({ hasText: '正文暂时无法读取' }).waitFor();
  assert.equal(await input.isEditable(), false);
  assert.equal(await message.count(), 0);
  store.saveThread('manager', { ...next, messages: [...next.messages, { id: randomUUID(), role: 'assistant', content: '原会话已有新答复' }] });
  await button('重试读取对话').click();
  await page.getByText('原会话已有新答复').waitFor();
  assert.equal(await input.inputValue(), '补充归档时间');
  assert.equal(paths.filter(path => path.includes('?')).length, 1, '切换及重试时无需重取列表');
});
