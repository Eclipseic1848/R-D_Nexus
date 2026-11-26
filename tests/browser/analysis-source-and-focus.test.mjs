import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';

test('需求分析原件在会话内可下载，关闭知识弹窗回到触发键', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const evidence = [{ sourceId: 'evidence-2', quote: '原始需求定稿' }];
  const run = async request => request.assistantId === 'analysis-learning' ? { value: {
    knowledge: { title: '确认巡检范围', body: '按客户定稿核对', scope: '巡检需求', evidence },
    skill: { name: '巡检材料核实', description: '核实设备需求时使用', body: '1. 核对范围\n2. 阅读验收条件' }, keywords: ['巡检材料'],
  } } : { value: { answer: '已按客户定稿修改第二步。', changes: [request.input.instruction.includes('修订版')
    ? { field: 'skill.body', original: '对照定稿核实验收条件', replacement: '按修订版核验客户定稿' }
    : { field: 'skill.body', original: '阅读验收条件', replacement: '对照定稿核实验收条件' }], evidence } };
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, analysisLearningRuntimeOptions: { run } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.close();
  });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const threadId = randomUUID(), fileId = randomUUID(), bytes = Buffer.from('原始需求定稿', 'utf8');
  app.store.saveThread('manager', {
    id: threadId, kind: 'requirement-analysis', title: '巡检设备需求原文', updatedAt: new Date().toISOString(),
    messages: [{ id: 'customer-msg', role: 'user', content: '请核对巡检需求定稿' }], materials: [{ id: fileId, name: '客户需求原件.txt', excerpts: [{ id: 'paragraph', location: '第 1 行', text: bytes.toString('utf8') }] }],
    analysis: { requirements: [{ id: 'inspection-requirement', title: '巡检设备需求' }] },
    savedItems: { 'inspection-requirement': { recordId: 'REQ-017' } },
  });
  app.store.saveAnalysisMaterial(threadId, fileId, bytes);
  app.store.saveAnalysisOrigin('REQ-017', { threadId, itemId: 'inspection-requirement', username: 'manager', fingerprint: 'v1', customerText: '请核对巡检需求定稿',
    assessment: { title: '巡检设备需求', evidence: [{ sourceId: 'paragraph', quote: '原始需求定稿', sourceName: '客户需求原件.txt', locator: '第 1 行' }] } });
  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('manager');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '开始分析新需求' }).click();
  await page.getByRole('combobox', { name: '继续历史对话' }).selectOption(threadId);
  await page.getByText('本次资料', { exact: false }).click();
  const original = page.getByRole('link', { name: '客户需求原件.txt' });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), original.click()]);
  assert.equal(download.suggestedFilename(), '客户需求原件.txt');
  assert.deepEqual(await readFile(await download.path()), bytes);

  const trigger = page.getByRole('button', { name: '整理知识与办理方法' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '整理知识与办理方法' });
  await dialog.getByRole('button', { name: '关闭', exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.aln-dialog header button').disabled);
  await dialog.getByRole('button', { name: '生成草稿' }).click();
  const knowledge = dialog.getByLabel('可复用内容');
  const steps = dialog.getByLabel('办理步骤与验收要求');
  await knowledge.fill('经办人已逐项核对');
  await dialog.getByLabel('修改意见或问题').fill('保留知识正文，只调整第二个办理步骤');
  await dialog.getByRole('button', { name: '发送意见' }).click();
  await dialog.getByRole('status').getByText('已按客户定稿修改第二步。', { exact: true }).waitFor();
  assert.equal(await knowledge.inputValue(), '经办人已逐项核对');
  assert.equal(await steps.inputValue(), '1. 核对范围\n2. 对照定稿核实验收条件');
  await dialog.getByRole('button', { name: '撤销本次修改' }).click();
  assert.equal(await steps.inputValue(), '1. 核对范围\n2. 阅读验收条件');
  await dialog.getByLabel('修改意见或问题').fill('请再按前面的意见修改第二步');
  await dialog.getByRole('button', { name: '发送意见' }).click();
  await dialog.getByRole('status').getByText('已按客户定稿修改第二步。', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '客户需求原件.txt · 第 1 行' }).click();
  const source = dialog.getByRole('region', { name: '依据原文' });
  await source.getByText('原始需求定稿', { exact: true }).waitFor();
  const [sourceFile] = await Promise.all([page.waitForEvent('download'), source.getByRole('link', { name: '打开原件' }).click()]);
  assert.deepEqual(await readFile(await sourceFile.path()), bytes);
  await dialog.getByRole('button', { name: '确认发布' }).click();
  await dialog.getByText('知识 v1', { exact: true }).waitFor();
  await dialog.getByText('查看发布依据').click();
  await dialog.getByRole('button', { name: '客户需求原件.txt · 第 1 行' }).click();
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
});
