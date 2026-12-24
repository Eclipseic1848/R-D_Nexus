import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { answerFromRetrievedPassage } from '../knowledge/knowledge-model.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });

async function start(t, username) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' },
    seed: () => seedRecords().map(row => row.id === 'ORG-RD' ? { ...row, data: { ...row.data, nameZh: '研发中心' } } : row),
    knowledgeRuntimeOptions: { run: answerFromRetrievedPassage },
    workReportRuntimeOptions: { run: async ({ input }) => ({ value: { rows: [
      { workId: null, description: '核对验收清单', sourceQuote: input.sourceText, duration: '' },
      ...(input.sourceText.includes('复查图纸') ? [{ workId: null, description: '复查图纸', sourceQuote: '复查图纸', duration: '' }] : []),
    ] } }) },
    wenceRuntimeOptions: { run: async () => ({ value: { message: '已核对项目进度。', referenceIds: [] } }) },
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => closeBrowserApp(app));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(10_000);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill(username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button(page, '登录').click();
  await page.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  return page;
}

test('业务助手收起任务列表释放宽度，保留草稿与筛选，窄屏可重新展开', { timeout: 40_000 }, async t => {
  const page = await start(t, 'manager');
  await button(page, '整理需求草稿').click();
  const text = page.getByLabel('需求描述');
  await text.fill('设备报修需要记录处理结果');
  await page.getByLabel('验收条件').fill('报修人可以查看处理结果');
  await button(page, '整理草稿').click();
  await button(page, '保存草稿').waitFor();
  const history = page.locator('.aw-history');
  const main = page.locator('.aw-main');
  const row = history.locator('.aw-thread-open').filter({ hasText: '设备报修' });
  await row.waitFor();
  const filter = button(history, '待确认');
  await filter.click();
  assert.equal(await row.isVisible(), true);
  await button(history, '已保存').click();
  assert.equal(await row.isVisible(), false);
  await filter.click();
  await button(history, '新需求草稿').click();
  await text.fill('第二张工单尚未发送');
  const width = (await main.boundingBox()).width;
  await button(history, '收起历史对话').press('Enter');
  assert.ok((await main.boundingBox()).width > width + 100);
  assert.equal(await row.isVisible(), false);
  assert.equal(await text.inputValue(), '第二张工单尚未发送');
  await button(history, '展开历史对话').press('Space');
  assert.equal(await filter.getAttribute('aria-pressed'), 'true');
  assert.equal(await row.isVisible(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  const height = (await history.boundingBox()).height;
  await button(history, '收起历史对话').click();
  assert.ok((await history.boundingBox()).height < height - 40);
  await button(history, '展开历史对话').click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await text.inputValue(), '第二张工单尚未发送');
  await row.click();
  await button(page, '保存草稿').click();
  await row.waitFor({ state: 'hidden' });
  await button(history, '已保存').click();
  await row.waitFor();
  assert.equal(await row.getAttribute('aria-pressed'), 'true');
});

test('新需求浏览旧稿后仍保留原话、验收条件和关联项目，成功整理后清空', { timeout: 40_000 }, async t => {
  const page = await start(t, 'manager');
  await button(page, '整理需求草稿').click();
  const text = page.getByLabel('需求描述'), criteria = page.getByLabel('验收条件');
  const project = page.getByRole('combobox', { name: /关联项目/u });
  const create = button(page, '新需求草稿');
  await text.fill('报修记录可追溯');
  await criteria.fill('记录申请编号和办理人');
  await button(page, '整理草稿').click();
  await button(page, '保存草稿').waitFor();
  await create.click();
  const [selected] = await project.selectOption({ index: 1 });
  await text.fill('巡检工单支持离线登记');
  await criteria.fill('联网后自动补报');
  await project.selectOption('');
  assert.equal(await text.inputValue(), '');
  await text.fill('不关联项目时的另一份需求');
  await project.selectOption(selected);
  assert.equal(await text.inputValue(), '巡检工单支持离线登记');
  assert.equal(await criteria.inputValue(), '联网后自动补报');
  await page.locator('.aw-thread-open').filter({ hasText: '报修记录' }).click();
  assert.equal(await text.inputValue(), '');
  await create.click();
  assert.equal(await text.inputValue(), '巡检工单支持离线登记');
  assert.equal(await criteria.inputValue(), '联网后自动补报');
  assert.equal(await project.inputValue(), selected);
  await button(page, '整理草稿').click();
  await page.locator('.aw-thread-open').filter({ hasText: '巡检工单' }).waitFor();
  await create.click();
  assert.equal(await text.inputValue(), '');
  assert.equal(await criteria.inputValue(), '');
  await project.selectOption('');
  assert.equal(await text.inputValue(), '不关联项目时的另一份需求');
});

test('查知识打开原件后返回恢复追问，主动从列表进入仍可发起新查询', { timeout: 40_000 }, async t => {
  const page = await start(t, 'viewer');
  const enter = async () => {
    await openSidebarItem(page, null, '知识成果');
    await page.locator('.management-toolbar').getByRole('button', { name: '查研发知识' }).click();
  };
  await enter();
  const question = page.getByRole('textbox', { name: '检索问题' });
  const reference = page.getByRole('region', { name: '原文出处' }).getByRole('button', { name: /本体关系建模规范/u });
  await question.fill('本体关系建模规范');
  await button(page, '发送').click();
  await reference.waitFor();
  const follow = '新版本增加哪些验收要求？';
  await question.fill(follow);
  await reference.click();
  await page.getByRole('heading', { name: '本体关系建模规范', exact: true }).waitFor();
  await page.goBack();
  await reference.waitFor();
  assert.equal(await question.inputValue(), follow);
  await enter();
  const saved = page.locator('.aw-thread-open').filter({ hasText: '本体关系建模规范' });
  await saved.waitFor();
  assert.equal(await reference.count(), 0);
  assert.equal(await question.inputValue(), '');
  await saved.click();
  assert.equal(await question.inputValue(), follow);
});

test('办理历史失败仅提示读取错误，保留同一日期已读记录并支持直接重试', { timeout: 40_000 }, async t => {
  const page = await start(t, 'member');
  await openSidebarItem(page, null, '工作填报');
  await button(page, '帮我填日报').click();
  const history = page.locator('details').filter({ has: page.getByText('助手办理历史', { exact: true }) });
  const empty = history.getByText('暂无历史对话');
  await empty.waitFor();
  await page.getByLabel('工作原文').fill('核对当天的验收清单');
  await button(page, '整理工作原文').click();
  const row = history.getByRole('button', { name: /^整理工作原文/u });
  await row.waitFor();
  await history.locator('summary').click();
  await page.route('**/api/assistant/run-history?**', route => route.fulfill({
    status: 503, json: { error: '暂时无法读取办理记录。' },
  }), { times: 1 });
  await history.locator('summary').click();
  await history.getByRole('alert').waitFor();
  assert.equal(await empty.count(), 0);
  assert.equal(await row.count(), 1);
  const refreshed = page.waitForResponse(r => r.url().includes('/api/assistant/run-history?') && r.ok());
  await button(history, '重试').click();
  await refreshed;
  await row.click();
  assert.equal(await history.getByRole('alert').count(), 0);
  await page.getByRole('region', { name: '办理记录' }).getByText('核对当天的验收清单', { exact: true }).waitFor();
});

test('问策示例可撤销，删除后迟到的历史响应不能恢复旧标题', { timeout: 40_000 }, async t => {
  const page = await start(t, 'admin');
  await openSidebarItem(page, '平台能力', '问策Agent');
  const question = page.getByLabel('向问策Agent 提问', { exact: true });
  const example = page.locator('.wence-examples button').first();
  const first = '请核对上周进度', second = '请核对本周进度';
  await question.fill(first);
  await question.selectText();
  await example.click();
  assert.notEqual(await question.inputValue(), first);
  await question.press('Control+z');
  assert.equal(await question.inputValue(), first);
  await example.click();
  await button(page, '恢复原问题').click();
  assert.equal(await question.inputValue(), first);
  const history = page.locator('.wence-history');
  const entry = title => history.locator('.conversation-history-open').filter({ hasText: title });
  await question.press('Enter');
  await entry(first).waitFor();
  await button(history, '新对话').click();
  await example.waitFor();
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/api/wence', async route => {
    const response = await route.fetch();
    held.resolve();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await question.fill(second);
  await question.press('Enter');
  await held.promise;
  page.once('dialog', dialog => dialog.accept());
  await button(history, '删除对话 · ' + first).click();
  await entry(first).waitFor({ state: 'detached' });
  await entry(second).waitFor();
  const late = page.waitForResponse('**/api/wence');
  release.resolve();
  await late;
  await button(history, '新对话').click();
  await entry(second).click();
  await page.getByRole('log').getByText(second, { exact: true }).waitFor();
  assert.equal(await entry(first).count(), 0);
});

test('日报接近上限可选择整理结果，满额后保留原条目并正常保存', { timeout: 40_000 }, async t => {
  const page = await start(t, 'member');
  await openSidebarItem(page, null, '工作填报');
  await button(page, '帮我填日报').click();
  const original = page.getByLabel('工作原文');
  await original.fill('核对验收清单和复查图纸');
  assert.equal(await original.getAttribute('maxlength'), '6000');
  const add = button(page, '添加填报条目');
  for (let i = 0; i < 29; i++) await add.click();
  const contents = page.getByLabel('工作内容', { exact: true });
  assert.equal(await contents.first().getAttribute('maxlength'), '6000');
  await contents.first().fill('原有内容');
  await button(page, '整理工作原文').click();
  await page.getByRole('checkbox', { name: '复查图纸' }).check();
  assert.ok(await page.getByRole('checkbox', { name: '核对验收清单' }).isDisabled());
  await button(page, '加入填报条目').click();
  assert.equal(await contents.count(), 30);
  assert.equal(await contents.first().inputValue(), '原有内容');
  assert.equal(await contents.last().inputValue(), '复查图纸');
  assert.ok(await add.isDisabled());
  await button(page, '保存草稿').click();
  await page.getByText('已保存当天草稿', { exact: true }).waitFor();
  await button(page, '移除第 30 项').click();
  assert.ok(await add.isEnabled());
});
