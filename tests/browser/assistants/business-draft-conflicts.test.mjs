import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const timeout = 60_000;

async function start(t, options = {}, account = 'manager') {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password, seed: seedRecords, ...options });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(10_000);
  const page = await returningUserPage(context, app);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await field(page, '账号').fill(account);
  await field(page, '密码').fill(password);
  await button(page, '登录').click();
  await page.getByRole('navigation', { name: '主导航' }).waitFor();
  return { page, context, app };
}

test('周报旧稿在刷新、切周和继续编辑后仍需核对，旧格式正文可找回', { timeout }, async t => {
  const { page, context, app } = await start(t);
  const body = p => p.getByRole('textbox', { name: /^周报正文/u });
  const save = p => button(p, '保存项目周报');
  const write = async (p, text) => {
    await body(p).fill(text);
    await save(p).click();
    await p.getByRole('status').filter({ hasText: '项目周报已保存' }).waitFor();
  };
  await button(page, '项目管理').click();
  await button(page, '研发协同平台升级项目').click();
  await button(page, '整理项目周报').click();
  await write(page, '本周联调完成，等待验收。');
  const other = await returningUserPage(context, app);
  await other.goto(page.url());
  await body(other).fill('预计本周发布。');
  await write(page, '验收未通过，周五补测。');
  await save(other).click();
  await other.getByRole('alert').filter({ hasText: '周报依据已更新' }).waitFor();
  await other.reload();
  assert.equal(await body(other).inputValue(), '预计本周发布。');
  assert.equal(await other.getByRole('textbox', { name: /^最新已保存周报/u }).inputValue(), '验收未通过，周五补测。');
  assert.ok(await save(other).isDisabled());
  const date = field(other, '工作周');
  const current = await date.inputValue();
  await date.fill('2024-04-15');
  await other.getByRole('heading', { name: /2024-04-15/u }).waitFor();
  await date.fill(current);
  await body(other).fill('本周暂停发布，周五补测。');
  assert.ok(await save(other).isDisabled());
  await other.reload();
  assert.ok(await save(other).isDisabled());
  await button(other, '已核对，保留我的修改').click();
  await save(other).click();
  await other.getByText('项目周报已保存', { exact: true }).waitFor();
  await page.reload();
  assert.equal(await body(page).inputValue(), '本周暂停发布，周五补测。');
  await page.evaluate(week => {
    sessionStorage.setItem(JSON.stringify(['project-weekly-report', 'manager', 'PRJ-A', week]), JSON.stringify('旧版草稿'));
  }, current);
  await page.reload();
  assert.equal(await body(page).inputValue(), '旧版草稿');
  assert.ok(await save(page).isDisabled());
  await button(page, '采用最新已保存周报').click();
  assert.equal(await body(page).inputValue(), '本周暂停发布，周五补测。');
});

test('核对计划引用后按项目和对话恢复编辑，确认保存后只展示回执', { timeout }, async t => {
  const run = async ({ tools }) => {
    await tools.find(tool => tool.name === 'read_project_source').execute({});
    return { value: { reply: '按两批安排复核。', plan: { tasks: [
      { key: 'first', title: '复核第一批巡检', evidence: [{ sourceId: 'TASK-033', quote: '负责人：李晨' }] },
      { key: 'second', title: '复核第二批巡检', dependsOn: ['first'] },
    ], milestones: [] } } };
  };
  const { page } = await start(t, { projectPlanningRuntimeOptions: { run } });
  const enter = async () => {
    await button(page, '项目管理').click();
    await button(page.locator('tr[data-record-id="PRJ-A"]'), '按目标拆解任务').click();
  };
  await enter();
  await field(page, '给项目计划助手的消息').fill('月底前复核两批巡检资料');
  await button(page, '发送').click();
  const title = field(page, '任务名称').first();
  const criteria = page.getByRole('textbox', { name: /^完成标准/u }).first();
  await title.fill('复核两地存档');
  await criteria.fill('交接单核对一致');
  await page.getByText('查看计划引用', { exact: true }).first().click();
  await page.getByRole('link', { name: '完成历史修订回归验证' }).click();
  await page.getByRole('heading', { name: '完成历史修订回归验证' }).waitFor();
  await page.goBack();
  assert.equal(await title.inputValue(), '复核两地存档');
  assert.equal(await criteria.inputValue(), '交接单核对一致');
  await enter();
  const history = page.getByRole('button', { name: /^月底前复核两批巡检资料/u });
  await history.waitFor();
  assert.equal(await title.count(), 0);
  await history.click();
  assert.equal(await title.inputValue(), '复核两地存档');
  await button(page, '确认并保存项目计划').click();
  const receipt = page.getByRole('heading', { name: '已保存项目计划' });
  await receipt.waitFor();
  await enter();
  await history.click();
  await receipt.waitFor();
  assert.equal(await title.count(), 0);
});

test('从报价列表分别填写两份报价，商机入口能找回，保存只清除本份', { timeout }, async t => {
  const seed = () => {
    const rows = seedRecords();
    const original = rows.find(item => item.id === 'REC-OPPORTUNITY-001');
    original.data.hasCustomer = ['ORG-HUASU'];
    rows.push({ ...original, id: 'OPP-SECOND', data: { ...original.data, entityId: 'OPP-SECOND', nameZh: '异地巡检' } });
    return rows;
  };
  const { page } = await start(t, { seed }, 'admin');
  const open = async () => {
    await openSidebarItem(page, '经营管理', '客户经营');
    await page.getByRole('tab', { name: /^报价/u }).click();
    await button(page.locator('.management-toolbar'), '准备报价').click();
  };
  const choice = page.getByRole('combobox', { name: '关联商机' });
  const title = field(page, '报价标题');
  const description = page.getByRole('textbox', { name: /^报价说明/u });
  const choose = async id => {
    await choice.selectOption(id);
    await title.waitFor();
  };
  await open();
  await choose('REC-OPPORTUNITY-001');
  await title.fill('巡检报价甲');
  await description.fill('本地巡检');
  await choose('OPP-SECOND');
  await title.fill('巡检报价乙');
  await description.fill('异地巡检');
  await choose('REC-OPPORTUNITY-001');
  assert.equal(await title.inputValue(), '巡检报价甲');
  assert.equal(await description.inputValue(), '本地巡检');
  await openSidebarItem(page, '经营管理', '客户经营');
  await page.getByRole('tab', { name: /^商机/u }).click();
  await button(page.locator('tr[data-record-id="REC-OPPORTUNITY-001"]'), '准备报价').click();
  assert.equal(await title.inputValue(), '巡检报价甲');
  await field(page, '有效截止日').fill(await field(page, '生效日期').inputValue());
  await page.getByRole('combobox', { name: '报价标的' }).selectOption('PRODUCT-RD');
  await field(page, '报价数量').fill('2');
  await field(page, '计量单位').fill('套');
  await field(page, '报价单价').fill('120');
  await field(page, '币种').fill('CNY');
  await page.getByRole('combobox', { name: '税口径' }).selectOption('含税');
  await field(page, '金额依据说明').fill('按两套核算');
  await button(page, '确认并保存报价草稿').click();
  await page.getByRole('heading', { name: '巡检报价甲', exact: true }).waitFor();
  await open();
  await choose('OPP-SECOND');
  assert.equal(await title.inputValue(), '巡检报价乙');
  assert.equal(await description.inputValue(), '异地巡检');
  await choose('REC-OPPORTUNITY-001');
  assert.notEqual(await title.inputValue(), '巡检报价甲');
  assert.equal(await description.inputValue(), '');
});

test('评估更新、详情变更、进入评审三种冲突分别引导，核对后仍校验当前版本', { timeout }, async t => {
  const { page, app } = await start(t);
  const time = new Date().toISOString();
  const item = { id: randomUUID(), title: '按月汇总巡检记录', description: '每月统计巡检记录', acceptanceCriteria: '与原始记录一致', evidence: [] };
  const thread = { id: randomUUID(), kind: 'requirement-analysis', title: '巡检记录汇总', createdAt: time, updatedAt: time, materials: [],
    messages: [{ id: randomUUID(), role: 'user', content: item.description, createdAt: time }], analysis: { requirements: [item] } };
  app.store.saveThread('manager', thread);
  await button(page, '开始分析新需求').click();
  await page.getByRole('button', { name: /^巡检记录汇总/u }).click();
  const edit = button(page, '修改并确认');
  const dialog = page.getByRole('dialog');
  const title = field(dialog, '需求名称');
  const save = button(dialog, '确认并更新需求');
  const submit = async (btn, status) => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/requirement-analysis/confirm'));
    await btn.click();
    const res = await response;
    assert.equal(res.status(), status, await res.text());
    if (status === 409) {
      const alert = dialog.getByRole('alert');
      await alert.waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'alert');
      assert.ok((await alert.boundingBox()).y < page.viewportSize().height);
      assert.ok(await save.isDisabled());
    } else await dialog.waitFor({ state: 'hidden' });
    return res.json();
  };
  await edit.click();
  const { recordId } = await submit(button(dialog, '确认并保存到需求池'), 201);
  await button(page, '查看需求').click();
  await button(page, '编辑需求').click();
  await dialog.locator('#field-nameZh').fill('按项目统计巡检');
  await button(dialog, '保存需求').click();
  await page.getByRole('heading', { name: '按项目统计巡检', exact: true }).waitFor();
  await page.goBack();
  await edit.click();
  await title.fill('按工区统计巡检');
  assert.equal((await submit(save, 409)).details.conflict, 'record');
  assert.equal(await button(dialog, '查看最新评估').count(), 0);
  await button(dialog, '核对需求详情').click();
  await page.getByRole('heading', { name: '按项目统计巡检', exact: true }).waitFor();
  await page.goBack();
  await edit.click();
  assert.equal(await title.inputValue(), '按工区统计巡检');
  const checked = field(dialog, '已核对最新内容，按下方表单保存');
  await checked.check();
  const change = patch => {
    const record = app.store.records().find(row => row.id === recordId);
    app.store.save([{ ...record, version: record.version + 1, data: { ...record.data, ...patch } }]);
  };
  change({ acceptanceCriteria: '按原始巡检单抽样核对' });
  assert.equal((await submit(save, 409)).details.conflict, 'record');
  assert.ok(!await checked.isChecked());
  await button(dialog, '采用最新验收条件').click();
  await checked.check();
  await submit(save, 200);
  const saved = app.store.records().find(row => row.id === recordId);
  assert.equal(saved.data.nameZh, '按工区统计巡检');
  assert.equal(saved.data.acceptanceCriteria, '按原始巡检单抽样核对');
  await edit.click();
  await title.fill('再补充月份选择');
  app.store.saveThread('manager', { ...app.store.thread('manager', thread.id), updatedAt: new Date().toISOString() });
  assert.equal((await submit(save, 409)).details.conflict, 'analysis');
  await button(dialog, '查看最新评估').click();
  await edit.click();
  assert.equal(await title.inputValue(), '再补充月份选择');
  await checked.check();
  change({ currentStatus: 'STATUS-REVIEW', nameZh: '按站点统计巡检' });
  assert.equal((await submit(save, 409)).details.conflict, 'review');
  const pending = Promise.withResolvers();
  await page.route('**/api/state?**', route => pending.resolve(route), { times: 1 });
  await button(dialog, '打开需求办理变更').click();
  const request = await pending.promise;
  await button(dialog, '关闭编辑').click();
  const delivered = page.waitForEvent('requestfinished', r => r === request.request());
  await request.continue();
  await delivered;
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.ok(await edit.isVisible(), '已关闭核对弹窗，迟到的刷新不应跳转');
  await edit.click();
  await button(dialog, '打开需求办理变更').click();
  await page.getByRole('tab', { name: '业务信息' }).waitFor();
  assert.equal(await page.locator('.page-heading h1').innerText(), '按站点统计巡检');
});
