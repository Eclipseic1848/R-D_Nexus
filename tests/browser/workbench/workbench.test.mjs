import { memoryIntentFixture } from '../../fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('成员从工作台咨询日报、追问自己的任务并打开办理入口', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const futureTask = '核对后续接口文档';
  const seed = () => {
    const records = seedRecords();
    const task = records.find(record => record.id === 'TASK-032');
    task.data.plannedStart = '2000-01-01';
    task.data.plannedEnd = '2000-01-02';
    const upcoming = records.find(record => record.id === 'TASK-034');
    Object.assign(upcoming.data, { nameZh: futureTask, ownedBy: 'PERSON-CHEN', plannedEnd: '2099-01-01' });
    return records;
  };
  const reportQuestion = '我怎么写工作日报？';
  const pastDate = '2026-07-01';
  const pastQuestion = '补写 ' + pastDate + ' 的日报：复核三条接口验收记录用了一小时。怎样带入？平均每条多少分钟？';
  const reportText = '复核了三条接口验收记录，耗时一小时。';
  const supplement = '平均每条用时20分钟。';
  const wrongDirections = '请打开 work-report/workbench?date=' + pastDate + '，进入日报页后点击「带入」。';
  const reviseQuestion = '保留一小时和三条记录，把结果写成完成复核，再告诉我有哪些逾期任务待核对。';
  const revisedText = '完成三条接口验收记录复核，耗时一小时。';
  const followUp = '那我有哪些逾期任务可以写进日报？';
  const reportAnswer = '打开当天的填报页，把实际完成的工作写入工作原文，再核对工时。';
  const firstPart = '打开当天的填报页，';
  const finishAnswer = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const run = async ({ input, tools }) => {
    if (input.问题 === reportQuestion) {
      const report = await tools.find(tool => tool.name === 'read_my_work_report').execute({});
      const stream = currentAssistantStream();
      stream.delta(firstPart);
      await Promise.race([finishAnswer.promise, new Promise(resolve => stream.signal.addEventListener('abort', resolve, { once: true }))]);
      if (stream.signal.aborted) { stopped.resolve(); stream.signal.throwIfAborted(); }
      return { value: { message: reportAnswer, itemIds: [], linkIds: report.linkIds, reportIntent: 'consult' } };
    }
    if (input.问题 === pastQuestion) {
      const report = await tools.find(tool => tool.name === 'read_my_work_report').execute({ date: pastDate });
      return { value: { message: '成稿（30字）：' + reportText + wrongDirections, reportIntent: 'draft', reportDate: report.date,
        reportDraft: reportText, reportSupplement: supplement, linkIds: report.linkIds } };
    }
    if (input.问题 === reviseQuestion) {
      assert.equal(input.上轮日报日期, pastDate);
      assert.equal(input.对话.at(-1).message, reportText);
      assert.equal(input.对话.at(-1).reportSupplement, supplement);
      const inbox = await tools.find(tool => tool.name === 'read_my_inbox').execute({ scope: 'overdue' });
      return { value: { reportIntent: 'draft', reportDraft: revisedText, reportSupplement: '请核对逾期任务「' + inbox.items[0].title + '」。',
        itemIds: [inbox.items[0].id] } };
    }
    assert.equal(input.问题, followUp);
    assert.ok(JSON.stringify(input.对话).includes(reportAnswer));
    assert.equal(input.对话.at(-1).message, revisedText);
    assert.match(input.对话.at(-1).reportSupplement, /修复跨版本证据筛选/u);
    assert.deepEqual(input.对话.at(-1).itemIds, ['TASK-032']);
    const inbox = await tools.find(tool => tool.name === 'read_my_inbox').execute({ scope: 'overdue' });
    return { value: { message: `先核对「${inbox.items[0].title}」实际完成的部分，再填写今天的投入。`, itemIds: [inbox.items[0].id], linkIds: [] } };
  };
  const app = createApp({ filename: ':memory:', initialPassword: password, seed, workbenchRuntimeOptions: { intentRun: memoryIntentFixture, run } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 840 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const historyWaiting = Promise.withResolvers(), finishHistory = Promise.withResolvers();
  t.after(() => { finishHistory.resolve(); });
  await page.route('**/api/workbench/history', async route => {
    const response = await route.fetch();
    historyWaiting.resolve();
    await finishHistory.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.route('**/api/workbench/history', route => route.abort(), { times: 1 });

  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('member');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  await page.getByRole('link', { name: /^研发管理/u }).waitFor();
  assert.equal(await page.getByText('统一业务工作空间', { exact: true }).count(), 0);

  const nav = page.getByRole('navigation', { name: '主导航' });
  const workbench = nav.getByRole('button', { name: '我的工作台', exact: true });
  const inbox = nav.getByRole('button', { name: /^我的待办/u });
  await inbox.waitFor();
  await workbench.click();
  await page.getByRole('heading', { name: '我的工作台', exact: true }).waitFor();
  assert.equal(await workbench.getAttribute('aria-current'), 'page');

  const ownTask = '修复跨版本证据筛选';
  const otherTask = '完成历史修订回归验证';
  const taskButton = scope => scope.getByRole('button', { name: /^修复跨版本证据筛选/u });
  await taskButton(page.getByRole('region', { name: '近期提醒' })).waitFor();
  await page.getByRole('region', { name: '待办事项' }).getByText(futureTask, { exact: true }).waitFor();
  assert.equal(await page.locator('main').getByText(otherTask, { exact: true }).count(), 0);

  const conversation = page.getByRole('log');
  const history = page.getByRole('region', { name: '工作助手历史对话' }).locator('details[open]');
  const historyRow = history.locator('.conversation-history-open').filter({ hasText: reportQuestion });
  const resumeReport = () => history.getByText(reportQuestion, { exact: true }).click();
  const question = page.getByRole('textbox', { name: '向工作助手提问' });
  const retryHistory = page.getByRole('button', { name: '重新读取历史', exact: true });
  await retryHistory.waitFor();
  assert.equal(await history.getByText('暂无历史对话', { exact: true }).count(), 0);
  assert.ok((await history.boundingBox()).x < (await conversation.boundingBox()).x);
  await page.getByRole('button', { name: reportQuestion, exact: true }).click();
  await conversation.getByText(firstPart, { exact: true }).waitFor();
  assert.equal(await conversation.getByRole('button', { name: /日报/u }).count(), 0);
  await page.locator('.workbench-composer form').getByRole('button', { name: '停止接收' }).click();
  await stopped.promise;
  await conversation.getByText('已停止接收', { exact: true }).waitFor();
  assert.equal(await question.inputValue(), reportQuestion);
  assert.equal(await historyRow.count(), 0);
  await retryHistory.click();
  await historyWaiting.promise;
  await history.getByText('正在读取历史对话…', { exact: true }).waitFor();
  assert.equal(await question.inputValue(), reportQuestion);
  await question.press('Enter');
  await page.locator('.workbench-composer form').getByRole('button', { name: '停止接收' }).waitFor();
  await conversation.getByText(firstPart, { exact: true }).waitFor();
  finishAnswer.resolve();
  await conversation.getByText(reportAnswer, { exact: true }).waitFor();
  finishHistory.resolve();
  await history.getByText('正在读取历史对话…', { exact: true }).waitFor({ state: 'detached' });
  assert.equal(await historyRow.getAttribute('aria-current'), 'true');
  assert.equal(await conversation.getByText(reportAnswer, { exact: true }).count(), 1);
  await question.fill('回到工作台后继续这条草稿');
  await conversation.getByRole('button', { name: /日报/u }).click();
  await page.getByRole('heading', { name: '帮我填日报', exact: true }).waitFor();
  await page.getByLabel('工作原文', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回我的工作台', exact: true }).click();
  await conversation.getByText(reportAnswer, { exact: true }).waitFor();
  assert.equal(await historyRow.getAttribute('aria-current'), 'true');
  assert.equal(await question.inputValue(), '回到工作台后继续这条草稿');
  await question.fill(pastQuestion);
  await question.press('Enter');
  const transfer = conversation.getByRole('button', { name: '带入 ' + pastDate + ' 日报草稿', exact: true }).last();
  await transfer.waitFor();
  await conversation.getByText(reportText, { exact: true }).waitFor();
  await conversation.getByText(supplement, { exact: true }).waitFor();
  assert.doesNotMatch(await conversation.innerText(), /work-report\/workbench|进入日报页后|成稿（30字）/u);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    }, { once: true });
  });
  await conversation.getByRole('button', { name: '复制回复', exact: true }).last().click();
  const copied = await page.locator('body').getAttribute('data-copied');
  assert.ok(copied.includes('带入 ' + pastDate + ' 日报草稿'));
  assert.ok(copied.includes(supplement));
  await question.fill(reviseQuestion);
  await question.press('Enter');
  await conversation.getByText(revisedText, { exact: true }).waitFor();
  await transfer.click();
  assert.equal(await page.getByLabel('工作日期', { exact: true }).inputValue(), pastDate);
  const original = page.getByLabel('工作原文', { exact: true });
  await original.waitFor();
  assert.equal(await original.inputValue(), revisedText);
  await original.fill('已核对计划。\n' + revisedText);
  await page.getByRole('button', { name: '返回我的工作台', exact: true }).click();
  await resumeReport();
  await transfer.click();
  await original.waitFor();
  assert.equal(await original.inputValue(), '已核对计划。\n' + revisedText);
  await page.getByRole('button', { name: '返回我的工作台', exact: true }).click();
  await resumeReport();
  await question.fill(followUp);
  await question.press('Enter');
  const followUpAnswer = conversation.getByRole('article').filter({ hasText: '先核对「' });
  await taskButton(followUpAnswer).waitFor();
  assert.equal(await conversation.getByText(futureTask, { exact: true }).count(), 0);
  await taskButton(followUpAnswer).click();
  await page.getByRole('heading', { name: ownTask, exact: true }).waitFor();
  assert.match(decodeURIComponent(new URL(page.url()).hash), /^#record\/TASK-032\?/u);
  const action = page.getByRole('dialog', { name: '提交任务成果验收' });
  await action.waitFor();
  await page.keyboard.press('Escape');
  await action.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '返回我的工作台', exact: true }).click();
  await taskButton(followUpAnswer).waitFor();

  await workbench.click();
  await page.reload();
  await page.getByRole('heading', { name: '我的工作台', exact: true }).waitFor();
  assert.equal(await taskButton(followUpAnswer).count(), 0);
  await history.getByText(reportQuestion, { exact: true }).waitFor();
  assert.equal(await history.locator('[aria-current="true"]').count(), 0);
  assert.equal(await historyRow.evaluate(button => getComputedStyle(button).textAlign), 'start');
  page.once('dialog', dialog => dialog.accept());
  await history.getByRole('button', { name: '删除对话 · ' + reportQuestion, exact: true }).click();
  await history.getByText(reportQuestion, { exact: true }).waitFor({ state: 'hidden' });
  await page.reload();
  await history.waitFor();
  await history.getByText('暂无历史对话', { exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.getByRole('button', { name: '打开导航' }).click();
  await inbox.click();
  await page.getByRole('heading', { name: '我的待办', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('工作台历史在左，待办在右，长列表收放时输入框仍在首屏', { timeout: 30_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 768 } });
  const updatedAt = '2026-11-26T09:00:00.000Z';
  const rows = (kind, count) => Array.from({ length: count }, (_, index) => ({
    id: kind + index, title: kind + ' · 核对交付进度、设备编号、验收材料与办理记录 ' + (index + 1),
    type: 'Task', typeLabel: '任务', status: '进行中', actionEnabled: true, actionLabel: '提交成果', updatedAt,
  }));
  await page.route('**/api/workbench', route => route.fulfill({
    json: { today: '2026-11-26', items: rows('待办', 26), reminders: rows('提醒', 4) },
  }));
  const answer = '核对交付进度，补充验收材料并确认下一个里程碑。';
  const threads = Array.from({ length: 8 }, (_, index) => ({
    id: 'thread-' + index, title: '交付进度核对 ' + (index + 1), updatedAt,
    messages: [{ role: 'user', message: '有哪些待确认的事项？' }, { role: 'assistant', message: (answer + '\n').repeat(60) }],
  }));
  await page.route('**/api/workbench/history', route => route.fulfill({ json: { threads, nextCursor: null } }));

  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('member');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '我的工作台', exact: true }).click();

  const history = page.getByRole('region', { name: '工作助手历史对话' }).locator('details');
  const firstThread = history.getByText(threads[0].title, { exact: true });
  const editor = page.getByRole('textbox', { name: '向工作助手提问' });
  const send = page.getByRole('button', { name: '发送', exact: true });
  const agenda = page.getByRole('complementary', { name: '待办与提醒' });
  const assertComposerInViewport = async () => {
    for (const control of [editor, send]) {
      const { y, height } = await control.boundingBox();
      assert.ok(y >= 0 && y + height <= page.viewportSize().height, '输入框和发送按钮应完整显示在首屏');
    }
  };
  await firstThread.waitFor();
  await agenda.getByText('近期提醒', { exact: true }).waitFor();
  assert.ok((await history.boundingBox()).x < (await editor.boundingBox()).x);
  assert.ok((await editor.boundingBox()).x < (await agenda.boundingBox()).x);
  assert.equal(await history.evaluate(element => element.open), true);
  await assertComposerInViewport();
  assert.equal(await agenda.evaluate(element => element.scrollHeight > element.clientHeight), true);
  await history.locator('summary').click();
  assert.equal(await history.evaluate(element => element.open), false);
  await assertComposerInViewport();
  await history.locator('summary').click();
  await firstThread.click();
  const log = page.getByRole('log', { name: '工作助手对话' });
  await log.getByText(answer, { exact: false }).waitFor();
  assert.equal(await log.evaluate(element => element.scrollHeight > element.clientHeight), true);
  await assertComposerInViewport();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await firstThread.waitFor();
  await assertComposerInViewport();
  const sendBox = await send.boundingBox();
  assert.ok(sendBox.y + sendBox.height < (await agenda.boundingBox()).y);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});
