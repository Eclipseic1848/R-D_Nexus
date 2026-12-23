import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ChatSession } from 'coremind-ai';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { parseAnalysisMaterial } from '../../../server/requirements/analysis-materials.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';

async function setup(t) {
  const model = t.mock.method(ChatSession.prototype, 'chat', () => assert.fail('仅导出不应调用模型'));
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password,
    skillHub: { url: 'http://127.0.0.1:1', namespace: 'delivery', readToken: 'test-reader' } });
  t.after(() => app.close());
  const id = randomUUID(), createdAt = '2026-11-23T03:30:00.000Z';
  const item = { id: randomUUID(), title: '导出巡检结果', acceptanceCriteria: '保留设备编号',
    missingInformation: '请核实签收人', evidence: [] };
  app.store.saveThread('manager', {
    id, kind: 'requirement-analysis', title: '巡检记录整理', updatedAt: createdAt,
    messages: [{ id: randomUUID(), role: 'user', content: '整理巡检记录', createdAt },
      { id: randomUUID(), role: 'assistant', content: '已核对验收条件。', createdAt,
        skillLoads: [{ id: 'skillhub-14-501', name: '验收核对', version: '1.0.0' }] }],
    materials: [], analysis: { summary: '**判断变化**　整理巡检结果。', requirements: [item] },
    savedItems: { [item.id]: { recordId: 'REQ-017', savedAt: createdAt } },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  const skill = { id: 14, namespace: 'delivery', slug: 'check', displayName: '验收核对', version: '2.0.0' };
  await page.route('**/api/skill-center?*', route => route.fulfill({ json: { skills: [skill] } }));
  await page.route('**/api/skill-center/selection?*', route => route.fulfill({ json: { skill } }));
  page.setDefaultTimeout(7_000);
  const button = name => page.getByRole('button', { name, exact: true });
  const openHistory = () => page.getByRole('list', { name: /历史对话/ }).getByRole('button', { name: /^巡检记录整理/ }).click();
  const chat = page.getByRole('log', { name: '对话消息' });
  const input = page.getByLabel('需求或追问');
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await button('开始分析新需求').click();
  await openHistory();
  const picker = page.getByRole('combobox', { name: '办理方法' });
  await picker.getByRole('option', { name: '验收核对 · 2.0.0' }).waitFor({ state: 'attached' });
  return { page, button, id, input, chat, picker, model, openHistory, store: app.store };
}

test('从当前评估导出 Word 和 Excel，不发送待发资料，重开原对话可再次下载', { timeout: 40_000 }, async t => {
  const { page, button, id, input, chat, picker, model, openHistory } = await setup(t);
  assert.equal(await page.locator('.rna-summary strong').textContent(), '判断变化');
  const draft = '请补充签收人。';
  await picker.selectOption({ label: '验收核对 · 2.0.0' });
  await input.fill(draft);
  await page.locator('.rna-composer input[type=file]').setInputFiles({
    name: '待核对.txt', mimeType: 'text/plain', buffer: Buffer.from('仅在下一轮上传'),
  });
  const path = '**/api/requirement-analysis/chat';
  await page.route(path, route => route.fulfill({ status: 503, json: { error: '暂时无法导出文件' } }), { times: 1 });
  await button('导出 Word').click();
  await page.getByRole('alert').filter({ hasText: '暂时无法导出文件' }).waitFor();
  assert.equal(await input.inputValue(), draft);
  const files = [];
  for (const [format, label, message, xml] of [
    ['docx', '导出 Word', '导出 Word 评估报告', 'word/document.xml'],
    ['xlsx', '导出 Excel', '导出 Excel 需求清单', 'xl/workbook.xml'],
  ]) {
    const [request, download] = await Promise.all([
      page.waitForRequest(path), page.waitForEvent('download'), button(label).click(),
    ]);
    assert.equal(request.headers().accept, 'text/event-stream');
    assert.deepEqual(request.postDataJSON(), { threadId: id, message, materials: [], exportFormats: [format], skillMode: 'none' });
    const name = download.suggestedFilename(), content = await readFile(await download.path());
    assert.ok(name.endsWith('.' + format));
    assert.ok(unzipSync(content)[xml]);
    const link = chat.getByRole('link').filter({ hasText: name });
    assert.match(await link.innerText(), /第 \d+ 版/u);
    await button('移除 待核对.txt').waitFor();
    assert.equal(await input.inputValue(), draft);
    assert.ok(await page.getByText('已保存到需求池', { exact: true }).isVisible());
    files.push({ name, content });
  }
  // 仅验证追问送出的草稿，不让浏览器测试触发模型。
  await page.route(path, route => route.fulfill({ status: 503, json: { error: '暂时无法处理追问' } }), { times: 1 });
  const [followUp] = await Promise.all([page.waitForRequest(path), button('发送').click()]);
  const body = followUp.postDataJSON();
  assert.equal(body.message, draft);
  assert.deepEqual([body.skillMode, body.skill], ['manual', '14/delivery/check']);
  assert.equal(body.exportFormats, undefined);
  assert.deepEqual(body.materials, [{ name: '待核对.txt', content: Buffer.from('仅在下一轮上传').toString('base64') }]);
  await page.getByRole('alert').filter({ hasText: '暂时无法处理追问' }).waitFor();
  await page.reload();
  await openHistory();
  const readSkills = chat.getByRole('list', { name: '本轮采用的办理方法' });
  await readSkills.getByText('验收核对 · 1.0.0', { exact: true }).waitFor();
  assert.equal(await readSkills.count(), 1);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route('**/artifacts/*', route => route.fulfill({ status: 404, json: { error: '找不到这份成果文件' } }), { times: 1 });
  await chat.getByRole('link').filter({ hasText: files[0].name }).click();
  await page.getByRole('alert').filter({ hasText: '找不到这份成果文件' }).waitFor();
  for (const { name, content } of files) {
    const link = chat.getByRole('link').filter({ hasText: name });
    const previewButton = chat.getByRole('button', { name: '预览 ' + name });
    await previewButton.click();
    const preview = page.getByRole('dialog', { name: '成果预览' });
    await preview.getByRole('region', { name: '文件内容' }).waitFor();
    if (name.endsWith('.docx')) await button('下一节').click();
    await preview.getByText(/保留设备编号/u).first().waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await previewButton.evaluate(node => node === document.activeElement), true);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    assert.deepEqual(await readFile(await download.path()), content);
  }
  assert.ok(await page.locator('.rna-workspace').evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.equal(await chat.evaluate(node => node.scrollWidth > node.clientWidth), false);
  assert.equal(model.mock.callCount(), 0);
});

test('更多格式保留草稿和评估，历史里可以翻看中文成果，下载与预览对应同一版', { timeout: 60_000 }, async t => {
  const { page, button, input, chat, model, openHistory } = await setup(t);
  await input.fill('继续核对未确认事项');
  const files = [];
  for (const format of ['pdf', 'pptx']) {
    await button('更多格式').click();
    const options = page.getByRole('dialog', { name: '导出当前评估' });
    await options.getByLabel('文件格式').selectOption(format);
    await options.getByLabel('内容模板').selectOption(format === 'pptx' ? 'brief' : 'full');
    const [request, download] = await Promise.all([page.waitForRequest('**/api/requirement-analysis/chat'),
      page.waitForEvent('download'), options.getByRole('button', { name: /生成并下载/u }).click()]);
    const body = request.postDataJSON();
    assert.deepEqual(body.exportFormats, [format]);
    assert.equal(body.exportTemplate, format === 'pptx' ? 'brief' : 'full');
    assert.deepEqual(body.materials, []);
    assert.equal(body.skillMode, 'none');
    assert.equal(await input.inputValue(), '继续核对未确认事项');
    const name = download.suggestedFilename();
    assert.ok(name.endsWith('-V1.' + format));
    files.push({ name, bytes: await readFile(await download.path()) });
  }
  await page.reload();
  await openHistory();
  await page.setViewportSize({ width: 360, height: 790 });
  for (const { name, bytes } of files) {
    await chat.getByRole('button', { name: '预览 ' + name }).click();
    const preview = page.getByRole('dialog', { name: '成果预览' });
    const content = preview.getByRole('region', { name: '文件内容' });
    await content.getByText(/整理巡检结果/u).waitFor();
    if (name.endsWith('.pptx')) await button('下一页').click();
    assert.match(await content.innerText(), /保留设备编号/u);
    assert.ok(await preview.evaluate(node => node.scrollWidth <= node.clientWidth));
    const [copy] = await Promise.all([page.waitForEvent('download'), button('下载文件').click()]);
    assert.deepEqual(await readFile(await copy.path()), bytes);
    await preview.waitFor({ state: 'detached' });
  }
  assert.equal(model.mock.callCount(), 0);
});

test('对话导出 Word 和 Excel 后只更新 Excel，原版仍能下载且评估不变', { timeout: 50_000 }, async t => {
  const { page, button, input, chat, picker, model } = await setup(t);
  async function ask(message, mode) {
    await input.fill(message);
    const [request] = await Promise.all([page.waitForRequest('**/api/requirement-analysis/chat'), button('发送').click()]);
    assert.equal(request.postDataJSON().skillMode, mode);
    assert.equal(request.postDataJSON().exportFormats, undefined);
  }
  async function read(link) {
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    const content = await readFile(await download.path());
    return parseAnalysisMaterial({ name: download.suggestedFilename(), content });
  }
  const word = chat.getByRole('link', { name: /\.docx/u });
  const sheets = chat.getByRole('link', { name: /\.xlsx/u });
  await picker.getByRole('option', { name: '自动选用', exact: true }).waitFor({ state: 'attached' });
  await ask('导出 Word 和 Excel', 'auto');
  await sheets.first().waitFor();
  await picker.selectOption({ label: '本轮不用技能' });
  await ask('Excel 增加负责部门列，把待确认事项单独放到一个工作表', 'none');
  await sheets.nth(1).waitFor();
  assert.equal(await word.count(), 1);
  assert.match(await sheets.first().innerText(), /第 1 版/u);
  assert.match(await sheets.nth(1).innerText(), /第 2 版/u);
  const revised = await read(sheets.nth(1));
  assert.ok(revised.excerpts.some(row => row.text.includes('负责部门')));
  assert.ok(revised.excerpts.some(row => row.location.includes('待确认') && row.text.includes('请核实签收人')));
  const first = await read(sheets.first());
  assert.ok(first.excerpts.some(row => row.text.includes('导出巡检结果')));
  assert.ok(first.excerpts.every(row => !row.text.includes('负责部门')));
  assert.ok((await read(word)).excerpts.some(row => row.text.includes('保留设备编号')));
  await page.getByRole('region', { name: '当前评估' }).getByText('请核实签收人', { exact: true }).waitFor();
  assert.equal(model.mock.callCount(), 0);
});

test('历史评估按轮对比、只读和导出，查询技能不覆盖当前评估', { timeout: 45000 }, async t => {
  const { page, button, id, input, chat, model, store, openHistory } = await setup(t);
  const thread = store.thread('manager', id);
  const old = { title: '登记巡检批次', id: 'old', scope: '原始范围', evidence: [] };
  store.saveThread('manager', { ...thread, analysisTurn: 3, previousAssessments: [
    { turn: 1, at: thread.updatedAt, materialIds: [], savedItems: {}, analysis: { requirements: [old] } },
  ] });
  await page.reload();
  await openHistory();
  const picker = page.getByRole('combobox', { name: '评估版本' });
  await picker.selectOption('1');
  await page.getByText('第 1 轮与当前评估对比').click();
  await page.getByText('新增　导出巡检结果', { exact: true }).waitFor();
  await page.getByRole('heading', { name: old.title }).waitFor();
  assert.equal(await button('修改并确认').count(), 0);
  const [download] = await Promise.all([page.waitForEvent('download'), button('导出 Word').click()]);
  const data = await parseAnalysisMaterial({ name: download.suggestedFilename(), content: await readFile(await download.path()) });
  assert.ok(data.excerpts.some(row => row.text.includes(old.title)));
  assert.ok(data.excerpts.every(row => !row.text.includes('导出巡检结果')));
  await picker.selectOption('3');
  await button('修改并确认').waitFor();
  await input.fill('整段会话使用过哪些技能？');
  await button('发送').click();
  await chat.getByText(/第 1 轮，已读取 验收核对/u).filter({ visible: true }).first().waitFor();
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok(await page.locator('.rna-workspace').evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.equal(model.mock.callCount(), 0);
});
