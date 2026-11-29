import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from './sidebar.mjs';
import { returningUserPage } from './returning-user.mjs';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';

test('报价冲突保留不同字段的填写，并逐项核对相同字段和删除的明细', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const quoteId = 'REC-QUOTE-001';
  const lineId = 'REC-QUOTE-LINE-001';
  const seed = () => {
    const records = seedRecords();
    records.find(record => record.id === 'REC-OPPORTUNITY-001').data.hasCustomer = ['ORG-HUASU'];
    const quote = records.find(record => record.id === quoteId);
    Object.assign(quote.data, { nameZh: '巡检项目报价', description: '按原范围交付', currentStatus: 'STATUS-DRAFT',
      forOpportunity: ['REC-OPPORTUNITY-001'], effectiveFrom: '2026-11-01', effectiveTo: '2026-12-01' });
    Object.assign(quote, { archived: false, frozen: false });
    const line = records.find(record => record.id === lineId);
    Object.assign(line.data, { quotedItem: 'PRODUCT-RD', unitPrice: 1200, taxBasis: '含税', description: '按设备单价计算' });
    records.push({ ...line, id: 'QUOTE-LINE-TRAINING',
      data: { ...line.data, entityId: 'QUOTE-LINE-TRAINING', nameZh: '交付培训', description: '按一次培训计算' } });
    return records;
  };
  const reviseQuote = async ({ input }) => {
    assert.match(input.修改意见, /只改维保/u);
    assert.match(input.原文, /交付范围以现场确认为准。\n维保期六个月。\n付款计划另议。/u);
    assert.ok(input.商机.title);
    return { value: { replacements: [{ original: '维保期六个月。', replacement: '维保期十二个月。' }] } };
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password, quotePreparationRuntimeOptions: { run: reviseQuote } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const context = await browser.newContext();
  const mine = await returningUserPage(context, app);
  const colleague = await returningUserPage(context, app);
  const root = 'http://127.0.0.1:' + app.server.address().port;
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const field = (page, name) => page.getByLabel(name, { exact: true }).first();
  const title = page => field(page, '报价标题');
  const description = page => page.getByRole('textbox', { name: /^报价说明/u });
  const note = page => page.getByRole('textbox', { name: /^金额依据说明/u }).nth(1);
  const submit = async (page, expected) => {
    const invalid = await page.locator('.qp-editor :is(input,select,textarea):invalid').evaluateAll(fields => fields.map(item => ({
      field: item.labels[0]?.querySelector('span')?.textContent, message: item.validationMessage,
    })));
    assert.deepEqual(invalid, []);
    const receipt = page.waitForResponse(response => response.url().endsWith('/api/quote-preparation/save'), { timeout: 5000 });
    await button(page, '确认并保存报价草稿').click();
    const result = await receipt;
    assert.equal(result.status(), expected, await result.text());
    if (expected === 200) await button(page, '调整报价草稿').first().waitFor();
  };
  const openDraft = async page => {
    await page.goto(root + '/#D08/quotes');
    await page.locator(`tr[data-record-id="${quoteId}"]`).getByRole('button', { name: '调整报价草稿', exact: true }).click();
    await title(page).waitFor();
  };
  await mine.goto(root);
  await field(mine, '账号').fill('admin');
  await field(mine, '密码').fill(password);
  await button(mine, '登录').click();
  await mine.getByRole('heading', { name: '需求池', exact: true }).waitFor();
  await openDraft(mine);
  await openDraft(colleague);
  await title(mine).fill('巡检及远程支持报价');
  await field(mine, '报价数量').fill('2');
  await openSidebarItem(mine, '研发交付', '产品管理');
  await openDraft(mine);
  assert.equal(await title(mine).inputValue(), '巡检及远程支持报价');
  assert.equal(await field(mine, '报价数量').inputValue(), '2');
  await description(colleague).fill('增加远程支持范围说明');
  await field(colleague, '报价单价').fill('1500');
  await submit(colleague, 200);
  await submit(mine, 409);
  const reload = () => button(mine, '重新读取报价资料');
  await reload().click();
  await button(mine, '确认并保存报价草稿').waitFor();
  assert.equal(await title(mine).inputValue(), '巡检及远程支持报价');
  assert.equal(await description(mine).inputValue(), '增加远程支持范围说明');
  assert.equal(await field(mine, '报价数量').inputValue(), '2');
  assert.equal(await field(mine, '报价单价').inputValue(), '1500');
  await submit(mine, 200);

  await openDraft(mine);
  await openDraft(colleague);
  await title(mine).fill('我的巡检报价');
  await note(mine).fill('包含现场培训');
  await title(colleague).fill('同事的巡检报价');
  await button(colleague, '移除明细 2').click();
  await submit(colleague, 200);
  await submit(mine, 409);
  await reload().click();
  const review = mine.getByRole('region', { name: '核对同事的更新' });
  await review.waitFor();
  assert.equal(await button(mine, '合并并继续填写').isEnabled(), false);
  await review.getByRole('radio', { name: '最新内容 · 同事的巡检报价' }).check();
  await review.getByRole('radio', { name: /我的填写 · .*包含现场培训/u }).check();
  await button(mine, '合并并继续填写').click();
  assert.equal(await title(mine).inputValue(), '同事的巡检报价');
  assert.equal(await note(mine).inputValue(), '包含现场培训');
  await submit(mine, 200);
  const records = app.store.records();
  assert.equal(records.find(record => record.id === quoteId).data.nameZh, '同事的巡检报价');
  assert.equal(records.find(record => record.id === 'QUOTE-LINE-TRAINING').deleted, true);
  assert.ok(records.some(record => record.type === 'QuoteLine' && !record.deleted && record.data.description === '包含现场培训'));
  await openDraft(mine);
  await description(mine).fill('交付范围以现场确认为准。\n维保期六个月。\n付款计划另议。');
  await field(mine, '修改意见').fill('只改维保，改为十二个月。');
  await button(mine, '按意见修改报价说明').click();
  await button(mine, '拟订报价说明').waitFor();
  assert.equal(await description(mine).inputValue(), '交付范围以现场确认为准。\n维保期十二个月。\n付款计划另议。');
  assert.equal(await field(mine, '报价数量').inputValue(), '2');
  assert.equal(await field(mine, '报价单价').inputValue(), '1500');
  await submit(mine, 200);
  assert.match(app.store.records().find(record => record.id === quoteId).data.description, /维保期十二个月/u);
});
