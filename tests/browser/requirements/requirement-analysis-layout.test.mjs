import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('同一历史会话续问后更新当前技能版本，目录暂不可读时保留上次结果', { timeout: 35_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password,
    skillHub: { url: 'http://127.0.0.1:1', namespace: 'delivery', readToken: 'test-reader',
      serviceAccounts: { maintainer: { username: 'maintenance', password: 'fixture' }, reviewer: { username: 'reviewer', password: 'fixture' } } } });
  const skill = { id: 14, namespace: 'delivery', slug: 'check', displayName: '验收核对' };
  const first = { id: randomUUID(), title: '巡检用例核对', kind: 'requirement-analysis', updatedAt: new Date().toISOString(),
    selectedSkill: '14/delivery/check', messages: [{ id: randomUUID(), role: 'assistant', content: '已核对第一版。' }], materials: [] };
  const second = { ...first, id: randomUUID(), title: '交付用例核对' };
  for (const thread of [first, second]) app.store.saveThread('manager', thread);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); await app.close(); });
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(5_000);
  let version = '1.0.0';
  await page.route('**/api/skill-center?*', route => route.fulfill({ json: {
    skills: version ? [{ ...skill, version }] : [], ...(!version && { issue: '办理方法暂时不可用' }) } }));
  await page.route('**/api/skill-center/selection?*', route => version
    ? route.fulfill({ json: { skill: { ...skill, version } } })
    : route.fulfill({ status: 503, json: { error: '办理方法暂时不可用' } }));
  await page.route('**/api/requirement-analysis/chat', route => {
    const { threadId, skill: selected, skillMode, message } = route.request().postDataJSON();
    assert.deepEqual([threadId, selected, skillMode], [first.id, first.selectedSkill, 'manual']);
    const thread = { ...first, messages: [...first.messages, { id: randomUUID(), role: 'user', content: message },
      { id: randomUUID(), role: 'assistant', content: '已核对修订版。' }] };
    return route.fulfill({ contentType: 'text/event-stream', body: 'event: result\ndata: ' + JSON.stringify({ value: { thread } }) + '\n\n' });
  });
  await page.goto('http://127.0.0.1:' + app.server.address().port + '/#analysis/' + first.id);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  const picker = page.getByRole('combobox', { name: '办理方法' });
  const visibleVersion = value => picker.getByRole('option', { name: '验收核对 · ' + value }).waitFor({ state: 'attached' });
  await visibleVersion('1.0.0');
  assert.equal(await picker.inputValue(), '');
  const add = page.getByRole('button', { name: '添加资料或选择办理方法' });
  await add.click();
  const options = page.getByRole('group', {name:'添加', exact:true});
  await options.waitFor();
  const file = options.getByRole('button', {name:'上传资料'});
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), file.click()]);
  await chooser.setFiles({ name:'验收说明.txt', mimeType:'text/plain', buffer:Buffer.from('补充版本说明') });
  await page.getByRole('button', {name:'移除 验收说明.txt'}).click();
  await add.click();
  await options.getByRole('button', {name:'本轮不用技能'}).click();
  assert.equal(await picker.inputValue(), 'none');
  await add.press('Enter');
  await options.waitFor();
  await page.keyboard.press('Escape');
  await options.waitFor({state:'hidden'});
  assert.equal(await add.evaluate(el=>el===document.activeElement), true);
  await picker.selectOption(first.selectedSkill);
  version = '1.1.0';
  await page.getByRole('textbox', { name: '需求或追问' }).fill('请按新版核对验收清单。');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByText('已核对修订版。', { exact: true }).waitFor();
  await visibleVersion('1.1.0');
  assert.equal(await picker.inputValue(), '');
  version = '';
  await Promise.all([page.waitForResponse('**/api/skill-center?*'), page.getByRole('button', { name: /^交付用例核对/u }).click()]);
  await visibleVersion('1.1.0');
  await page.getByRole('button', { name: '重新读取办理方法' }).waitFor();
  await page.getByRole('textbox', { name: '需求或追问' }).fill('接着核对交付清单。');
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isEnabled(), true);
  await picker.selectOption(second.selectedSkill);
  await page.getByRole('button', { name: '发送', exact: true }).and(page.locator('button:disabled')).waitFor();
  version = '1.2.0';
  await page.getByRole('button', { name: /^巡检用例核对/u }).click();
  await visibleVersion('1.2.0');
});

test('需求池进入空白分析，长历史独立于对话，电脑与手机均可切换并找回草稿', { timeout: 50_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  const title = n => '巡检设备与工单协作需求 ' + n;
  const question = n => '请核对巡检到期时间 ' + n;
  const summary = n => '设备台账需核对的范围 ' + n;
  for (let n = 1; n <= 36; n++) {
    app.store.saveThread('manager', {
      id: randomUUID(), kind: 'requirement-analysis', title: title(n), updatedAt: new Date(Date.UTC(2026, 10, 23, 1, n)).toISOString(),
      messages: [{ id: randomUUID(), role: 'user', content: question(n) }], materials: [],
      analysis: { summary: summary(n), requirements: [] },
    });
  }
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await browser.close(); await app.close(); });
  const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(8_000);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '开始分析新需求' }).click();

  const chat = page.getByRole('region', { name: '需求分析对话' });
  const log = chat.getByRole('log', { name: '对话消息' });
  const questionBox = chat.getByRole('textbox', { name: '需求或追问' });
  const send = chat.getByRole('button', { name: '发送', exact: true });
  const upload = chat.getByRole('button', { name: '上传资料' });
  assert.equal(await send.innerText(), '');
  assert.equal(await upload.innerText(), '');
  assert.equal(await send.isDisabled(), true);
  assert.equal(await upload.getAttribute('type'), 'button');
  const assessment = page.getByRole('region', { name: '当前评估' });
  const history = page.getByRole('list', { name: /历史对话/ });
  const toggle = page.locator('summary').filter({ hasText: /历史对话/ });
  const details = toggle.locator('..');
  await history.waitFor();
  assert.equal(await details.evaluate(element => element.open), true);
  assert.equal(await history.locator('[aria-current="true"]').count(), 0);
  await log.getByText('客户想做什么？', { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '');
  assert.equal(await chat.getByRole('list', { name: /历史对话/ }).count(), 0);

  for (const [width, height] of [[1366, 768], [1280, 650], [881, 660]]) {
    await page.setViewportSize({ width, height });
    const panel = await chat.boundingBox(), messages = await log.boundingBox();
    const list = await history.boundingBox(), review = await assessment.boundingBox();
    const submit = await send.boundingBox(), input = await questionBox.boundingBox();
    assert.ok(list.x + list.width <= panel.x, '历史在对话左侧');
    assert.ok(list.y + list.height <= panel.y + panel.height, '长历史在左栏内滚动');
    assert.ok(width === 881 ? review.y >= panel.y + panel.height : review.x >= panel.x + panel.width - 1);
    assert.ok(await chat.locator('form').evaluate(node => node.scrollWidth <= node.clientWidth));
    assert.ok(messages.height >= panel.height * 0.4, '长历史展开后，对话正文仍占据主要空间');
    assert.ok(input.y >= 0 && submit.y + submit.height <= height, '输入和发送应完整位于桌面首屏');
    await toggle.click();
    const collapsed = await log.boundingBox();
    assert.ok(collapsed.width > messages.width + 120, '收起左栏后对话变宽');
    assert.ok(Math.abs((await assessment.boundingBox()).width - review.width) <= 1, '评估区不随历史收起而跳动');
    assert.ok(Math.abs(collapsed.height - messages.height) <= 1, '收起辅助区不会改变消息区高度');
    await toggle.click();
  }
  await page.setViewportSize({ width: 1280, height: 650 });
  await questionBox.fill('新需求草稿：保留巡检设备编号');
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  assert.equal(await questionBox.inputValue(), '新需求草稿：保留巡检设备编号');
  const openThread = n => history.getByRole('button', { name: new RegExp('^' + title(n) + '\\s') });
  await openThread(36).click();
  await log.getByText(question(36), { exact: true }).waitFor();
  await assessment.getByText(summary(36), { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '');
  await questionBox.fill('历史会话草稿：补充责任人');
  const before = await chat.boundingBox();
  const divider = page.getByRole('separator', { name: '调整对话与评估宽度' });
  const grip = await divider.boundingBox();
  const reviewWidth = (await assessment.boundingBox()).width;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 54, grip.y + 40, { steps: 5 });
  await page.mouse.up();
  assert.ok((await assessment.boundingBox()).width >= reviewWidth + 50);
  assert.ok((await chat.boundingBox()).width <= before.width - 50);
  await divider.press('ArrowRight');
  assert.ok((await chat.boundingBox()).width >= before.width - 40);
  await divider.press('Home');
  assert.equal((await chat.boundingBox()).width, 320);
  await divider.press('End');
  assert.equal((await assessment.boundingBox()).width, 300);
  await divider.dblclick();
  assert.ok(Math.abs((await chat.boundingBox()).width - before.width) <= 1);
  assert.ok((await assessment.boundingBox()).height >= before.height - 1);
  await toggle.press('Enter');
  assert.ok((await chat.boundingBox()).width > before.width + 120);
  assert.equal(await questionBox.inputValue(), '历史会话草稿：补充责任人');
  await toggle.press('Space');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await divider.count(), 0);
  const mobileChat = await chat.boundingBox(), mobileAssessment = await assessment.boundingBox(), mobileHistory = await history.boundingBox();
  assert.ok(mobileAssessment.y >= mobileChat.y + mobileChat.height - 1 && mobileHistory.y >= mobileAssessment.y + mobileAssessment.height - 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await log.getByText('客户想做什么？', { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '新需求草稿：保留巡检设备编号');
  await page.getByRole('button', { name: '更早对话', exact: true }).click();
  await openThread(1).click();
  await log.getByText(question(1), { exact: true }).waitFor();
  await assessment.getByText(summary(1), { exact: true }).waitFor();
  await openThread(36).focus();
  await openThread(36).press('Enter');
  await log.getByText(question(36), { exact: true }).waitFor();
  assert.equal(await questionBox.inputValue(), '历史会话草稿：补充责任人');
});
