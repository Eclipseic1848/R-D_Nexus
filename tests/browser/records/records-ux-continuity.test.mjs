import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

async function workspace(t, run) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { viewport: { width: 1366, height: 840 } });
  page.setDefaultTimeout(8_000);
  const button = name => page.getByRole('button', { name, exact: true });
  const login = async name => {
    await page.getByLabel('账号', { exact: true }).fill(name);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button('登录').click();
  };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await run({ app, page, button, login, url: 'http://127.0.0.1:' + app.server.address().port });
  } catch (error) {
    t.diagnostic(JSON.stringify({ hash: new URL(page.url()).hash, errors, heading: await page.getByRole('heading').allTextContents() }));
    throw error;
  }
}

test('需求分析跨页恢复原话、附件与会话，并隔离另一次分析和不同岗位', { timeout: 45_000 }, t => workspace(t, async ({ app, page, button, login, url }) => {
  const history = randomUUID();
  app.store.saveThread('manager', {
    id: history, kind: 'requirement-analysis', title: '上一次客户分析', updatedAt: new Date().toISOString(), messages: [{ role: 'user', content: '请核对业务内容' }], materials: [],
  });
  await page.goto(url);
  await login('manager');
  const start = () => button('开始分析新需求').click();
  const input = page.getByLabel('需求或追问');
  const addFile = name => page.locator('.rna-composer input[type=file]').setInputFiles({
    name, mimeType: 'text/plain', buffer: Buffer.from('验收用附件内容', 'utf8'),
  });
  await start();
  const original = page.url();
  await input.fill('第一个客户的原话');
  await addFile('第一个客户.txt');
  await openSidebarItem(page, null, '工作填报');
  await page.getByRole('heading', { name: '工作填报', exact: true }).first().waitFor();
  await page.goBack();
  await page.getByRole('button', { name: '移除 第一个客户.txt' }).waitFor();
  assert.equal(await input.inputValue(), '第一个客户的原话');

  await page.getByRole('button', { name: /^上一次客户分析/u }).click();
  assert.equal(await input.inputValue(), '');
  await input.fill('给既有会话的追问');
  await addFile('追问依据.txt');
  await openSidebarItem(page, null, '工作填报');
  await page.goBack();
  await page.getByRole('button', { name: '移除 追问依据.txt' }).waitFor();
  await page.route('**/api/requirement-analysis/chat', route => route.fulfill({ status: 503, json: { error: '隔离记录发送目标' } }), { times: 1 });
  const sent = page.waitForRequest(req => req.url().endsWith('/api/requirement-analysis/chat'));
  await button('发送').click();
  const payload = (await sent).postDataJSON();
  assert.equal(payload.threadId, history);
  assert.equal(payload.message, '给既有会话的追问');
  assert.deepEqual(payload.materials.map(item => item.name), ['追问依据.txt']);

  await openSidebarItem(page, '研发交付', '需求管理');
  await start();
  assert.notEqual(page.url(), original);
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.getByLabel('待发送资料').count(), 0);
  await openSidebarItem(page, '我的账户', '退出登录');
  await login('member');
  await page.goto(original);
  await input.waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.getByLabel('待发送资料').count(), 0);
}));

test('采购多行复用资料，失败按标的重读，晚回执不会离开知识库', { timeout: 55_000 }, t => workspace(t, async ({ app, page, button, login, url }) => {
  const original = app.store.records().find(record => record.type === 'MaterialSpec');
  const ids = [original.id, 'UX-MATERIAL-2', 'UX-MATERIAL-3', 'UX-MATERIAL-4'];
  app.store.save(ids.slice(1).map((id, index) => ({ ...original, id, data: { ...original.data, entityId: id, nameZh: '验收物料 ' + index } })));
  await page.goto(url);
  await login('admin');
  await openSidebarItem(page, '组织与资源', '资源采购');
  await page.getByRole('tab', { name: /^采购申请与订单/u }).click();
  await page.locator('.management-toolbar').getByRole('button', { name: '准备采购申请', exact: true }).click();
  const reads = [];
  page.on('request', req => {
    const address = new URL(req.url());
    if (address.pathname === '/api/procurement-preparation/item') reads.push(address.searchParams.get('itemId'));
  });
  await page.route(`**/api/procurement-preparation/item?itemId=${ids[3]}`, route => route.fulfill({ status: 503, json: { error: '验收资料读取失败' } }), { times: 1 });
  const group = index => page.getByRole('group', { name: '明细 ' + (index + 1), exact: true });
  for (const [index, id] of ids.entries()) {
    if (index) await button('添加采购明细').click();
    await group(index).getByLabel('采购标的').selectOption(id);
    if (index === 3) await group(index).getByRole('alert').waitFor();
    else await group(index).getByRole('region', { name: '规格资料' }).waitFor();
  }
  assert.deepEqual(reads, ids);
  await group(3).getByRole('button', { name: '重新读取采购资料' }).click();
  await group(3).getByRole('region', { name: '规格资料' }).waitFor();
  await group(3).getByLabel('采购标的').selectOption(ids[0]);
  await group(3).getByRole('region', { name: '规格资料' }).waitFor();
  assert.deepEqual(reads, [...ids, ids[3]]);
  const title = '采购申请晚回执专项';
  await page.getByLabel('申请标题').fill(title);
  await page.getByLabel('采购用途').fill('核对已保存申请与当前页面');
  for (const index of ids.keys()) {
    const fields = group(index);
    await fields.getByLabel('采购数量').fill('1');
    await fields.getByLabel('计量单位').fill('台');
    await fields.getByLabel('币种').fill('CNY');
    await fields.getByLabel('预算单价').fill('100');
    await fields.getByLabel('金额依据说明').fill('隔离验收样例金额');
  }
  const reply = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route('**/api/procurement-preparation/save', async route => {
    const response = await route.fetch();
    reply.resolve(await response.json());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await button('确认并保存申请').click();
  const { record } = await reply.promise;
  assert.ok(record?.id);
  await openSidebarItem(page, '平台能力', '知识库');
  await page.getByRole('heading', { name: '知识库', exact: true }).first().waitFor();
  const refreshed = page.waitForResponse(response => response.url().includes('/api/state?'));
  release.resolve();
  await refreshed;
  await page.waitForLoadState('networkidle');
  assert.equal(decodeURIComponent(new URL(page.url()).hash), '#knowledge-library');
  await openSidebarItem(page, '组织与资源', '资源采购');
  await page.getByRole('tab', { name: /^采购申请与订单/u }).click();
  await page.locator(`tr[data-record-id="${record.id}"]`).getByRole('button', { name: title, exact: true }).waitFor();
  assert.equal(app.store.records().filter(item => item.type === 'ProcurementOrder' && item.data.nameZh === title).length, 1);
}));

test('执行结论与校准有效截止日在列表、详情和 CSV 一致', { timeout: 45_000 }, t => workspace(t, async ({ app, page, button, login, url }) => {
  const scenarios = [
    { group: '研发交付', module: '测试质量', tab: /^执行与结果/u, type: 'TestResult', field: 'resultCode', label: '执行结论',
      samples: [['PASS', '通过'], ['Fail', '未通过'], ['Blocked', '受阻'], ['NotRun', '未执行'], ['Legacy', 'Legacy']] },
    { group: '组织与资源', module: '资源采购', tab: /^资产与校准/u, type: 'CalibrationRecord', field: 'effectiveTo', label: '有效截止日',
      samples: [['2026-12-01', '2026-11-30'], ['2027-01-01', '2026-12-31'], [undefined, '未填写']] },
  ];
  for (const { type, field, samples } of scenarios) {
    const base = app.store.records().find(record => record.type === type);
    app.store.save(samples.map(([stored], index) => {
      const id = `UX-${type}-${index}`;
      return { ...base, id, data: { ...base.data, entityId: id, nameZh: id, [field]: stored } };
    }));
  }
  await page.goto(url);
  await login('admin');
  for (const { group, module, tab, type, label, samples } of scenarios) {
    await openSidebarItem(page, group, module);
    await page.getByRole('tab', { name: tab }).click();
    const list = page.locator('.management-table');
    const column = (await list.getByRole('columnheader').allTextContents()).indexOf(label);
    assert.ok(column >= 0, label);
    const [download] = await Promise.all([page.waitForEvent('download'), button('导出').click()]);
    const [header, ...lines] = (await readFile(await download.path(), 'utf8')).replace(/^\uFEFF/u, '').split('\r\n');
    const csvColumn = header.slice(1, -1).split('","').indexOf(label);
    assert.ok(csvColumn >= 0, label);
    for (const [index, [, expected]] of samples.entries()) {
      const id = `UX-${type}-${index}`;
      const row = list.locator(`tr[data-record-id="${id}"]`);
      assert.equal(await row.getByRole('cell').nth(column).innerText(), expected);
      assert.equal(lines.find(line => line.startsWith(`"${id}",`))?.slice(1, -1).split('","')[csvColumn], expected);
      await row.getByRole('button', { name: id, exact: true }).click();
      const detail = page.locator('.bd-field').filter({ has: page.getByText(label, { exact: true }) });
      assert.equal(await detail.locator('dd').innerText(), expected);
      await page.getByRole('button', { name: /^返回(执行与结果|资产与校准)/u }).click();
    }
  }
}));
