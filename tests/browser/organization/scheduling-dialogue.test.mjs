import { memoryIntentFixture } from '../../fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('人员匹配、资源排期和报价首次读取失败后可从原页面续办', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords });
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); await app.close(); });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  let page;
  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name });
  async function enter(role) {
    await page?.close();
    page = await returningUserPage(browser, app);
    await page.goto('http://127.0.0.1:' + app.server.address().port);
    await page.getByLabel('账号', { exact: true }).fill(role);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button('登录').click();
    await page.getByRole('heading', { name: '需求池' }).waitFor();
  }

  async function recover(endpoint, entry, retry, field) {
    const writeRequests = [];
    const track = request => { if (request.method() !== 'GET' && endpoint.test(request.url())) writeRequests.push(request); };
    page.on('request', track);
    try {
      await page.route(endpoint, route => route.abort(), { times: 1 });
      await page.locator('.management-toolbar').getByRole('button', { name: entry, exact: true }).click();
      await button(retry).waitFor();
      const routeBefore = page.url();
      await button(retry).click();
      await page.getByRole('combobox', { name: field }).waitFor();
      assert.equal(page.url(), routeBefore);
      assert.equal(await button(retry).count(), 0);
      assert.equal(writeRequests.length, 0);
    } finally { page.off('request', track); }
  }

  await enter('manager');
  await button('工作填报').click();
  await tab(/^工作安排/u).click();
  await recover(/\/api\/staffing-match(?:\?|$)/u, '匹配人员与排期', '重新读取任务', '任务');
  await openSidebarItem(page, '组织与资源', '资源采购');
  await tab(/^设备与环境/u).click();
  await recover(/\/api\/resource-scheduling(?:\?|$)/u, '核对可用时段', '重新读取预约资料', '预约资源');
  await enter('admin');
  await openSidebarItem(page, '经营管理', '客户经营');
  await tab(/^报价/u).click();
  await recover(/\/api\/quote-preparation(?:\?|$)/u, '准备报价', '重新读取报价资料', '关联商机');
});

test('任务及设备的对话可连续查证并带入原确认表，成员只能核对本人周投入', { timeout: 65_000 }, async t => {
  const date = '2026-11-10', next = '2026-11-11', taskId = 'TASK-032';
  let resourceId, bookingId;
  function seed() {
    const records = seedRecords(), first = type => records.find(row => row.type === type);
    Object.assign(records.find(row => row.id === taskId).data, { plannedStart: date, plannedEnd: date, effortValue: 4, effortUnit: 'person-hour' });
    const equipment = first('Equipment'), booking = first('ResourceAllocation'), calibration = first('CalibrationRecord');
    resourceId = equipment.id; bookingId = booking.id;
    Object.assign(equipment.data, { nameZh: '信号调试仪', ownedBy: 'PERSON-MANAGER' });
    const state = structuredClone(records.find(row => row.id === 'STATUS-ACTIVE'));
    state.id = state.data.entityId = 'BOOKED'; state.data.nameZh = '已分配'; records.push(state);
    Object.assign(booking.data, { allocatedResource: resourceId, allocatedTo: taskId, effectiveFrom: date, effectiveTo: next,
      quantity: 1, unitCode: '台', currentStatus: 'BOOKED', ownedBy: 'PERSON-MANAGER' });
    Object.assign(calibration.data, { calibrationOf: resourceId, ownedBy: 'PERSON-MANAGER', effectiveFrom: '2026-11-01', effectiveTo: '2026-11-12' });
    return records;
  }
  const run = async ({ input, tools }) => {
    const read = (name, args) => tools.find(tool => tool.name === name).execute(args);
    if (input.问题 === '这项任务适合安排谁？为什么？') {
      assert.equal(input.当前业务记录, taskId);
      const match = await read('read_staffing_match', { taskId });
      const candidate = match.candidates.rows.find(item => item.person.id === 'PERSON-CHEN');
      assert.ok(candidate); assert.equal(match.hours, 4);
      return { value: { message: candidate.person.title + '可供核对，计划四人时。', itemIds: [candidate.person.id], linkIds: [] } };
    }
    if (input.问题 === '他那周的投入呢？') {
      const personId = input.对话.at(-1).itemIds[0];
      const week = await read('read_person_week', { personId, date });
      assert.ok(week.entries.rows.some(entry => entry.hours === 6.5));
      return { value: { message: '已登记六点五人时的日报，可核对逐条记录。', itemIds: [week.entries.rows[0].id] } };
    }
    if (input.问题 === '核对个人投入') {
      assert.equal(tools.some(tool => tool.name === 'read_staffing_match' || tool.name === 'read_resource_schedule'), false);
      const week = await read('read_person_week', { date }), other = await read('read_person_week', { personId: 'PERSON-LI', date });
      assert.equal(week.person.id, 'PERSON-CHEN'); assert.match(other.error, /只能查询本人/);
      return { value: { message: '已核对本人日报。', itemIds: week.entries.rows.map(row => row.id) } };
    }
    assert.equal(input.当前业务记录, resourceId);
    if (input.问题 === '这台设备十号的占用呢？') {
      const facts = await read('read_resource_schedule', { resourceId, start: date, end: date });
      assert.equal(facts.bookings.rows[0].id, bookingId); assert.equal(facts.calibrationConflict, false);
      assert.equal(facts.canConfirm, undefined); assert.match(facts.needed, /容量/);
      return { value: { message: '十号已有一台预约，需核对申请量及总容量。', itemIds: [bookingId] } };
    }
    assert.match(input.对话.at(-1).message, /已有一台预约/);
    const result = await read('read_resource_schedule', { resourceId, allocatedTo: taskId, start: next, end: next, quantity: 1, capacity: 1, unitCode: '台' });
    assert.equal(result.canConfirm, true); assert.equal(result.slots.rows[0].remaining, 1);
    return { value: { message: '十一号可预约一台。', linkIds: result.linkIds } };
  };
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed, workbenchRuntimeOptions: { intentRun: memoryIntentFixture, run } });
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); await app.close(); });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function login(user) {
    const page = await returningUserPage(browser, app); page.setDefaultTimeout(8000);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(user); await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('heading', { name: '需求池', exact: true }).waitFor(); return page;
  }
  const manager = await login('manager'), button = name => manager.getByRole('button', { name, exact: true });
  const ask = async (page, message) => {
    const input = page.getByRole('textbox', { name: '向工作助手提问' });
    await input.fill(message); await input.press('Enter');
  };
  const histories = [];
  async function restoreForFollowUp(contextId, question) {
    const [initial] = app.store.threads('manager', 'workbench', contextId);
    assert.ok(initial);
    histories.push({ id: initial.id, contextId, question });
    await manager.reload();
    const history = manager.getByRole('list', { name: '历史对话', exact: true });
    const saved = history.getByText(question, { exact: true });
    await saved.waitFor();
    assert.equal(await history.locator('[aria-current="true"]').count(), 0);
    await saved.click();
    assert.equal(await manager.getByRole('log').getByText(question, { exact: true }).count(), 1);
  }
  await openSidebarItem(manager, '研发交付', '项目管理'); await manager.getByRole('tab', { name: /^任务/u }).click();
  const row = manager.getByRole('row').filter({ hasText: '修复跨版本证据筛选' });
  await row.getByRole('button', { name: '询问任务排期' }).click();
  await button('这项任务适合安排谁？为什么？').click();
  await manager.getByText(/可供核对，计划四人时/).waitFor();
  await restoreForFollowUp(taskId, '这项任务适合安排谁？为什么？');
  await ask(manager, '他那周的投入呢？');
  await manager.getByText('已登记六点五人时的日报，可核对逐条记录。').waitFor();
  await button('核对并安排人员').click();
  assert.equal(await manager.getByLabel('计划投入（人时）').inputValue(), '4');
  await button('匹配人员').click();
  await manager.getByRole('radio', { name: /^安排 陈昱/ }).check();
  await manager.getByLabel('确认意见').fill('已核对工作安排');
  const confirmed = manager.waitForResponse(response => response.url().endsWith('/api/staffing-match/confirm'));
  await button('确认人员安排').click();
  const receipt = await confirmed; assert.equal(receipt.status(), 200, await receipt.text());
  await button('查看已确认的工作安排').click();
  await manager.waitForURL(url => decodeURIComponent(url.hash).includes('record/WorkAllocation-'));

  await openSidebarItem(manager, '组织与资源', '资源采购'); await manager.getByRole('tab', { name: /^设备与环境/u }).click();
  await manager.getByRole('row').filter({ hasText: '信号调试仪' }).getByRole('button', { name: '询问预约时段' }).click();
  await ask(manager, '这台设备十号的占用呢？'); await manager.getByText(/十号已有一台预约/).waitFor();
  await restoreForFollowUp(resourceId, '这台设备十号的占用呢？');
  await ask(manager, '改十一号，修复跨版本证据筛选用一台，容量一台。');
  await manager.getByRole('log').getByText('十一号可预约一台。', { exact: true }).waitFor();
  await manager.locator('.workbench-assistant').last().getByRole('button', { name: '核对并预约资源' }).click();
  assert.equal(await manager.getByLabel('开始日期').inputValue(), next);
  assert.equal(await manager.getByLabel('使用人员或工作').inputValue(), taskId);
  const endDate = manager.getByLabel('结束日期', { exact: true });
  const resource = await manager.getByLabel('预约资源').inputValue();
  await endDate.fill('2000-01-01');
  await button('核对可用时段').click();
  await manager.getByRole('alert').filter({ hasText: '结束日期不能早于' }).waitFor();
  assert.equal(await endDate.getAttribute('aria-invalid'), 'true');
  assert.ok(await endDate.evaluate(field => field === document.activeElement));
  await endDate.fill(next);
  assert.equal(await manager.getByLabel('预约资源').inputValue(), resource);
  assert.equal(await manager.getByLabel('使用人员或工作').inputValue(), taskId);
  await manager.setViewportSize({ width: 390, height: 667 });
  for (const [name, value] of [['申请数量', ''], ['申请数量', '0'], ['数量单位', ' '], ['确认容量', ''], ['确认容量', '-1']]) {
    const field = manager.getByLabel(name, { exact: true });
    const original = await field.inputValue();
    await field.fill(value);
    await button('核对可用时段').click();
    const message = manager.getByRole('alert').filter({ hasText: name });
    await message.waitFor();
    await field.and(manager.locator(':focus')).waitFor();
    assert.equal(await field.getAttribute('aria-describedby'), await message.getAttribute('id'));
    assert.ok(await message.evaluate(el => el.getBoundingClientRect().top >= document.querySelector('.topbar').getBoundingClientRect().bottom
      && el.getBoundingClientRect().bottom <= innerHeight));
    await field.fill(original);
  }
  const capacity = manager.getByLabel('确认容量', { exact: true });
  await capacity.fill('0');
  await button('核对可用时段').click();
  await manager.getByRole('region', { name: '预约核对结果' }).getByText(/确认容量 0 台/u).waitFor();
  await capacity.fill('1');
  await manager.setViewportSize({ width: 1280, height: 720 });
  await button('核对可用时段').click(); await manager.getByLabel('确认意见').fill('已核对使用方和校准期');
  await button('确认资源预约').click(); await button('查看资源预约').click();
  await manager.waitForURL(url => decodeURIComponent(url.hash).includes('record/ResourceAllocation-'));
  const reopened = await login('manager');
  reopened.on('dialog', dialog => dialog.accept());
  for (const { id, contextId, question } of histories) {
    assert.equal(app.store.thread('manager', id).messages.length, 4);
    await reopened.goto(origin + '/#' + encodeURIComponent('record/' + contextId));
    await reopened.getByRole('button', { name: contextId === taskId ? '询问任务排期' : '询问预约时段', exact: true }).click();
    const history = reopened.getByRole('list', { name: '历史对话' });
    await history.getByText(question, { exact: true }).click();
    const deleted = reopened.waitForResponse(r => r.request().method() === 'DELETE' && r.url().endsWith('/assistant/history/' + id));
    await history.getByRole('button', { name: '删除对话 · ' + question, exact: true }).click();
    assert.equal((await deleted).status(), 200);
    await reopened.reload();
    await reopened.getByText('暂无历史对话', { exact: true }).waitFor();
    assert.equal(app.store.thread('manager', id), null);
  }
  const member = await login('member');
  await member.getByRole('button', { name: '我的工作台', exact: true }).click(); await ask(member, '核对个人投入');
  await member.getByRole('log').getByText('已核对本人日报。').waitFor();
});
