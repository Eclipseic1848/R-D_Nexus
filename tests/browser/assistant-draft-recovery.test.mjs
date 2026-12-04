import { memoryIntentFixture, memoryTestBackend } from '../fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from './sidebar.mjs';
import { returningUserPage } from './returning-user.mjs';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';
import { nextCalendarDate } from '../../server/time.mjs';
import { currentAssistantStream } from '../../server/assistant-stream.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });

async function start(t, options = {}) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords, ...options });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function login(username) {
    const context = await browser.newContext();
    const page = await returningUserPage(context, app);
    page.setDefaultTimeout(9_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname); });
    const entry = await page.goto(origin);
    assert.equal(entry.status(), 200);
    try {
      await page.getByLabel('账号', { exact: true }).fill(username);
    } catch (error) {
      error.message += '\n首页内容 ' + await page.locator('body').innerText() + '\n浏览器错误 ' + errors.join('，');
      throw error;
    }
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button(page, '登录').click();
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    return page;
  }
  return { app, login };
}

async function failFirstRead(page, url) {
  await page.route(url, route => route.fulfill({
    status: 503, json: { error: '业务数据暂时无法读取' },
  }), { times: 1 });
}

test('需求草稿改稿可以放弃或接续，重试成功才替换原稿', { timeout: 45_000 }, async t => {
  const { login } = await start(t);
  const page = await login('manager');
  await button(page, '整理需求草稿').click();
  const text = page.getByLabel('需求描述');
  await text.fill('设备报修回执要求');
  await page.getByLabel('验收条件').fill('记录提交时间及回复');
  const submit = button(page, '整理草稿');
  await submit.press('Enter');
  const adjust = button(page, '调整内容');
  const reply = page.getByRole('article', { name: '助手回复', exact: true });
  await reply.and(page.locator(':focus')).waitFor();
  assert.equal(await page.locator('.aw-completion-status').innerText(), '需求草稿已生成');
  await page.keyboard.press('Tab');
  assert.equal(await reply.locator(':focus').count(), 1);
  await adjust.click();
  const save = button(page, '保存草稿');
  await save.waitFor();
  await text.fill('暂时不采用这版');
  await button(page, '放弃本次修改').click();
  await save.waitFor();
  assert.equal(await text.inputValue(), '');
  await adjust.click();
  await text.fill('设备报修回执须可追溯');
  await page.reload();
  await page.locator('.aw-thread-open').filter({ hasText: '设备报修回执要求' }).click();
  assert.equal(await text.inputValue(), '设备报修回执须可追溯');
  await failFirstRead(page, '**/api/assistant/chat');
  await submit.press('Enter');
  await page.getByRole('alert').filter({ hasText: '业务数据暂时无法读取' }).waitFor();
  await save.waitFor();
  assert.equal(await submit.and(page.locator(':focus')).count(), 1);
  assert.equal(await text.inputValue(), '设备报修回执须可追溯');
  const requestHeld = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/api/assistant/chat', async route => {
    requestHeld.resolve();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await submit.press('Enter');
  await requestHeld.promise;
  try { await page.locator('main').focus(); }
  finally { release.resolve(); }
  await page.getByText('已替换', { exact: true }).waitFor();
  assert.equal(await page.locator('main:focus').count(), 1);
  assert.equal(await save.count(), 1);
  await page.getByText('已整理「设备报修回执要求」的需求内容和验收条件。', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('设备报修回执须可追溯', { exact: true }).count(), 2);
});

test('从快速草稿把客户原话和验收要求带入分析对话', { timeout: 45_000 }, async t => {
  const { login } = await start(t);
  const page = await login('manager');
  await button(page, '整理需求草稿').click();
  await page.getByLabel('需求描述').fill('门店提交后找不到回执');
  await page.getByLabel('验收条件').fill('已提交凭证可查看回执编号');
  await button(page, '用对话分析需求').click();
  const composer = page.getByRole('textbox', { name: '需求或追问' });
  await composer.and(page.locator(':enabled')).waitFor();
  assert.match(await composer.inputValue(), /门店提交后找不到回执[\s\S]+已提交凭证可查看回执编号/u);
  assert.ok(await button(page, '上传资料').isVisible());
});

test('从产品版本查回较早的发布检查，并继续查看同版本的下一页历史', { timeout: 45_000 }, async t => {
  const { app, login } = await start(t);
  const writeThread = (title, contextId, updatedAt, message) => {
    const id = randomUUID();
    app.store.saveThread('manager', {
      id, title, capabilityId: 'version.check', contextId, updatedAt,
      messages: message ? [{ id: randomUUID(), role: 'assistant', content: message, references: [], steps: [] }] : [],
    });
    return id;
  };
  for (let i = 1; i <= 30; i++) writeThread('另一个版本检查 ' + i, 'VER-OTHER', '2026-11-24T00:00:00Z');
  const oldTitle = '原版本初次核对：发布准备已有测试证据，审批和交付材料仍须逐项复核与确认';
  const oldResult = '首次核对确认了版本原始检查记录。';
  writeThread(oldTitle, 'VER-012', '2026-11-20T00:00:00Z', oldResult);
  const page = await login('manager');
  await button(page, '产品管理').click();
  await page.getByRole('tab', { name: /产品版本/u }).click();
  await page.locator('tr[data-record-id="VER-012"]').getByRole('button', { name: '检查发布准备' }).click();
  const old = page.locator('.aw-thread-open').filter({ hasText: oldTitle });
  await old.waitFor();
  assert.equal(await old.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.getByText(oldResult, { exact: true }).count(), 0);
  assert.equal(await page.locator('.aw-thread-open').count(), 1);
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  const oldButton = page.getByRole('button', { name: oldTitle, exact: true });
  assert.equal(await oldButton.getAttribute('title'), oldTitle);
  assert.equal(await oldButton.locator('time').textContent(), '2026-11-20 08:00');
  const layout = await oldButton.evaluate(element => {
    const row = element.closest('.aw-thread-row');
    const title = element.querySelector(':scope > span');
    const remove = row.querySelector('.conversation-delete');
    const titleBox = title.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const deleteBox = remove.getBoundingClientRect();
    const ending = document.createRange();
    const tail = (title.lastElementChild || title).lastChild;
    ending.selectNodeContents(tail);
    ending.setStart(tail, tail.textContent.length - 2);
    const endingBox = ending.getBoundingClientRect();
    return {
      align: getComputedStyle(title).textAlign,
      atMostTwoLines: titleBox.height <= 2 * parseFloat(getComputedStyle(title).lineHeight) + 1,
      endingVisible: endingBox.right <= titleBox.right + 1 && endingBox.bottom <= titleBox.bottom + 1,
      columnWidth: deleteBox.width,
      titleLeft: titleBox.left - rowBox.left,
      deleteRight: rowBox.right - deleteBox.right,
      fits: titleBox.right <= deleteBox.left && document.documentElement.scrollWidth <= window.innerWidth,
    };
  });
  assert.ok(['left', 'start'].includes(layout.align));
  assert.equal(layout.atMostTwoLines, true);
  assert.equal(layout.endingVisible, true);
  assert.equal(layout.columnWidth, 44);
  assert.ok(layout.titleLeft >= 0 && layout.titleLeft <= 12);
  assert.ok(Math.abs(layout.deleteRight) < 1);
  assert.equal(layout.fits, true);
  await page.setViewportSize(desktop);
  let otherId;
  for (let i = 1; i <= 30; i++) otherId = writeThread('同版本后续检查 ' + i, 'VER-012', '2026-11-24T00:00:00Z');
  await button(page, '刷新历史对话').click();
  const older = button(page, '加载更早对话');
  await older.waitFor();
  assert.equal(await old.count(), 0);
  await older.click();
  await old.waitFor();
  assert.equal(await page.locator('.aw-thread-open').count(), 31);
  assert.equal(await page.getByText(/另一个版本检查/u).count(), 0);
  await old.click();
  await page.getByText(oldResult, { exact: true }).waitFor();
  const remove = page.getByRole('button', { name: '删除对话 · 同版本后续检查 30', exact: true });
  page.once('dialog', box => box.accept());
  const deletion = page.waitForResponse(response => response.request().method() === 'DELETE' && response.url().endsWith('/assistant/history/' + otherId));
  await remove.click();
  assert.equal((await deletion).status(), 200);
  await remove.waitFor({ state: 'hidden' });
  assert.equal(await old.getAttribute('aria-pressed'), 'true');
  assert.ok(await page.getByText(oldResult, { exact: true }).isVisible());
});

test('项目风险资料读取中断后原页能重试并选中风险任务', { timeout: 45_000 }, async t => {
  const runModel = async ({ input, tools, systemPrompt }) => {
    assert.match(systemPrompt, /"answer":\[\r?\n"[^"\n]+",\r?\n"[^"\n]+"/u);
    const report = await tools.find(tool => tool.name === 'read_project_progress').execute({ category: 'logs' });
    assert.ok(report.rows.some(log => log.id === 'LOG-LI-1110'));
    if (input.question.includes('两天')) {
      assert.match(JSON.stringify(input.history), /阻塞原因/);
      return { value: { answer: '延后两天先核实复测时段。', assessment: '复测时段待确认。', suggestion: '与联调人员确认新时段。' } };
    }
    return { value: { answer: '先核对日报中的回归进展。', assessment: '回归验证仍受阻。', suggestion: '核对待确认事项。' } };
  };
  const { login } = await start(t, { projectExecutionRuntimeOptions: { run: runModel } });
  const page = await login('manager');
  await failFirstRead(page, '**/api/assistant/project-execution/PRJ-A');
  await button(page, '项目管理').click();
  await page.locator('tr[data-record-id="PRJ-A"]').getByRole('button', { name: '核对项目风险' }).click();
  const retry = button(page, '重新读取资料');
  await retry.waitFor();
  const run = button(page, '核对项目进展');
  assert.equal(await run.isDisabled(), true);
  await retry.click();
  const tasks = page.getByLabel('风险任务');
  await tasks.selectOption('TASK-033');
  assert.equal(await run.isEnabled(), true);
  assert.equal(await retry.count(), 0);
  const question = page.getByLabel('风险问题或最新进展');
  await question.fill('这条任务的阻塞原因是什么？');
  await run.click();
  await page.getByText('先核对日报中的回归进展。', { exact: true }).waitFor();
  await question.fill('联调要推迟两天，怎么调整？');
  await run.click();
  await page.getByText('延后两天先核实复测时段。', { exact: true }).waitFor();
  await page.getByLabel('跟进负责人').selectOption({ index: 1 });
  await page.getByLabel('完成期限').fill('2026-12-07');
  await button(page, '确认跟进措施').click();
  const followUp = page.locator('.aw-saved-records button');
  await followUp.waitFor();
  const title = await followUp.innerText();
  await followUp.click();
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  await page.getByText('与联调人员确认新时段。', { exact: true }).first().waitFor();
});

test('项目任务编排在新建、调整和保存时保留版本号与小数', { timeout: 45_000 }, async t => {
  const { app, login } = await start(t);
  const page = await login('manager');
  await button(page, '项目管理').click();
  await page.locator('tr[data-record-id="PRJ-A"]').getByRole('button', { name: '编排项目任务' }).click();
  const field = page.getByLabel('任务名称，每行一项');
  await field.fill('1. 2.4版本联调\n3.4版本联调');
  await button(page, '整理草稿').click();
  await button(page, '调整内容').click();
  assert.equal(await field.inputValue(), '2.4版本联调\n3.4版本联调');
  await field.fill('2.4版本联调\n3.4版本联调\n3)0.5小时复验');
  await button(page, '整理草稿').click();
  await page.getByText('已替换', { exact: true }).waitFor();
  const confirmed = page.waitForResponse(response => response.url().endsWith('/confirm') && response.request().method() === 'POST');
  await button(page, '保存草稿').click();
  const result = await confirmed;
  assert.equal(result.status(), 200);
  const { recordIds } = await result.json();
  const records = app.store.records();
  assert.deepEqual(recordIds.map(id => records.find(row => row.id === id).data.nameZh), ['2.4版本联调', '3.4版本联调', '0.5小时复验']);
});

test('项目负责人从目标拆任务，只调整一项并确认到原项目', { timeout: 45_000 }, async t => {
  const run = async ({ input, tools }) => {
    const source = await tools.find(tool => tool.name === 'read_project_source').execute({});
    assert.equal(source.projectId, 'PRJ-A');
    assert.match(source.documents.find(item => item.id === 'TASK-033').text, /负责人：李晨/u);
    assert.match(source.documents.find(item => item.id === 'TASK-031').text, /负责人：陈昱/u);
    const tasks = input.targetKey ? [{ key: input.targetKey, title: '核对第二批巡检资料' }]
      : [{ key: 'first', title: '复核第一批巡检', evidence: [{ sourceId: 'TASK-033', quote: '负责人：李晨' }] },
        { key: 'second', title: '复核第二批巡检', dependsOn: ['first'] }];
    return { value: { reply: input.targetKey ? '已调整第二项。' : '按两批安排复核。', plan: { tasks, milestones: [] } } };
  };
  const { app, login } = await start(t, { projectPlanningRuntimeOptions: { run } });
  const page = await login('manager');
  await button(page, '项目管理').click();
  const project = page.locator('tr[data-record-id="PRJ-A"]');
  await project.getByRole('button', { name: '编排项目任务' }).waitFor();
  await project.getByRole('button', { name: '按目标拆解任务' }).click();
  const text = page.getByLabel('给项目计划助手的消息');
  await text.fill('月底前完成两批巡检资料复核，请拆解。');
  await button(page, '发送').click();
  await page.getByText('按两批安排复核。', { exact: true }).waitFor();
  await page.getByText('查看计划引用', { exact: true }).first().click();
  const basis = page.getByRole('link', { name: '完成历史修订回归验证', exact: true });
  assert.equal(await basis.getAttribute('href'), '#record%2FTASK-033');
  await page.getByLabel('本轮调整范围').selectOption('second');
  await text.fill('只把它改成核对第二批巡检资料。'); await button(page, '发送').click();
  await page.getByText('已调整第二项。', { exact: true }).waitFor();
  await button(page, '确认并保存项目计划').click();
  await page.getByRole('heading', { name: '已保存项目计划' }).waitFor();
  const rows = app.store.records().filter(item => ['复核第一批巡检', '核对第二批巡检资料'].includes(item.data.nameZh));
  assert.equal(rows.length, 2); assert.ok(rows.every(item => item.data.taskInProject === 'PRJ-A' && !item.data.addressesRequirement));
  assert.deepEqual(rows.find(item => item.data.nameZh === '核对第二批巡检资料').data.dependsOn, [rows.find(item => item.data.nameZh === '复核第一批巡检').id]);
  await button(page, '核对第二批巡检资料').click();
  await page.getByRole('heading', { name: '核对第二批巡检资料', exact: true }).waitFor();
  await button(page, '项目管理').click();
  await project.getByRole('button', { name: '按目标拆解任务' }).click();
  await text.waitFor();
  assert.equal(await page.getByText('按两批安排复核。', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('heading', { name: '已保存项目计划' }).count(), 0);
  const savedConversation = page.getByRole('button', { name: /^月底前完成两批巡检资料复核/u });
  await savedConversation.waitFor();
  assert.equal(await savedConversation.getAttribute('aria-current'), null);
  await savedConversation.click();
  await page.getByText('已调整第二项。', { exact: true }).waitFor();
  await page.getByRole('heading', { name: '已保存项目计划' }).waitFor();
  await button(page, '核对第二批巡检资料').click();
  await page.getByRole('heading', { name: '核对第二批巡检资料', exact: true }).waitFor();
});

test('390 像素宽时知识检索入口在首屏且查询后可继续追问', { timeout: 45_000 }, async t => {
  const run = async ({ input, tools }) => {
    const { passages } = await tools.find(tool => tool.name === 'search_knowledge').execute({ query: '建模' });
    const source = passages.find(item => item.recordId === 'K-MODEL-UI');
    assert.ok(source);
    if (input.question === '再说得简短些') assert.equal(input.history.at(-1).role, 'assistant');
    return { value: { status: 'answered', answer: input.history.length ? '先核对建模范围。' : '先核对本次建模范围，再开始整理字段。', sourceIds: [source.id] } };
  };
  const { login, app } = await start(t, { knowledgeRuntimeOptions: { run } });
  app.store.save([{ id: 'K-MODEL-UI', type: 'KnowledgeItem', version: 1, data: { nameZh: '建模方法', answerText: '先核对本次建模范围，再开始整理字段。' } }]);
  const page = await login('viewer');
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, '打开导航').click();
  await button(page, '知识成果').click();
  await page.getByRole('heading', { name: '文档与报告', exact: true }).waitFor();
  await page.locator('.management-toolbar').getByRole('button', { name: '查研发知识' }).click();
  const field = page.getByLabel('检索问题');
  const query = button(page, '发送');
  await field.waitFor();
  const inputBox = await field.boundingBox();
  const buttonBox = await query.boundingBox();
  const historyBox = await page.locator('.aw-history').boundingBox();
  assert.ok(inputBox.y >= 0 && buttonBox.y + buttonBox.height < 844);
  assert.ok(buttonBox.y + buttonBox.height < historyBox.y);
  await field.fill('建模');
  await query.click();
  await page.locator('.aw-message-assistant').waitFor();
  const source = page.getByText('建模方法 · 知识答案', { exact: true });
  await source.click();
  await page.getByRole('button', { name: '打开知识记录' }).waitFor();
  await field.fill('再说得简短些');
  await query.click();
  await page.getByText('先核对建模范围。', { exact: true }).waitFor();
  assert.equal(await field.isEnabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

test('需求池开始新分析，两个客户的待发原话与附件分别保留', { timeout: 45_000 }, async t => {
  const { app, login } = await start(t);
  const thread = {
    id: '34d1fad3-6caa-4484-882a-0e27df3ceca1', kind: 'requirement-analysis',
    title: '客户甲的报价需求', messages: [], materials: [], updatedAt: new Date().toISOString(),
  };
  app.store.saveThread('member', thread);
  const page = await login('member');
  await button(page, '开始分析新需求').click();
  const firstCustomer = page.getByRole('button', { name: /^客户甲的报价需求/u });
  const message = page.getByLabel('需求或追问');
  const attach = (name, content) => page.locator('.rna-composer input[type=file]').setInputFiles({
    name, mimeType: 'text/plain', buffer: Buffer.from(content),
  });
  await firstCustomer.waitFor();
  assert.equal(await firstCustomer.getAttribute('aria-current'), null);
  assert.equal(await message.inputValue(), '');
  await message.fill('客户乙希望整理验收清单');
  await attach('验收资料.txt', '客户乙的验收规则');
  await firstCustomer.click();
  assert.equal(await message.inputValue(), '');
  assert.equal(await page.getByRole('button', { name: '移除 验收资料.txt' }).count(), 0);
  await message.fill('客户甲希望补充报价依据');
  await attach('报价依据.txt', '客户甲的报价范围');
  await button(page, '新对话').click();
  assert.equal(await message.inputValue(), '客户乙希望整理验收清单');
  await page.getByRole('button', { name: '移除 验收资料.txt' }).waitFor();

  const submissions = [];
  const newThread = { ...thread, id: '90b441af-5196-48e2-af6a-5dc3521df89c', title: '客户乙的验收需求' };
  await page.route('**/api/requirement-analysis/chat', route => {
    const submitted = route.request().postDataJSON();
    submissions.push(submitted);
    assert.equal(route.request().headers().accept, 'text/event-stream');
    const value = { thread: submitted.threadId ? thread : newThread };
    return route.fulfill({ contentType: 'text/event-stream', body: 'event: result\ndata: ' + JSON.stringify({ value }) + '\n\n' });
  });
  await button(page, '发送').click();
  const secondCustomer = page.getByRole('button', { name: /^客户乙的验收需求/u });
  await secondCustomer.waitFor();
  assert.equal(await secondCustomer.getAttribute('aria-current'), 'true');
  await firstCustomer.click();
  assert.equal(await message.inputValue(), '客户甲希望补充报价依据');
  await page.getByRole('button', { name: '移除 报价依据.txt' }).waitFor();
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/requirement-analysis/chat')),
    button(page, '发送').click(),
  ]);
  assert.deepEqual(submissions.map(input => [input.threadId, input.message, input.materials[0].name]), [
    [undefined, '客户乙希望整理验收清单', '验收资料.txt'],
    [thread.id, '客户甲希望补充报价依据', '报价依据.txt'],
  ]);
});

test('日报首读可重试，零人时草稿可跨日保留且不阻塞其他条目', { timeout: 45_000 }, async t => {
  const { app, login } = await start(t);
  const page = await login('member');
  await failFirstRead(page, '**/api/work-reports?date=*');
  await button(page, '工作填报').click();
  await button(page, '帮我填日报').click();
  await page.getByRole('alert').filter({ hasText: '业务数据暂时无法读取' }).waitFor();
  await button(page, '重新读取').click();
  const date = page.getByLabel('工作日期');
  const firstDate = await date.inputValue();
  for (const [index, hours] of [[1, '2'], [2, '0']]) {
    await button(page, '添加填报条目').click();
    const row = page.getByRole('group', { name: '第 ' + index + ' 项', exact: true });
    await row.getByLabel('关联工作').selectOption('TASK-031');
    await row.getByLabel('实际人时').fill(hours);
    await row.getByText('提交前请填写工作内容。').waitFor();
    if (index === 1) assert.equal(await button(page, '提交齐备条目').isDisabled(), true);
    await row.getByLabel('工作内容').fill(index === 1 ? '联调需求接口' : '核查验收记录');
  }
  await button(page, '提交齐备条目').click();
  await page.getByText('已提交 1 项日报，剩余 1 项待补').waitFor();
  await page.getByRole('alert').filter({ hasText: '请填写大于 0 且不超过 24 的实际人时' }).waitFor();
  const remaining = page.getByLabel('实际人时', { exact: true });
  assert.equal(await remaining.inputValue(), '0');
  assert.equal(await remaining.getAttribute('aria-invalid'), 'true');
  await date.fill(nextCalendarDate(firstDate));
  await page.getByText('当天暂无已填日报').waitFor();
  await date.fill(firstDate);
  assert.equal(await remaining.inputValue(), '0');
  await remaining.fill('1');
  await button(page, '提交齐备条目').click();
  await page.getByText('已提交 1 项日报，剩余 0 项待补').waitFor();
  const submitted = app.store.records().filter(item => item.type === 'WorkLog' && item.data.reportedDate === firstDate && item.data.workFor === 'TASK-031');
  assert.equal(submitted.filter(item => item.data.description === '联调需求接口').length, 1);
  assert.equal(submitted.filter(item => item.data.description === '核查验收记录').length, 1);
});

test('日报整理成功立即出现在展开的本人历史，日期切换后各自可回看', { timeout: 35_000 }, async t => {
  const { login } = await start(t, { workReportRuntimeOptions: { run: async ({ input }) => ({
    value: { rows: [{ workId: null, description: '核对验收清单', sourceQuote: input.sourceText, duration: '' }] },
  }) } });
  const page = await login('member');
  await button(page, '工作填报').click();
  await button(page, '帮我填日报').click();
  const history = page.locator('details').filter({ has: page.getByText('助手办理历史', { exact: true }) });
  await history.getByText('暂无历史对话', { exact: true }).waitFor();
  const date = page.getByLabel('工作日期');
  const today = await date.inputValue();
  await page.getByLabel('工作原文').fill('核对当天的验收清单');
  await button(page, '整理工作原文').click();
  await history.getByRole('button', { name: /^整理工作原文/u }).waitFor();
  assert.equal(await history.getByRole('listitem').count(), 1);
  await date.fill(nextCalendarDate(today));
  await history.getByText('暂无历史对话', { exact: true }).waitFor();
  await date.fill(today);
  await history.getByRole('button', { name: /^整理工作原文/u }).click();
  await page.getByRole('region', { name: '办理记录' }).getByText('核对当天的验收清单', { exact: true }).waitFor();
});

test('我的记忆引导建立首条偏好，键盘可更正并恢复各条编辑', { timeout: 30_000 }, async t => {
  const { login } = await start(t, { memoryBackend: memoryTestBackend(), workbenchRuntimeOptions: {
    intentRun: memoryIntentFixture,
  } });
  const page = await login('member');
  await openSidebarItem(page, '我的账户', '我的记忆');
  await button(page, '去工作台设置偏好').click();
  const question = page.getByRole('textbox', { name: '向工作助手提问' });
  assert.equal(await question.inputValue(), '以后汇报项目先讲风险。');
  assert.ok(await question.evaluate(field => field === document.activeElement));
  assert.equal(await page.getByRole('log').getByText('以后汇报项目先讲风险。', { exact: true }).count(), 0);
  await question.press('Enter');
  await page.getByRole('log').getByText(/已记住/u).waitFor();
  await question.fill('以后看项目时，先展示本月里程碑');
  await question.press('Enter');
  await page.getByRole('log').getByText(/已记住/u).nth(1).waitFor();
  await openSidebarItem(page, '我的账户', '我的记忆');
  const first = page.getByRole('article').filter({ hasText: '先讲风险' });
  const second = page.getByRole('article').filter({ hasText: '本月里程碑' });
  const edit = first.getByRole('button', { name: '更正' });
  await edit.press('Enter');
  const input = page.getByLabel('记忆内容');
  assert.ok(await input.evaluate(field => field === document.activeElement));
  await input.fill('汇报项目先讲交付风险');
  await second.getByRole('button', { name: '更正' }).click();
  await edit.click();
  assert.equal(await input.inputValue(), '汇报项目先讲交付风险');
  await button(page, '保存').click();
  const changed = page.getByRole('article').filter({ hasText: '先讲交付风险' }).getByRole('button', { name: '更正' });
  await changed.waitFor();
  assert.ok(await changed.evaluate(control => control === document.activeElement));
});

test('采购回读最新申请并合并不同字段，同一字段由经办人选择', { timeout: 60_000 }, async t => {
  const { app, login } = await start(t);
  const order = app.store.records().find(item => item.type === 'ProcurementOrder');
  const first = await login('admin');
  const second = await returningUserPage(first.context(), app);
  second.setDefaultTimeout(9_000);
  await second.goto(new URL(first.url()).origin);
  await second.getByRole('navigation', { name: '主导航' }).waitFor();
  const enter = async page => {
    await openSidebarItem(page, '组织与资源', '资源采购');
    await page.getByRole('tab', { name: /^采购申请与订单/u }).click();
    await page.locator(`[data-record-id="${order.id}"]`).getByRole('button', { name: order.data.nameZh, exact: true }).click();
    await button(page, '准备采购申请').click();
  };
  await failFirstRead(second, '**/api/procurement-preparation?orderId=*');
  await enter(first);
  await enter(second);
  await second.getByRole('alert').filter({ hasText: '业务数据暂时无法读取' }).waitFor();
  await button(second, '重新读取').click();
  const title = page => page.getByLabel('申请标题');
  const purpose = page => page.getByLabel('采购用途');
  const submit = async (page, expected) => {
    try {
      const [saved] = await Promise.all([
        page.waitForResponse(result => result.url().endsWith('/api/procurement-preparation/save')),
        button(page, '确认并保存申请').click(),
      ]);
      assert.equal(saved.status(), expected, await saved.text());
    } catch (error) {
      const alerts = await page.getByRole('alert').allTextContents();
      if (alerts.length) error.message += '\n页面提示 ' + alerts.join('，');
      throw error;
    }
  };
  const reopen = page => button(page, '准备采购申请').click();
  await title(first).fill('终端采购更新');
  await purpose(first).fill('补齐研发现场设备');
  await openSidebarItem(first, '研发交付', '测试质量');
  await enter(first);
  assert.equal(await title(first).inputValue(), '终端采购更新');
  assert.equal(await purpose(first).inputValue(), '补齐研发现场设备');
  await purpose(first).fill(order.data.description);
  await purpose(second).fill('补充客户现场联调设备');
  const reason = first.getByLabel('金额依据说明');
  await reason.fill('以设备估算价作为预算依据');
  await second.getByLabel('金额依据说明').fill('以设备估算价作为预算依据');
  await submit(first, 200);
  await submit(second, 409);
  await button(second, '合并并继续填写').click();
  assert.equal(await title(second).inputValue(), '终端采购更新');
  assert.equal(await purpose(second).inputValue(), '补充客户现场联调设备');
  await submit(second, 200);
  await first.reload();
  await reopen(first);
  await reopen(second);
  await purpose(first).fill('甲负责的采购用途');
  await purpose(second).fill('乙负责的采购用途');
  await submit(first, 200);
  await submit(second, 409);
  const review = second.getByRole('region', { name: '核对同事的更新' });
  await review.getByRole('radio', { name: /最新内容.*甲负责的采购用途/u }).waitFor();
  await review.getByRole('radio', { name: /我的填写.*乙负责的采购用途/u }).check();
  await button(second, '合并并继续填写').click();
  await submit(second, 200);
  assert.equal(app.store.records().find(item => item.id === order.id).data.description, '乙负责的采购用途');
});

test('项目周报读取失败可在原项目重试', { timeout: 45_000 }, async t => {
  const finish = Promise.withResolvers(), prediction = '请说明联调时间的核对依据。';
  t.after(() => finish.resolve());
  const { app, login } = await start(t, { weeklyReportRuntimeOptions: { run: async ({ input, tools }) => {
    assert.equal(input.question, '仅改风险段');
    const result = await tools.find(tool => tool.name === 'read_project_weekly_facts').execute({ query: '阻塞' });
    assert.ok(Array.isArray(result.facts));
    const stream = currentAssistantStream();
    stream.delta('先说明风险对应的联调事项。');
    stream.prediction = prediction;
    await finish.promise;
    return { value: { answer: '已补充风险跟进措施。', changes: [{ original: '风险待说明。', replacement: '风险待经办人核对联调时间。' }] } };
  } } });
  const page = await login('manager');
  await failFirstRead(page, '**/api/weekly-review/project/PRJ-A*');
  await button(page, '项目管理').click();
  await button(page, '研发协同平台升级项目').click();
  await button(page, '整理项目周报').click();
  await page.getByRole('alert').filter({ hasText: '业务数据暂时无法读取' }).waitFor();
  await button(page, '重新读取').click();
  await page.getByRole('button', { name: '返回项目详情', exact: true }).waitFor();
  await page.getByRole('heading', { name: /项目周报/u }).waitFor();

  const description = page.getByRole('textbox', { name: /^周报正文/u });
  await description.fill('本周已核对交付资料，下一步补充验收记录。');
  const project = app.store.records().find(item => item.id === 'PRJ-A');
  app.store.save([{ ...project, version: project.version + 1, data: { ...project.data, nameZh: '研发协同升级与验收' } }]);
  await button(page, '保存项目周报').click();
  await page.getByRole('alert').filter({ hasText: '周报依据已更新' }).waitFor();
  assert.equal(await button(page, '保存项目周报').isEnabled(), false);
  await button(page, '重新核对依据').click();
  await page.getByRole('heading', { name: /研发协同升级与验收/u }).waitFor();
  await page.getByRole('status').filter({ hasText: /项目信息.*有更新/u }).waitFor();
  assert.equal(await description.inputValue(), '本周已核对交付资料，下一步补充验收记录。');
  await description.fill('人工确认的正文保留。\n风险待说明。');
  const instruction = page.getByLabel('周报调整要求');
  const desktop = page.viewportSize();
  await instruction.waitFor();
  assert.ok((await instruction.boundingBox()).width >= (await description.boundingBox()).width - 2);
  await instruction.fill('仅改风险段');
  await button(page, '发送调整要求').click();
  await page.locator('.assistant-stream-text').getByText('先说明风险对应的联调事项。', { exact: true }).waitFor();
  assert.equal(await button(page, '复制回复').count(), 0);
  finish.resolve();
  await page.getByText('已补充风险跟进措施。', { exact: true }).waitFor();
  assert.equal(await description.inputValue(), '人工确认的正文保留。\n风险待说明。');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    }, { once: true });
  });
  await button(page, '复制回复').click();
  assert.equal(await page.locator('body').getAttribute('data-copied'),
    '已补充风险跟进措施。\n人工确认的正文保留。\n风险待经办人核对联调时间。');
  assert.equal(await instruction.getAttribute('placeholder'), prediction);
  const accept = button(page, '采用追问建议');
  for (const width of [desktop.width, 390]) {
    await page.setViewportSize({ width, height: desktop.height });
    const box = await instruction.boundingBox(), control = await accept.boundingBox();
    assert.ok(box.width >= (await description.boundingBox()).width - 2);
    assert.ok(box.x <= control.x && control.x + control.width <= box.x + box.width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await instruction.press('Tab');
  assert.equal(await instruction.inputValue(), prediction);
  assert.equal(await page.getByText('已补充风险跟进措施。', { exact: true }).count(), 1);
  await button(page, '用整理稿替换正文').click();
  assert.equal(await description.inputValue(), '人工确认的正文保留。\n风险待经办人核对联调时间。');
  await button(page, '保存项目周报').click();
  await page.getByRole('status').filter({ hasText: '项目周报已保存' }).waitFor();
  await button(page, '查看已保存周报').click();
  await page.getByText(/人工确认的正文保留。\s*风险待经办人核对联调时间。/u).first().waitFor();
});

test('两个窗口草稿不同步时，可以刷新并合并日报正文和条目', { timeout: 45_000 }, async t => {
  const { login } = await start(t);
  const [first, second] = [await login('member'), await login('member')];
  const original = page => page.getByLabel('工作原文');
  for (const page of [first, second]) {
    await button(page, '工作填报').click();
    await button(page, '帮我填日报').click();
    await original(page).waitFor();
  }
  await original(first).fill('当天已完成核查');
  await button(second, '添加填报条目').click();
  await second.getByLabel('工作内容').fill('核对新到材料');
  await button(first, '保存草稿').click();
  await first.getByRole('status').filter({ hasText: '已保存当天草稿' }).waitFor();
  await button(second, '保存草稿').click();
  await second.getByRole('heading', { name: '核对当天草稿更新' }).waitFor();
  await second.reload();
  await second.getByRole('heading', { name: '核对当天草稿更新' }).waitFor();
  await second.getByText('当天已完成核查', { exact: true }).waitFor();
  await second.getByText(/核对新到材料/u).waitFor();
  await button(second, '合并并保留我的修改').click();
  assert.equal(await original(second).inputValue(), '当天已完成核查');
  assert.equal(await second.getByLabel('工作内容').inputValue(), '核对新到材料');
  await button(second, '保存草稿').click();
  await second.getByRole('status').filter({ hasText: '已保存当天草稿' }).waitFor();
  await first.reload();
  assert.equal(await first.getByLabel('工作原文').inputValue(), '当天已完成核查');
  assert.equal(await first.getByLabel('工作内容').inputValue(), '核对新到材料');
});
