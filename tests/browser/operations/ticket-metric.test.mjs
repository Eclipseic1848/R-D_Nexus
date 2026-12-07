import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { shanghaiDate } from '../../../shared/time/time.mjs';

test('从客户工单关单日期计算并发布业务指标', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const seed = () => {
    const records = seedRecords();
    const project = records.find(item => item.id === 'PRJ-A');
    const task = records.find(item => item.id === 'TASK-031');
    const completed = records.find(item => item.type === 'ControlledConcept' && item.data.nameZh === '已完成');
    task.data.currentStatus = completed.id;
    const add = (type, id, data) => records.push({ id, type, data: { entityId: id, ownedBy: project.data.ownedBy, ...data },
      version: 1, archived: false, frozen: false, createdAt: project.createdAt, updatedAt: project.updatedAt });
    add('MetricDefinition', 'UI-TICKET-METRIC', { nameZh: '巡检按时关单率', versionLabel: '1.0', formulaText: '按时关单数/到期工单数' });
    add('TimePeriod', 'UI-TICKET-PERIOD', { nameZh: '核对月', periodStart: '2024-11-01', periodEnd: '2024-12-01' });
    for (const [id, code, label] of [
      ['UI-TICKET-CLOSED', 'XJ-001', '凭证复核工单'], ['UI-TICKET-OPEN', 'XJ-002', '等待回复工单'],
    ]) add('ExternalWorkOrder', id, { nameZh: label, externalTicketCode: code, ticketProject: project.id,
      ticketTask: [task.id], plannedEnd: '2024-11-24' });
    return records;
  };
  const inquiryRun = async ({ input, tools }) => {
    if (!input.对话.length) return { value: { answer: '按时关单率为 ' + input.当前指标.readings.本期 + '。', citations: [input.当前指标.observation.id] } };
    assert.match(input.对话[0].answer, /50%/);
    const order = input.当前指标.sources.find(item => item.id === 'UI-TICKET-OPEN');
    assert.equal(order.工单号, 'XJ-002');
    assert.equal(order.计划结束, '2024-11-24');
    const original = await tools.find(tool => tool.name === 'read_indicator_source').execute({ sourceId: 'UI-TICKET-OPEN' });
    return { value: { answer: original.source.title + '计划在 ' + original.fields.计划结束 + ' 关单。', citations: [original.source.id] } };
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password, indicatorInquiryRuntimeOptions: { run: inquiryRun } });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  const button = name => page.getByRole('button', { name, exact: true });
  const modal = page.getByRole('dialog');
  const submit = name => modal.getByRole('button', { name, exact: true }).click();
  const observation = '#'+encodeURIComponent('record/UI-TICKET-METRIC');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await openSidebarItem(page, '经营管理', '客户经营');
  await page.getByRole('tab', { name: /客户工单/u }).click();
  await button('凭证复核工单').click();
  await button('登记客户确认并关闭工单').first().click();
  const closedOn = modal.getByLabel(/实际关单日/u);
  assert.equal(await closedOn.inputValue(), shanghaiDate());
  await closedOn.fill('2024-11-24');
  await modal.getByLabel(/办理说明与证据/u).fill('核对客户关单凭据，日期为11月24日。');
  await submit('登记客户确认并关闭工单');
  await page.locator('.bd-overview .bd-field').filter({ hasText: '实际关单日' }).getByText('2024-11-24').waitFor();
  await page.goto(origin + '/' + observation);
  await button('计算并生成指标观测').first().click();
  await modal.getByLabel(/计算口径/u).selectOption('工单按时关单率');
  await modal.getByLabel(/统计对象/u).selectOption('PRJ-A');
  await modal.getByLabel(/统计期间/u).selectOption('UI-TICKET-PERIOD');
  await modal.getByLabel(/统计截至日/u).fill('2024-11-24');
  await modal.getByLabel(/办理说明与证据/u).fill('资料归档已核对；一张按时，另一张尚未关闭。');
  const path = '**/api/records/UI-TICKET-METRIC/actions/metric.calculate';
  const attempts = [];
  await page.route(path, async route => {
    const request = route.request().postDataJSON();
    const response = await route.fetch();
    attempts.push({ request, status: response.status(), result: await response.json() });
    if (attempts.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });
  await submit('计算并生成指标观测');
  await modal.getByRole('alert').filter({ hasText: '暂未收到办理结果' }).waitFor();
  await submit('计算并生成指标观测');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(attempts.length, 2);
  assert.ok(attempts.every(item => item.status === 200));
  assert.equal(attempts[0].request.requestId, attempts[1].request.requestId);
  assert.equal(attempts[0].result.details.observationId, attempts[1].result.details.observationId);
  assert.equal(attempts[1].result.replayed, true);
  assert.equal(app.store.records().filter(item => item.type === 'MetricObservation' && item.data.metricDefinition === 'UI-TICKET-METRIC').length, 1);
  await page.unroute(path);
  await button('目标指标').click();
  await page.getByRole('tab', { name: /指标观测/u }).click();
  await button('巡检按时关单率 · 核对月').click();
  await button('复核发布指标快照').first().click();
  await modal.getByLabel(/审批意见/u).fill('本期到期两张，其中一张按时关单。');
  await submit('复核发布指标快照');
  await page.getByText('已发布', { exact: true }).first().waitFor();
  await button('经营问数').first().click();
  await page.getByRole('region', { name: '本期指标' }).getByText('50%', { exact: true }).waitFor();
  await page.getByLabel('经营问题').fill('这个月按时关单率是多少？');
  await button('查看回答').click();
  const dialogue = page.getByRole('region', { name: '问数对话' });
  await dialogue.getByText('按时关单率为 50%。').waitFor();
  await button('新对话').click();
  await page.getByRole('region', { name: '最近问数' }).getByRole('button', { name: '这个月按时关单率是多少？', exact: true }).click();
  await page.getByLabel('继续追问').fill('刚才那张还没关闭的工单哪天到期？');
  await button('发送追问').click();
  await dialogue.getByText('等待回复工单计划在 2024-11-24 关单。').waitFor();
  const open = page.waitForEvent('popup');
  await dialogue.getByRole('link', { name: '等待回复工单' }).click();
  const original = await open;
  await original.getByRole('heading', { name: '等待回复工单', exact: true }).waitFor();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    }, { once: true });
  });
  const reply = dialogue.getByRole('article').last();
  await reply.getByRole('button', { name: '复制回复', exact: true }).click();
  await reply.getByText('已复制', { exact: true }).waitFor();
  assert.equal(await page.locator('body').getAttribute('data-copied'),
    '等待回复工单计划在 2024-11-24 关单。\n\n出处\n- 等待回复工单 · ' + original.url());
  assert.deepEqual(errors, []);
});
