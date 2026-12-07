import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('测试经办人从已批准修订发现遗漏情形、补写用例并回查原修订', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const criteria = '凭证看不清编号、缺编号或编号与工单登记不一致时均退回';
  const seed = () => {
    const records = seedRecords();
    records.find(record => record.id === 'REV-017-2').data.acceptanceCriteria = criteria;
    return records;
  };
  const run = async ({ assistantId, input }) => assistantId === 'test-design-review'
    ? { value: { answer: '已修改手工补写用例的预期结果。', sourceIds: ['REV-017-2'],
      changes: [{ id: input.facts.cases.find(item => item.title === '设备编号与工单不符').id, expected: '退回并记录不符的设备编号' }] } }
    : ({ value: { cases: [{
    title: '核对凭证资料', quote: criteria, steps: '上传模糊凭证\n上传缺少编号的凭证', expected: '退回并显示原因',
    coverage: [
      { scenarioId: 1, step: '上传模糊凭证', expected: '退回并显示原因' },
      { scenarioId: 2, step: '上传缺少编号的凭证', expected: '退回并显示原因' },
    ],
  }] } });
  const app = createApp({ filename: ':memory:', seed, initialPassword: password, testDesignRuntimeOptions: { run } });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByLabel('账号', { exact: true }).fill('member');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await button('测试质量').click();
  await page.getByRole('tab', { name: /^用例拟订/u }).click();
  await page.locator('[data-record-id="REV-017-2"]').getByRole('button', { name: '拟订测试用例', exact: true }).click();
  await button('拟订测试用例').click();
  const form = page.getByRole('form', { name: '验收用例草稿' });
  const summary = form.locator('summary');
  const gap = form.getByRole('listitem', { name: '编号与工单登记不一致时均退回' });
  await gap.getByText('待补', { exact: true }).waitFor();
  await summary.filter({ hasText: /\b1 项待补/u }).waitFor();
  const keptFocus = await gap.getByRole('button', { name: '补写用例', exact: true }).evaluate(button => {
    button.click();
    return new Promise(resolve => queueMicrotask(() => {
      const steps = document.querySelector('[data-case-id="scenario-3"] [name="steps"]');
      if (!steps) { resolve(false); return; }
      steps.focus();
      requestAnimationFrame(() => resolve(document.activeElement === steps));
    }));
  });
  assert.ok(keptFocus, '切换到操作步骤后，补写操作不得在下一帧抢回焦点');
  const supplement = form.locator('[data-case-id="scenario-3"]');
  await supplement.getByLabel('用例名称').fill('设备编号与工单不符');
  await supplement.getByLabel('操作步骤').fill('工单 SB-001 上传带 SB-002 的凭证');
  await supplement.getByLabel('预期结果').fill('退回并显示原因，实际关单日仍为空');
  await summary.filter({ hasText: /\b0 项待补/u }).waitFor();
  await supplement.getByRole('checkbox').uncheck();
  await summary.filter({ hasText: /\b1 项待补/u }).waitFor();
  await gap.getByRole('button', { name: '补写用例', exact: true }).click();
  await summary.click();
  await gap.getByText('工单 SB-001 上传带 SB-002 的凭证', { exact: true }).waitFor();
  await form.locator('article').first().getByRole('checkbox').uncheck();
  await summary.filter({ hasText: /\b2 项待补/u }).waitFor();
  await page.getByLabel('追问或修改要求').fill('只修改我手工补写那条用例的预期结果');
  await button('发送').click();
  await page.getByText('已修改手工补写用例的预期结果。', { exact: true }).waitFor();
  assert.equal(await form.locator('article').first().getByRole('checkbox').isChecked(), false);
  assert.equal(await form.locator('article').last().getByLabel('预期结果').inputValue(), '退回并记录不符的设备编号');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: async value => { document.body.dataset.copied = value; } } }));
  const lastReply = page.locator('article.aw-message-assistant').last();
  const expected = form.locator('article').last().getByLabel('预期结果');
  await expected.fill('尚未保存的改写');
  await lastReply.getByRole('button', { name: '复制回复' }).click();
  await lastReply.getByText('已复制', { exact: true }).waitFor();
  const copied = await page.locator('body').getAttribute('data-copied');
  for (const value of ['已修改手工补写用例的预期结果。', '设备编号与工单不符', '工单 SB-001 上传带 SB-002 的凭证', '退回并记录不符的设备编号']) assert.ok(copied.includes(value), value);
  assert.doesNotMatch(copied, /尚未保存的改写|确认并保存用例/u);
  await expected.fill('退回并记录不符的设备编号');
  await button('确认并保存用例').click();
  await button('设备编号与工单不符').click();
  await page.getByText('编号与工单登记不一致时均退回', { exact: false }).first().waitFor();
  assert.ok(app.store.records().find(item => item.data.nameZh === '设备编号与工单不符' && item.data.coversRequirement.includes('REV-017-2')));
});
