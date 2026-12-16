import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('问策从交付风险续谈到签约范围、人员安排和周会材料，引用可回到业务档案', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const row = (id, type, data) => ({ id, type, version: 1, data: { nameZh: id, belongsToOrg: 'ORG-RD', ...data } });
  const questions = ['哪些交付需要我协调？', '只看已签约的客户。', '调这位同事支援还是延期？会影响什么？', '把刚才的结论整理成周会材料。'];
  const answers = ['已签项目和拟签项目都要核对交付。', '已签范围只保留巡检项目。', '支援会影响原有巡检排期，延期要核对交付承诺。', '周会先核对已签项目的交付承诺和已有排期，再由负责人决定。'];
  const batches = ['WENCE-JOURNEY-BATCH', 'WENCE-JOURNEY-PENDING'];
  const pendingQuestion = '等我核对之后再更新周会材料。';
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  let retry = false;
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' }, seed: () => [
    ...seedRecords().map(item => item.id === 'ORG-RD' ? { ...item, data: { ...item.data, nameZh: '研发中心' } } : item),
    row('WENCE-JOURNEY-PROJECT', 'Project', { nameZh: '巡检交付联验' }),
    row(batches[0], 'DeliveryBatch', { nameZh: '交付联验已签批次', batchOf: 'WENCE-JOURNEY-PROJECT', isSynthetic: false }),
    row(batches[1], 'DeliveryBatch', { nameZh: '交付联验拟签批次' }),
    row('WENCE-JOURNEY-CUSTOMER', 'Organization', { nameZh: '联验已签客户' }),
    row('WENCE-JOURNEY-DRAFT-CUSTOMER', 'Organization', { nameZh: '联验拟签客户' }),
    row('WENCE-JOURNEY-ACTIVE', 'ControlledConcept', { nameZh: '已生效' }),
    row('WENCE-JOURNEY-CONTRACT', 'Contract', { hasCustomer: 'WENCE-JOURNEY-CUSTOMER', currentStatus: 'WENCE-JOURNEY-ACTIVE' }),
    row('WENCE-JOURNEY-DRAFT', 'Contract', { hasCustomer: 'WENCE-JOURNEY-DRAFT-CUSTOMER', currentStatus: 'STATUS-DRAFT' }),
    row('WENCE-JOURNEY-EMPLOYMENT', 'Employment', { assignmentAgent: 'PERSON-CHEN', employmentUnit: 'ORG-RD', effectiveFrom: '2026-01-01' }),
    row('WENCE-JOURNEY-PLAN', 'WorkAllocation', { workAssignee: 'PERSON-CHEN', workFor: 'WENCE-JOURNEY-PROJECT',
      plannedStart: '2026-11-25T01:00:00Z', plannedEnd: '2026-11-25T04:00:00Z' }),
  ], wenceRuntimeOptions: { run: async ({ input, tools }) => {
    if (input.问题 === pendingQuestion) {
      started.resolve();
      await finish.promise;
      return { value: { message: '已更新周会材料。', referenceIds: [] } };
    }
    const index = questions.indexOf(input.问题);
    assert.ok(index >= 0, input.问题);
    assert.equal(input.对话.length, index * 2);
    const call = (name, parameters) => tools.find(tool => tool.name === name).execute(parameters, { callId: name });
    let referenceIds;
    if (index === 0) {
      const result = await call('find_center_records', { type: 'DeliveryBatch', query: '交付联验' });
      assert.deepEqual(result.records.map(item => item.id).sort(), batches);
      const batch = await call('read_center_record', { id: batches[0] });
      assert.equal(Object.hasOwn(batch.fields, '是否合成示例'), false);
      referenceIds = batches;
    } else if (index === 1) {
      const { customers } = await call('read_customer_evidence', { signedOnly: true });
      assert.ok(customers.some(customer => customer.id === 'WENCE-JOURNEY-CUSTOMER'));
      assert.ok(!customers.some(customer => customer.id === 'WENCE-JOURNEY-DRAFT-CUSTOMER'));
      assert.ok(input.当前签约范围.some(customer => customer.id === 'WENCE-JOURNEY-CUSTOMER'));
      referenceIds = ['WENCE-JOURNEY-CONTRACT'];
    } else if (index === 2) {
      assert.equal(input.对话[2].message, questions[1]);
      const plan = await call('read_center_staffing', { personId: 'PERSON-CHEN', asOf: '2026-11-25', from: '2026-11-25', through: '2026-11-25' });
      assert.equal(plan.staffing.find(item => item.id === 'PERSON-CHEN').totalReservedTimedHours, 3);
      const detail = await call('read_center_record', { id: 'WENCE-JOURNEY-PROJECT' });
      assert.ok(detail.related.some(item => item.id === 'WENCE-JOURNEY-PLAN'));
      referenceIds = ['WENCE-JOURNEY-PLAN', detail.id];
    } else {
      assert.equal(input.对话.at(-1).message, answers[2]);
      if (!retry) {
        retry = true;
        throw Object.assign(new Error('本次读取失败，请重新发送'), { status: 503 });
      }
      assert.ok(input.对话[1].references.some(item => item.id === batches[0]));
      referenceIds = [batches[0], 'FORGED-RECORD'];
    }
    return { value: { message: answers[index], referenceIds } };
  } } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch();
  t.after(async () => { finish.resolve(); await browser.close(); await app.close(); });
  const original = app.store.records().map(({ id, version }) => [id, version]);
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function login(username) {
    const page = await returningUserPage(browser, app);
    page.setDefaultTimeout(8_000);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    return page;
  }
  const page = await login('admin');
  await openSidebarItem(page, '平台能力', '问策Agent');
  const field = page.getByRole('textbox', { name: '向问策Agent 提问' });
  const dialogue = page.getByRole('log', { name: '对话消息' });
  for (const [index, question] of questions.entries()) {
    await field.fill(question);
    await field.press('Enter');
    if (index === 3) {
      await page.getByRole('alert').filter({ hasText: '本次读取失败' }).waitFor();
      assert.equal(await field.inputValue(), question);
      await field.press('Enter');
    }
    await dialogue.getByText(answers[index], { exact: true }).waitFor();
  }
  assert.equal(await dialogue.locator('article').count(), 8);
  const link = page.url();
  const summary = dialogue.locator('article').last();
  assert.equal(await summary.getByRole('button', { name: '交付联验拟签批次', exact: true }).count(), 0);
  await summary.getByRole('button', { name: '交付联验已签批次', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: '交付联验已签批次' }).waitFor();
  const reopened = await login('admin');
  await reopened.goto(link);
  await reopened.getByRole('log').getByText(answers[3], { exact: true }).waitFor();
  await page.goto(link);
  await dialogue.getByText(answers[3], { exact: true }).waitFor();
  await field.fill(pendingQuestion);
  await field.press('Enter');
  await started.promise;
  const deleted = reopened.waitForResponse(response => response.request().method() === 'DELETE' && response.url().includes('/api/assistant/history/'));
  reopened.once('dialog', dialog => dialog.accept());
  await reopened.getByRole('button', { name: /^删除对话 · 哪些交付/u }).click();
  assert.equal((await deleted).status(), 200);
  await reopened.getByText('暂无历史对话', { exact: true }).waitFor();
  finish.resolve();
  await page.getByRole('alert').filter({ hasText: '对话已更新' }).waitFor();
  await reopened.goto(link);
  await reopened.getByRole('alert').filter({ hasText: '这段对话已删除或不可查看' }).waitFor();
  assert.deepEqual(app.store.records().map(({ id, version }) => [id, version]), original);
});
