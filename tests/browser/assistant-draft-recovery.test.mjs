import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';
import { nextCalendarDate } from '../../server/time.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });

async function start(t) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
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
    const page = await context.newPage();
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
  await submit.click();
  const adjust = button(page, '调整内容');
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
  await page.locator('.aw-thread-list').getByRole('button', {name: '设备报修回执要求'}).click();
  assert.equal(await text.inputValue(), '设备报修回执须可追溯');
  await failFirstRead(page, '**/api/assistant/chat');
  await submit.click();
  await page.getByRole('alert').filter({ hasText: '业务数据暂时无法读取' }).waitFor();
  await save.waitFor();
  assert.equal(await text.inputValue(), '设备报修回执须可追溯');
  await submit.click();
  await page.getByText('已替换', { exact: true }).waitFor();
  assert.equal(await save.count(), 1);
  await page.getByText('已整理「设备报修回执要求」的需求内容和验收条件。', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('设备报修回执须可追溯', { exact: true }).count(), 2);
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
  const history = page.getByLabel('继续历史对话');
  const message = page.getByLabel('需求或追问');
  const attach = (name, content) => page.locator('.rna-composer input[type=file]').setInputFiles({
    name, mimeType: 'text/plain', buffer: Buffer.from(content),
  });
  await history.waitFor();
  assert.equal(await history.inputValue(), '');
  await message.fill('客户乙希望整理验收清单');
  await attach('验收资料.txt', '客户乙的验收规则');
  await history.selectOption(thread.id);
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
    return route.fulfill({ json: { thread: submitted.threadId ? thread : newThread } });
  });
  await button(page, '发送').click();
  await page.waitForFunction(() => document.querySelector('[aria-label="继续历史对话"]')?.selectedOptions[0]?.textContent === '客户乙的验收需求');
  await history.selectOption(thread.id);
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

test('采购回读最新申请并合并不同字段，同一字段由经办人选择', { timeout: 60_000 }, async t => {
  const { app, login } = await start(t);
  const order = app.store.records().find(item => item.type === 'ProcurementOrder');
  const first = await login('admin');
  const second = await first.context().newPage();
  second.setDefaultTimeout(9_000);
  await second.goto(new URL(first.url()).origin);
  await second.getByRole('navigation', { name: '主导航' }).waitFor();
  const enter = async page => {
    await button(page, '资源与采购').click();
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
  const { login } = await start(t);
  const page = await login('manager');
  await failFirstRead(page, '**/api/weekly-review/project/PRJ-A*');
  await button(page, '项目管理').click();
  await button(page, '研发协同平台升级项目').click();
  await button(page, '整理项目周报').click();
  await page.getByRole('alert').filter({ hasText: '业务数据暂时无法读取' }).waitFor();
  await button(page, '重新读取').click();
  await page.getByRole('button', { name: '返回项目详情', exact: true }).waitFor();
  await page.getByRole('heading', { name: /项目周报/u }).waitFor();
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
