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
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';

test('经营问数的所选期间、依据和提问在失败重试及打开历史时保持一致', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const october = 'REC-TIME-PERIOD-001', november = 'AUDIT-INQUIRY-NOVEMBER';
  const prediction = '请列出能核对这一期间的依据。';
  const seed = () => {
    const rows = seedRecords();
    const period = rows.find(item => item.id === october);
    const observation = rows.find(item => item.id === 'REC-METRIC-OBSERVATION-001');
    Object.assign(period.data, { nameZh: '十月', periodStart: '2026-10-01', periodEnd: '2026-11-01' });
    Object.assign(observation.data, { inPeriod: october, numericValue: 83, unitCode: '%', currentStatus: 'STATUS-RELEASED' });
    rows.push({ ...period, id: november, data: { ...period.data, entityId: november, nameZh: '十一月',
      periodStart: '2026-11-01', periodEnd: '2026-12-01' } });
    return rows;
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password,
    indicatorInquiryRuntimeOptions: { run: async ({ input }) => {
      currentAssistantStream().prediction = prediction;
      return { value: { answer: input.当前指标.period.title + '的问数答复。', citations: [] } };
    } } });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await openSidebarItem(page, '平台能力', '管理统计');
  await button('经营问数').click();
  const period = page.getByRole('combobox', { name: '统计期间' });
  await period.waitFor();
  await period.selectOption(october);
  await page.getByLabel('指标依据').getByRole('link', { name: /^十月（/u }).waitFor();

  const novemberRead = url => url.pathname === '/api/indicator-inquiry' && url.searchParams.get('periodId') === november;
  await page.route(novemberRead, route => route.fulfill({ status: 503, json: { error: '指标依据暂不可用' } }), { times: 1 });
  await period.selectOption(november);
  const error = page.getByRole('alert').filter({ hasText: '指标依据暂不可用' });
  await error.waitFor();
  const question = page.getByLabel('经营问题', { exact: true });
  await question.fill('核对十一月指标');
  assert.equal(await error.isVisible(), true);
  assert.equal(await period.inputValue(), november);
  assert.equal(await button('查看回答').isDisabled(), true);
  assert.equal(await page.getByLabel('指标依据').count(), 0);
  await button('重新读取指标').click();
  await page.getByLabel('指标依据').getByRole('link', { name: /^十一月（/u }).waitFor();
  assert.equal(await question.inputValue(), '核对十一月指标');
  const submission = page.waitForRequest(request => request.url().endsWith('/api/indicator-inquiry') && request.method() === 'POST');
  await button('查看回答').click();
  assert.equal((await submission).postDataJSON().periodId, november);
  await page.getByText('十一月的问数答复。', { exact: true }).waitFor();
  const followUp = page.getByLabel('继续追问', { exact: true });
  const accept = button('采用追问建议');
  await accept.waitFor();
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 850 });
    const box = await followUp.boundingBox(), buttonBox = await accept.boundingBox();
    assert.ok(box.width >= (width === 390 ? 280 : 700));
    assert.ok(box.x <= buttonBox.x && buttonBox.x + buttonBox.width <= box.x + box.width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await followUp.press('Tab');
  assert.equal(await followUp.inputValue(), prediction);
  await followUp.fill('先核对原因，再列出依据。\n可以列成两点。');
  assert.match(await followUp.inputValue(), /\n/u);
  await page.setViewportSize({ width: 1366, height: 850 });

  await period.selectOption(october);
  await page.getByLabel('指标依据').getByRole('link', { name: /^十月（/u }).waitFor();
  const arrived = Promise.withResolvers(), resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  await page.route(novemberRead, async route => {
    arrived.resolve();
    await resume.promise;
    await route.continue();
  }, { times: 1 });
  await page.getByLabel('最近问数').getByRole('button', { name: '核对十一月指标', exact: true }).click();
  await arrived.promise;
  assert.equal(await period.inputValue(), november);
  assert.equal(await question.isDisabled(), true);
  assert.equal(await page.getByLabel('指标依据').count(), 0);
  assert.equal(await page.getByText('十一月的问数答复。', { exact: true }).count(), 0);
  resume.resolve();
  await page.getByText('十一月的问数答复。', { exact: true }).waitFor();
  await page.getByLabel('指标依据').getByRole('link', { name: /^十一月（/u }).waitFor();
  assert.equal(await followUp.isEnabled(), true);
});

test('员工从预算查看项目期间成本，并从指标观测回查本月经营简报', { timeout: 60_000 }, async t => {
  const month = shanghaiDate().slice(0, 7);
  const [year, number] = month.split('-').map(Number);
  const first = month + '-01';
  const last = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  const next = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
  const password = randomBytes(18).toString('base64url');
  const seed = () => {
    const records = seedRecords();
    const update = (id, data) => {
      const row = records.find(item => item.id === id);
      Object.assign(row.data, data);
      return row;
    };
    update('PRJ-A', { nameZh: '计算平台项目' });
    update('REC-TIME-PERIOD-001', { nameZh: '财务月度区间', periodStart: first, periodEnd: next });
    update('REC-BUDGET-001', { nameZh: '本期计算平台预算', amount: 1200, currentStatus: 'STATUS-CONFIRMED' }).frozen = true;
    update('REC-COST-RECORD-001', { nameZh: '算力采购费用', amount: 780, confirmedDate: last, currentStatus: 'STATUS-CONFIRMED' }).frozen = true;
    update('REC-COST-ALLOCATION-001', { amount: 140, confirmedDate: last, currentStatus: 'STATUS-CONFIRMED' }).frozen = true;
    const metric = update('REC-METRIC-DEFINITION-001', { nameZh: '本月交付及时率' });
    const observed = update('REC-METRIC-OBSERVATION-001', { nameZh: '交付及时率月报', numericValue: 93, unitCode: '%', inPeriod: 'REC-TIME-PERIOD-001',
      currentStatus: 'STATUS-RELEASED' });
    observed.frozen = true;
    records.push({ ...metric, id: 'TEST-METRIC', data: { ...metric.data, entityId: 'TEST-METRIC', nameZh: '本月回访率' } },
      { ...observed, id: 'TEST-OBS', data: { ...observed.data, entityId: 'TEST-OBS', nameZh: '回访观测', metricDefinition: 'TEST-METRIC', numericValue: 65 } });
    return records;
  };
  const inquiryRun = async ({ input, tools }) => {
    assert.equal(input.当前指标.period.id, 'REC-TIME-PERIOD-001');
    if (!input.对话.length) return { value: { answer: '本期交付及时率为 ' + input.当前指标.readings.本期 + '。', citations: [input.当前指标.observation.id] } };
    assert.match(input.对话[0].answer, /93%/);
    const facts = await tools.find(tool => tool.name === 'read_indicator_period').execute({ periodId: input.当前指标.period.id });
    return { value: { answer: '本期读数来自' + facts.observation.title + '。', citations: [facts.observation.id] } };
  };
  const discuss = async ({ input, tools }) => {
    if (input.修订要求) {
      assert.equal(tools.length, 0);
      const facts = input.已查办理依据.find(item => item.观测?.id === 'TEST-OBS');
      assert.ok(facts);
      return { value: { answer: `回访率为 ${facts.本期读数}，对应${facts.观测.title}。`, sourceIds: [facts.观测.id] } };
    }
    const rows = input.本次办理依据.本月指标;
    assert.ok(rows.some(row => row.text.includes('本月回访率：65%')));
    assert.ok(rows.some(row => row.text.includes('本月交付及时率：93%')));
    if (input.当前问题.includes('优先看什么')) return { value: { answer: '先核对本月回访率 65% 和交付及时率 93% 各自的业务依据。', sourceIds: ['TEST-OBS', 'REC-METRIC-OBSERVATION-001'] } };
    assert.ok(input.已有对话.some(item => item.content.includes('各自的业务依据')));
    await tools.find(tool => tool.name === 'read_business_check').execute({ observationId: 'TEST-OBS' });
    return { value: { answer: '需核对回访观测的依据。', sourceIds: ['本月回访率'] } };
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password,
    indicatorInquiryRuntimeOptions: { run: inquiryRun }, businessDiscussionRuntimeOptions: { run: discuss } });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const toolbar = page.locator('.management-toolbar');
  const answer = page.locator('.aw-message-assistant').last();
  const login = page.getByLabel('账号', { exact: true });
  await page.goto(origin);
  await login.fill('viewer');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await openSidebarItem(page, '经营管理', '成本价值');
  await page.getByRole('tab', { name: /^预算/u }).click();
  const search = page.getByPlaceholder('搜索预算名称、编号');
  await search.fill('计算平台');
  await toolbar.getByRole('button', { name: '查询期间成本' }).click();
  const project = page.getByRole('combobox', { name: '项目', exact: true });
  await project.selectOption('PRJ-A');
  const start = page.getByLabel(/期间开始/u), end = page.getByLabel(/期间结束/u);
  assert.equal(await start.inputValue(), first);
  assert.equal(await end.inputValue(), last);
  await page.getByLabel('业务问题').waitFor();
  await start.fill(last);
  await button('查询期间成本').click();
  await answer.getByText(/已确认成本 780\.00，预算 1200\.00，差额 -420\.00/u).first().waitFor();
  assert.equal(await start.inputValue(), last);
  assert.equal(await end.inputValue(), last);
  assert.match(await answer.innerText(), /分摊 0 条/u);
  await end.fill(next);
  await start.fill(next);
  await button('查询期间成本').click();
  await answer.getByText(/没有已确认的成本或预算记录/u).first().waitFor();
  await page.reload();
  await page.locator('.aw-thread-open').filter({ hasText: new RegExp(last + ' 至 ' + last, 'u') }).click();
  assert.equal(await start.inputValue(), last);
  assert.equal(await end.inputValue(), last);
  await answer.getByText(/已确认成本 780\.00/u).first().waitFor();
  await button('返回预算').click();
  assert.equal(await search.inputValue(), '计算平台');
  await button('本期计算平台预算').click();
  await button('查询期间成本').click();
  assert.equal(await project.count(), 0);
  await page.locator('.aw-context-card').getByRole('button', { name: '计算平台项目' }).waitFor();
  await button('返回记录详情').click();
  await page.getByRole('heading', { name: '本期计算平台预算', exact: true }).waitFor();

  await button('目标指标').click();
  await page.getByRole('tab', { name: /指标观测/u }).click();
  await toolbar.getByRole('button', { name: '查看本月经营简报' }).click();
  await button('查看本月经营简报').click();
  await answer.getByText(/本月交付及时率：93%/u).first().waitFor();
  await page.getByLabel('业务问题').waitFor();
  const inquiry = answer.getByRole('button', { name: /问这个指标：本月交付及时率：93%/u });
  const original = await inquiry.boundingBox();
  await inquiry.click();
  const dialogue = page.getByRole('dialog', { name: '经营问数' });
  await dialogue.getByLabel('经营问题').waitFor();
  assert.equal((await inquiry.boundingBox()).y, original.y, '打开指标问答不能撑开原简报');
  const question = '请核对交付及时率本月的已发布观测，说明本期统计截至日期、统计对象以及能否查看原始记录。';
  await dialogue.getByLabel('经营问题').fill(question);
  await button('查看回答').click();
  await dialogue.getByText('本期交付及时率为 93%。').waitFor();
  await dialogue.getByLabel('继续追问').fill('依据是哪条记录？');
  await button('发送追问').click();
  await dialogue.getByText('本期读数来自交付及时率月报。').waitFor();
  const citation = dialogue.getByLabel('回答出处').last().getByRole('link', { name: '交付及时率月报' });
  const opened = page.waitForEvent('popup');
  await citation.click();
  const observation = await opened;
  await observation.getByRole('heading', { name: '交付及时率月报', exact: true }).waitFor();
  await observation.close();
  await dialogue.getByRole('button', { name: '关闭经营问数' }).click();
  assert.equal(await inquiry.evaluate(element => element === document.activeElement), true);
  const sources = answer.getByLabel('业务资料引用');
  if (!await sources.evaluate(element => element.open)) await sources.locator('summary').click();
  await sources.getByRole('button', { name: /交付及时率月报/u }).click();
  await page.getByRole('heading', { name: '交付及时率月报', exact: true }).waitFor();
  await button('经营问数').click();
  const actual = page.getByRole('region', { name: '本期指标' }).getByText('93%', { exact: true });
  await actual.waitFor();
  await page.getByLabel('经营问题').waitFor();
  assert.equal(await page.getByRole('region', { name: '问数对话' }).count(), 0);
  const history = page.getByRole('region', { name: '最近问数' });
  const savedQuestion = history.getByRole('button', { name: question, exact: true });
  await savedQuestion.waitFor();
  await history.locator('summary').click();
  assert.equal(await savedQuestion.isVisible(), false);
  await history.locator('summary').press('Enter');
  assert.equal(await savedQuestion.isVisible(), true);
  assert.equal(await savedQuestion.getAttribute('aria-pressed'), 'false');
  await history.getByRole('button', { name: '删除对话 · ' + question, exact: true }).waitFor();
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await savedQuestion.getAttribute('title'), question);
  assert.match(await savedQuestion.locator('time').textContent(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u);
  const layout = await savedQuestion.evaluate(element => {
    const row = element.closest('li');
    const title = element.querySelector('span');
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
  await page.goBack();
  await page.getByRole('heading', { name: '交付及时率月报', exact: true }).waitFor();
  await page.goBack();
  await page.getByLabel('业务问题').fill('本月各指标优先看什么？');
  await page.locator('.aw-composer button[type=submit]').click();
  await answer.getByText('先核对本月回访率 65% 和交付及时率 93% 各自的业务依据。').waitFor();
  await page.getByLabel('业务问题').fill('刚才第一个指标的出处是哪个？');
  await page.locator('.aw-composer button[type=submit]').click();
  await answer.getByText('回访率为 65%，对应回访观测。').waitFor();
  await answer.getByRole('button', { name: /回访观测/u }).waitFor();
  await button('返回指标观测').click();
  await toolbar.getByRole('heading', { name: '指标观测' }).waitFor();
  assert.deepEqual(errors, []);
});
