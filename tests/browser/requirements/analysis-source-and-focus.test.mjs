import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';

test('维护人从需求池关联其他经办人已发布的方法，观察员只能查看需求依据', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, initialAdmin: { username: 'admin' }, skillHub: {
    url: 'http://127.0.0.1:1', namespace: 'delivery', sourceNamespace: 'sources',
    sourceToken: 'test-reader', readToken: 'test-reader',
    serviceAccounts: { maintainer: { username: 'maintenance', password: 'fixture' }, reviewer: { username: 'reviewer', password: 'fixture' } },
  } });
  t.after(() => app.close());
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const recordId = 'REQ-017', threadId = randomUUID();
  const requirement = app.store.records().find(record => record.id === recordId);
  app.store.saveThread('member', { id: threadId, kind: 'requirement-analysis', title: '巡检材料', messages: [], materials: [],
    savedItems: { inspection: { recordId } }, updatedAt: new Date().toISOString() });
  app.store.saveAnalysisOrigin(recordId, { username: 'member', threadId, itemId: 'inspection', customerText: '请核对巡检材料', materials: [] });
  app.store.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)').run('method', 'member', threadId,
    recordId, 'published', 1, new Date().toISOString(), JSON.stringify({ recordId, skill: { id: 'inspection-v1' } }));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  for (const account of ['admin', 'manager', 'viewer']) {
    const page = await returningUserPage(browser, app);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(account);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('button', { name: requirement.data.nameZh, exact: true }).first().click();
    const basis = page.getByRole('region', { name: '需求来源与估算依据' });
    await basis.getByText('请核对巡检材料').waitFor();
    assert.equal(await basis.getByRole('link', { name: '继续追问' }).count(), 0);
    const link = basis.getByRole('link', { name: '关联到 Skill 中心' });
    if (account === 'admin') {
      await link.click();
      await page.waitForURL('**/#skill-center?source=' + recordId);
      await page.getByRole('button', { name: '查看来源需求' }).click();
      await link.waitFor();
      app.store.db.prepare('UPDATE analysis_learning SET status=? WHERE id=?').run('draft', 'method');
      await page.reload();
      await basis.getByText('请核对巡检材料').waitFor();
      assert.equal(await link.count(), 0);
      app.store.db.prepare('UPDATE analysis_learning SET status=? WHERE id=?').run('published', 'method');
    } else {
      assert.equal(await link.count(), 0);
    }
    await page.close();
  }
});

test('需求可打开本人原会话并下载原件，删除对话后正式采纳依据仍可核对', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const acceptanceMaterial = { id: randomUUID(), name: '巡检工单闭环及关单标准、设备原始编号与现场凭证验收材料核对说明.pdf', excerpts: [
    { id: 'requirement-p3-1', location: '第 3 页', quote: '复核人先核对设备编号', text: '关单前，复核人先核对设备编号。' },
    { id: 'requirement-p3-2', location: '第 3 页', quote: '处理人提交现场凭证', text: '处理人提交现场凭证，供复核人查验。' },
    { id: 'requirement-p4', location: '第 4 页', quote: '复核通过后登记关单日期', text: '复核通过后登记关单日期，并保存记录。' },
  ] };
  const evidence = [{ sourceId: 'evidence-2', quote: '原始需求定稿' }, ...acceptanceMaterial.excerpts.map((part, index) => ({
    sourceId: `evidence-${index + 3}`, quote: part.quote,
  }))];
  const continueDraft = Promise.withResolvers(), continueReview = Promise.withResolvers();
  const prediction = '请补充逐项核对验收条件的步骤。';
  const run = async request => {
    const stream = currentAssistantStream();
    stream.prediction = prediction;
    if (request.assistantId === 'analysis-learning') {
      stream.delta('按客户定稿核对');
      await continueDraft.promise;
      return { value: {
        knowledge: { title: '确认巡检工单的设备编号、原件复核和退回补件范围', body: '按客户定稿核对', scope: '巡检需求', evidence },
        skill: { name: '巡检材料核实：按设备编号、处理凭证及退回补件记录核对', description: '核实设备需求时使用', body: '1. 核对范围\n2. 阅读验收条件' }, keywords: ['巡检材料'],
      } };
    }
    stream.delta('正在说明第二步的修订');
    await continueReview.promise;
    return { value: { answer: '已按客户定稿修改第二步。', changes: [request.input.instruction.includes('修订版')
      ? { field: 'skill.body', original: '对照定稿核实验收条件', replacement: '按修订版核验客户定稿' }
      : { field: 'skill.body', original: '阅读验收条件', replacement: '对照定稿核实验收条件' }], evidence } };
  };
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, analysisLearningRuntimeOptions: { run } });
  let browser;
  t.after(async () => {
    continueDraft.resolve();
    continueReview.resolve();
    await browser?.close();
    await app.close();
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const threadId = randomUUID(), fileId = randomUUID(), bytes = Buffer.from('原始需求定稿', 'utf8');
  const material = { id: fileId, name: '客户需求原件.txt',
    excerpts: [{ id: 'paragraph', location: '第 1 行', text: bytes.toString('utf8') }] };
  app.store.saveThread('manager', {
    id: threadId, kind: 'requirement-analysis', title: '巡检设备需求原文', updatedAt: '2026-11-24T00:00:00.000Z',
    messages: [{ id: 'customer-msg', role: 'user', content: '请核对巡检需求定稿' }], materials: [material, acceptanceMaterial],
    analysis: { requirements: [{ id: 'inspection-requirement', title: '巡检设备需求', evidence: [
      { sourceId: 'customer-msg', sourceName: '客户原话', locator: '第 1 次输入', quote: '核对巡检需求', fields: ['scope'] },
      { sourceId: 'paragraph', sourceName: '客户需求原件.txt', locator: '第 1 行', quote: '需求定稿', fields: ['scope'] },
    ] }] },
    savedItems: { 'inspection-requirement': { recordId: 'REQ-017' } },
  });
  app.store.saveAnalysisMaterial(threadId, fileId, bytes);
  const savedFileId = app.store.copyAnalysisMaterial(threadId, material, 'REQ-017', 'manager');
  for (let index = 0; index < 30; index++) {
    app.store.saveThread('manager', {
      id: randomUUID(), kind: 'requirement-analysis', title: `后续需求会话 ${index + 1}`, updatedAt: '2026-11-25T00:00:00.000Z',
      messages: [{ role: 'user', content: '请核对业务内容' }], materials: [],
    });
  }
  app.store.saveAnalysisOrigin('REQ-017', { threadId, itemId: 'inspection-requirement', username: 'manager', fingerprint: 'v1', customerText: '请核对巡检需求定稿',
    confirmedAt: '2026-11-24T00:05:00.000Z', materials: [{ ...material, downloadUrl: '/api/files/' + savedFileId }, acceptanceMaterial],
    assessment: { title: '巡检设备需求', hours: '2 人时', evidence: [
      { sourceId: 'paragraph', quote: '原始需求定稿', sourceName: '客户需求原件.txt', locator: '第 1 行', fields: ['hours'] },
      ...acceptanceMaterial.excerpts.map(part => ({ sourceId: part.id, quote: part.quote, sourceName: acceptanceMaterial.name,
        locator: part.location, fields: ['scope'] })),
    ] } });
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const page = await returningUserPage(browser, app);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    });
  });
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '开始分析新需求' }).click();
  const older = page.getByRole('button', { name: '更早对话', exact: true });
  await older.waitFor();
  assert.equal(await page.locator('.conversation-history').evaluate(element => element.open), true);
  assert.equal(await page.getByText('请核对巡检需求定稿', { exact: true }).count(), 0);
  const previous = page.getByRole('button', { name: /^巡检设备需求原文/u });
  assert.equal(await previous.count(), 0);
  await older.click();
  await previous.click();
  assert.equal(await previous.getAttribute('aria-current'), 'true');
  assert.ok(await previous.isVisible());
  const assessment = page.getByRole('region', { name: '当前评估' });
  await assessment.getByText(/查看依据/u).click();
  const citations = page.getByRole('dialog', { name: '判断依据' });
  const cited = citations.getByRole('link', { name: '打开原件' });
  const [citedFile] = await Promise.all([page.waitForEvent('download'), cited.click()]);
  assert.deepEqual(await readFile(await citedFile.path()), bytes);
  await citations.getByRole('button', { name: '定位对话原文' }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.querySelector('p')?.textContent), '请核对巡检需求定稿');
  await page.getByText('本次资料', { exact: false }).click();
  const original = page.getByRole('link', { name: '客户需求原件.txt' });
  const chatAttachment = await original.getAttribute('href');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), original.click()]);
  assert.equal(download.suggestedFilename(), '客户需求原件.txt');
  assert.deepEqual(await readFile(await download.path()), bytes);

  const trigger = page.getByRole('button', { name: '整理知识与办理方法' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '整理知识与办理方法' });
  await dialog.getByRole('button', { name: '关闭', exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.aln-dialog header button').disabled);
  async function replayLearningGuide(firstTitle) {
    await dialog.getByRole('button', { name: '新手教程', exact: true }).click();
    const guide = page.locator('.tour-overlay:modal');
    await guide.getByRole('heading', { name: firstTitle }).waitFor();
    await guide.getByRole('button', { name: '跳过', exact: true }).click();
    await dialog.getByRole('button', { name: '新手教程', exact: true }).waitFor();
  }
  await replayLearningGuide('选择要提炼的来源需求');
  await dialog.getByRole('button', { name: '生成草稿' }).click();
  const knowledge = dialog.getByLabel('可复用内容');
  const steps = dialog.getByLabel('办理步骤与验收要求');
  const instruction = dialog.getByLabel('修改意见或问题');
  const copy = async button => {
    await button.click();
    return page.locator('body').getAttribute('data-copied');
  };
  await dialog.locator('.assistant-stream-text').getByText('按客户定稿核对').waitFor();
  assert.equal(await knowledge.count(), 0);
  continueDraft.resolve();
  await knowledge.waitFor();
  const firstCopy = dialog.getByRole('button', { name: '复制回复', exact: true }).first();
  const originalCopy = await copy(firstCopy);
  assert.match(originalCopy, /巡检材料[\s\S]*客户需求原件\.txt[\s\S]*第 1 行[\s\S]*原始需求定稿/u);
  assert.equal(await instruction.getAttribute('placeholder'), prediction);
  await instruction.press('Tab');
  assert.equal(await instruction.inputValue(), prediction);
  await replayLearningGuide('检查知识草稿');
  await knowledge.fill('经办人已逐项核对');
  await dialog.getByLabel('修改意见或问题').fill('保留知识正文，只调整第二个办理步骤');
  await dialog.getByRole('button', { name: '发送意见' }).click();
  await dialog.locator('.assistant-stream-text').getByText('正在说明第二步的修订').waitFor();
  assert.match(await steps.inputValue(), /阅读验收条件/u);
  continueReview.resolve();
  await dialog.getByRole('status').getByText('已按客户定稿修改第二步。', { exact: true }).waitFor();
  assert.equal(await knowledge.inputValue(), '经办人已逐项核对');
  assert.equal(await steps.inputValue(), '1. 核对范围\n2. 对照定稿核实验收条件');
  const revised = await copy(dialog.getByRole('button', { name: '复制回复', exact: true }).last());
  assert.match(revised, /已按客户定稿修改第二步。[\s\S]*对照定稿核实验收条件[\s\S]*原始需求定稿/u);
  assert.doesNotMatch(revised, /经办人已逐项核对/u);
  assert.equal(await copy(firstCopy), originalCopy);
  await replayLearningGuide('核对这次修改');
  await dialog.getByRole('button', { name: '撤销本次修改' }).click();
  assert.equal(await steps.inputValue(), '1. 核对范围\n2. 阅读验收条件');
  await dialog.getByLabel('修改意见或问题').fill('请再按前面的意见修改第二步');
  await dialog.getByRole('button', { name: '发送意见' }).click();
  await dialog.getByRole('status').getByText('已按客户定稿修改第二步。', { exact: true }).waitFor();
  await dialog.getByText('修改记录', { exact: true }).click();
  const previousReview = dialog.locator('blockquote').filter({ hasText: '保留知识正文，只调整第二个办理步骤' });
  assert.equal(await copy(previousReview.getByRole('button', { name: '复制回复', exact: true })), revised);
  await dialog.getByRole('button', { name: '客户需求原件.txt · 第 1 行' }).click();
  const source = dialog.getByRole('region', { name: '依据原文' });
  await source.getByText('原始需求定稿', { exact: true }).waitFor();
  await replayLearningGuide('核对出处和位置');
  const [sourceFile] = await Promise.all([page.waitForEvent('download'), source.getByRole('link', { name: '打开原件' }).click()]);
  assert.deepEqual(await readFile(await sourceFile.path()), bytes);
  await dialog.getByRole('button', { name: '确认发布' }).click();
  await dialog.getByText('知识 v1', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  const requirementUrl = origin + '/#record/REQ-017';
  await page.goto(requirementUrl);
  const basis = page.getByRole('region', { name: '需求来源与估算依据' });
  const resume = basis.getByRole('link', { name: '继续追问' });
  await resume.click();
  await trigger.click();
  const publication = dialog.getByRole('region', { name: '已发布', exact: true });
  const publishedKnowledge = publication.getByRole('region', { name: '已发布知识' });
  const publishedMethod = publication.getByRole('region', { name: '已发布办理方法' });
  await publishedKnowledge.getByText('知识 v1', { exact: true }).waitFor();
  await publishedMethod.getByText('办理方法 v1', { exact: true }).waitFor();
  await publication.getByText('查看发布依据').click();
  assert.equal(await publication.getByRole('heading', { name: acceptanceMaterial.name }).count(), 1);
  assert.equal(await publication.getByRole('heading', { name: '第 3 页', exact: true }).count(), 1);
  for (const part of acceptanceMaterial.excerpts) {
    await publication.getByRole('button', { name: part.quote, exact: true }).press('Enter');
    await source.getByText(part.text, { exact: true }).waitFor();
    await source.getByText(part.location, { exact: true }).waitFor();
  }
  const desktop = page.viewportSize();
  const desktopKnowledge = await publishedKnowledge.boundingBox(), desktopMethod = await publishedMethod.boundingBox();
  assert.ok(desktopKnowledge && desktopMethod && desktopMethod.x > desktopKnowledge.x && desktopMethod.y === desktopKnowledge.y);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileKnowledge = await publishedKnowledge.boundingBox(), mobileMethod = await publishedMethod.boundingBox();
  assert.ok(mobileKnowledge && mobileMethod && mobileMethod.x === mobileKnowledge.x && mobileMethod.y > mobileKnowledge.y);
  assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  await page.setViewportSize(desktop);
  await publication.getByRole('button', { name: '原始需求定稿', exact: true }).click();
  await source.getByText('原始需求定稿', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '基于此版修改' }).click();
  await knowledge.waitFor();
  assert.equal(await knowledge.inputValue(), '经办人已逐项核对');
  assert.equal(await steps.inputValue(), '1. 核对范围\n2. 对照定稿核实验收条件');
  await dialog.getByLabel('修改意见或问题').fill('第二步改为按修订版核验客户定稿');
  await dialog.getByRole('button', { name: '发送意见' }).click();
  await dialog.getByRole('status').getByText('已按客户定稿修改第二步。', { exact: true }).waitFor();
  assert.equal(await steps.inputValue(), '1. 核对范围\n2. 按修订版核验客户定稿');
  await dialog.getByRole('button', { name: '确认发布' }).click();
  await dialog.getByText('知识 v2', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true);

  await page.goto(requirementUrl);
  const savedChat = await resume.getAttribute('href');
  await resume.click();
  await page.getByRole('log', { name: '对话消息' }).getByText('请核对巡检需求定稿', { exact: true }).waitFor();
  page.once('dialog', native => native.accept());
  // 删除已生效，但回执到达浏览器之前，经办人已返回需求详情。
  await page.route('**/api/assistant/history/' + threadId, async route => {
    const response = await route.fetch();
    await page.goto(requirementUrl);
    await route.fulfill({ response });
  }, { times: 1 });
  const deletion = page.waitForResponse(response => response.request().method() === 'DELETE' && response.url().endsWith('/assistant/history/' + threadId));
  await page.getByRole('button', { name: '删除对话 · 巡检设备需求原文', exact: true }).click();
  assert.equal((await deletion).status(), 200);
  await basis.getByText('请核对巡检需求定稿', { exact: true }).waitFor();
  assert.equal(await resume.count(), 0);
  await basis.getByText('查看预计工时依据', { exact: true }).click();
  await page.getByRole('dialog', { name: '预计工时依据' }).getByText('原始需求定稿', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await basis.getByRole('button', { name: /查看提取内容/u }).first().click();
  await page.getByRole('dialog', { name: '提取内容' }).getByText('原始需求定稿', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  const [savedFile] = await Promise.all([page.waitForEvent('download'), basis.getByRole('link', { name: '打开附件 客户需求原件.txt' }).click()]);
  assert.deepEqual(await readFile(await savedFile.path()), bytes);
  assert.equal((await page.request.get(new URL(chatAttachment, origin).href)).status(), 404);

  const gone = page.waitForResponse(response => response.url().endsWith('/requirement-analysis/' + threadId) && response.request().method() === 'GET');
  await page.goto(new URL(savedChat, requirementUrl).href);
  assert.equal((await gone).status(), 404);
  await page.getByRole('heading', { name: '无法打开原对话' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '需求或追问' }).count(), 0);
  await page.getByRole('link', { name: '开始新分析' }).click();
  await page.getByText('客户想做什么？', { exact: true }).waitFor();
  assert.equal(await page.getByRole('log', { name: '对话消息' }).getByText('请核对巡检需求定稿', { exact: true }).count(), 0);
});
