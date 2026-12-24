import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { saveAssistantRun } from '../../../server/conversations/conversation-history.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { assistantWorkspaces } from '../../../src/management/management.js';
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';

async function checkPageHistory(page, first, label) {
  const rail = page.locator('.history-rail');
  await rail.locator('summary').waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  const side = await rail.boundingBox();
  const heading = await rail.locator('summary').boundingBox();
  const top = await first.boundingBox();
  const body = await page.locator('.history-split > .conversation-content').boundingBox();
  assert.ok(Math.abs(side.y - top.y) < 3 && side.x + side.width <= top.x, label + '的历史栏与首块业务资料应在顶部并排');
  assert.ok(heading.y >= side.y && heading.y - side.y < 18, label + '的标题应靠近栏顶');
  assert.ok(Math.abs(side.height - body.height) < 3, label + '的左栏应贯穿办理区');
  assert.equal(await rail.locator('xpath=ancestor::form | ancestor::fieldset').count(), 0);
}

async function workspace(t, options = {}) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, ...options });
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const secondBrowser = await chromium.launch({ channel: process.env.RD_NEXUS_SECOND_BROWSER_CHANNEL || process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(async () => { await Promise.all([browser.close(), secondBrowser.close()]); await app.close(); });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function login(username, client) {
    const page = await returningUserPage(client, app);
    page.setDefaultTimeout(5000);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    page.on('dialog', dialog => dialog.accept());
    return page;
  }
  return { app, origin, browser, secondBrowser, login };
}

function businessReply({ input }) {
  const { 当前问题: question, 已有对话: history, 本次办理依据: facts } = input;
  if (question.startsWith('沿用')) assert.equal(history.at(-1)?.content, '已核对这次业务的依据。');
  return { value: { answer: history.length ? '已沿用上一轮的依据。' : '已核对这次业务的依据。',
    sourceIds: (facts.references || []).slice(0, 1).map(item => item.id), hasConflict: facts.冲突判定?.存在冲突 } };
}

test('交付验收上传原件后可采用追问建议，空问题仍须确认选用', { timeout: 35000 }, async t => {
  const { app, origin, browser, login } = await workspace(t);
  const contextId = 'REC-DELIVERY-BATCH-001', prediction = '还有哪些签收条件需要核实？';
  const title = '核对本批签收条件';
  app.store.saveThread('manager', { id: randomUUID(), contextId, capabilityId: 'delivery.check', title,
    updatedAt: new Date().toISOString(), messages: [{ id: randomUUID(), role: 'assistant', content: '已核对本批交付。',
      references: [], steps: [], replyMeta: { id: randomUUID(), prediction } }] });
  const page = await login('manager', browser);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/#' + encodeURIComponent('record/' + contextId));
  await button('核对交付验收').first().click();
  await button(title).click();
  const input = page.getByLabel('业务问题', { exact: true });
  await button('采用追问建议').waitFor();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('上传本批签收原件').click()]);
  await chooser.setFiles({ name: '签收单.txt', mimeType: 'text/plain', buffer: Buffer.from('客户已签收。') });
  const confirm = button('确认选用签收原件');
  await confirm.waitFor();
  const receipt = page.getByLabel('签收原件', { exact: true });
  const selected = await receipt.inputValue();
  assert.ok(selected);
  assert.equal(await input.getAttribute('placeholder'), prediction);
  await input.press('Tab');
  assert.equal(await input.inputValue(), prediction);
  assert.equal(await receipt.inputValue(), selected);
  await button('发送').waitFor();
  await input.clear();
  await input.press('Escape');
  assert.equal(await button('采用追问建议').count(), 0);
  assert.equal(await confirm.isEnabled(), true);
});

test('采购申请与价值测算表单从原业务档案跨浏览器续问和删除', { timeout: 45_000 }, async t => {
  const releasePreview = Promise.withResolvers(), prediction = '可以打开哪份原始依据核对？';
  t.after(() => releasePreview.resolve());
  const { app, origin, browser, secondBrowser, login } = await workspace(t, { businessDiscussionRuntimeOptions: { run: async request => {
    const stream = currentAssistantStream();
    stream.status('正在核对本次办理依据');
    stream.delta('已核对本次办理记录');
    stream.prediction = prediction;
    if (request.input.当前问题.startsWith('询问测算依据')) await releasePreview.promise;
    return businessReply(request);
  } } });
  for (const [id, action, title, capability] of [
    ['REC-PROCUREMENT-ORDER-001', '准备采购申请', '询问库存与报价', 'procurement.prepare'],
    ['REC-VALUE-CALCULATION-001', '测算研发价值', '询问测算依据', 'value.measure'],
  ]) {
    const account = capability === 'value.measure' ? 'manager' : 'admin';
    const [page, second] = await Promise.all([login(account, browser), login(account, secondBrowser)]);
    async function open(client) {
      await client.goto(origin + '/#' + encodeURIComponent('record/' + id));
      await client.getByRole('button', { name: action, exact: true }).click();
      if (capability === 'procurement.prepare') {
        await client.getByLabel('采购标的', { exact: true }).first().selectOption('REC-MATERIAL-SPEC-001');
      }
      return client.getByRole('region', { name: title, exact: true }).first();
    }
    const question = title + '用到了哪一份资料？';
    const source = await open(page);
    const input = source.getByLabel(title, { exact: true });
    await input.fill(question);
    const history = page.locator('.history-rail');
    await checkPageHistory(page, page.locator('.procurement-preparation form, .vm-section').first(), title);
    const rail = await history.boundingBox();
    const expanded = await input.boundingBox();
    await input.scrollIntoViewIfNeeded();
    assert.ok((await history.locator('summary').boundingBox()).y >= 64, '下滚时仍能操作历史栏');
    assert.ok(rail.x + rail.width <= expanded.x, title + '的历史对话应位于输入区左侧');
    await history.locator('summary').click();
    const folded = await input.boundingBox();
    assert.ok(folded.width > expanded.width + 100, title + '收起历史后输入框应加宽');
    await history.locator('summary').click();
    assert.equal((await input.boundingBox()).width, expanded.width);
    assert.equal(await input.inputValue(), question);
    await page.getByRole('button', { name: '工作填报', exact: true }).click();
    await open(page);
    await source.getByLabel(title, { exact: true }).waitFor();
    assert.equal(await source.getByLabel(title, { exact: true }).inputValue(), question);
    await source.getByRole('button', { name: '发送问题' }).click();
    if (capability === 'value.measure') {
      await source.locator('.assistant-stream-text').getByText('已核对本次办理记录', { exact: true }).waitFor();
      assert.equal(await source.getByRole('button', { name: '复制回复', exact: true }).count(), 0);
      releasePreview.resolve();
    }
    await source.getByText('已核对这次业务的依据。', { exact: true }).waitFor();
    assert.equal(await source.getByLabel('继续追问', { exact: true }).inputValue(), '');
    await history.getByRole('button', { name: '新对话', exact: true }).click();
    assert.equal(await source.getByLabel(title, { exact: true }).inputValue(), '');
    const reader = await open(second);
    await second.locator('.history-rail').getByTitle(question, { exact: true }).click();
    await reader.getByText('已核对这次业务的依据。', { exact: true }).waitFor();
    const trace = reader.locator('details.assistant-process-trace');
    assert.equal(await trace.getAttribute('open'), null);
    await trace.locator('summary').click();
    await trace.locator('li').filter({ hasText: '正在核对本次办理依据' }).waitFor();
    const compose = reader.getByLabel('继续追问');
    assert.equal(await compose.getAttribute('placeholder'), prediction);
    const accept = await reader.getByRole('button', { name: '采用追问建议' }).boundingBox();
    const predicted = await compose.boundingBox();
    assert.ok(accept.x + accept.width <= predicted.x + predicted.width, '采纳按钮应位于输入框内');
    await compose.press('Tab');
    assert.equal(await compose.inputValue(), prediction);
    assert.equal(app.store.threads(account, 'workflow', null, capability)[0].messages.length, 2);
    const reference = reader.locator('article a[target="_blank"]').first();
    const link = new URL(await reference.getAttribute('href'), second.url()).href;
    const titleOfSource = await reference.innerText();
    await second.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.addEventListener('copy', event => {
        document.body.dataset.copied = document.activeElement.value;
        event.preventDefault();
      }, { once: true });
    });
    await reader.getByRole('button', { name: '复制回复', exact: true }).click();
    const copied = await second.locator('body').getAttribute('data-copied');
    assert.ok(copied?.includes(titleOfSource) && copied.includes(link), '复制应包含同轮可打开的依据');
    await reader.getByLabel('继续追问').fill('沿用这些资料，前一轮结论还成立吗？');
    await reader.getByRole('button', { name: '发送问题' }).click();
    await reader.getByText('已沿用上一轮的依据。', { exact: true }).waitFor();
    const [stored] = app.store.threads(account, 'workflow', null, capability);
    assert.equal(stored.messages.length, 4);
    if (capability === 'procurement.prepare') assert.equal(stored.formOrderId, id);
    await second.locator('.history-rail').getByRole('button', { name: '删除对话 · ' + question }).click();
    await reader.getByText('已沿用上一轮的依据。', { exact: true }).waitFor({ state: 'detached' });
    await open(page);
    await history.getByText('暂无历史对话', { exact: true }).waitFor();
    if (capability === 'procurement.prepare') {
      await page.getByRole('button', { name: '添加采购明细' }).click();
      await page.getByLabel('采购标的', { exact: true }).last().selectOption('REC-MATERIAL-SPEC-001');
      await history.getByRole('heading', { name: /^明细 2 ·/u }).waitFor();
      assert.equal(await history.count(), 1, '多项采购标的共用一个左栏');
      await page.getByRole('button', { name: '移除明细 2' }).click();
      assert.equal(await history.getByRole('heading').count(), 1);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileRail = await history.boundingBox();
    const mobileBody = await page.locator('.history-business').boundingBox();
    assert.ok(mobileRail.y + mobileRail.height <= mobileBody.y && mobileBody.width > 320);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(app.store.thread(account, stored.id), null);
  }
});

test('治理档案、本体条目、数据总览与 Excel 预检能从原范围继续两轮并删除历史', { timeout: 75_000 }, async t => {
  const { app, origin, browser, secondBrowser, login } = await workspace(t, { governanceReviewRuntimeOptions: { run: businessReply } });
  const [page, second] = await Promise.all([login('admin', browser), login('admin', secondBrowser)]);
  const xlsx = execFileSync('python', ['-X', 'utf8', '-c', [
    'from io import BytesIO', 'from openpyxl import Workbook', 'import sys', 'w=Workbook()',
    'w.active.append(["编号","业务类型","名称"])', 'w.active.append(["REQ-HISTORY-IMPORT","Requirement","移动端巡检需求"])',
    'b=BytesIO()', 'w.save(b)', 'sys.stdout.buffer.write(b.getvalue())',
  ].join('\n')]);
  for (const [name, entry] of [
    ['治理档案', 'record/REC-ENTITY-REFERENCE-001'], ['本体条目', 'ontology/classes/Requirement'],
    ['数据总览', 'data'], ['Excel 预检', 'data'],
  ]) {
    async function open(client) {
      await client.goto(origin + '/#' + encodeURIComponent(entry));
      if (name === 'Excel 预检') {
        await client.getByLabel('Excel 业务导入（.xlsx）').setInputFiles({
          name: '需求.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsx,
        });
        await client.getByRole('heading', { name: '导入预检 · 需求.xlsx' }).waitFor();
        const candidate = client.getByLabel('待核对记录');
        await candidate.selectOption({ label: await candidate.getByRole('option', { name: /移动端巡检需求/u }).innerText() });
      }
      await client.getByRole('button', { name: '核对治理影响', exact: true }).first().click();
      await client.getByLabel('治理问题', { exact: true }).waitFor();
    }
    const title = name + '要检查什么？';
    await open(page);
    await page.getByLabel('治理问题', { exact: true }).fill(title);
    await page.getByRole('button', { name: '发送问题' }).click();
    await page.getByText('已核对这次业务的依据。', { exact: true }).waitFor();
    await open(second);
    await second.getByRole('button', { name: title, exact: true }).click();
    await second.getByText('已核对这次业务的依据。', { exact: true }).waitFor();
    await second.getByLabel('继续追问').fill('沿用刚才的依据继续核对');
    await second.getByRole('button', { name: '发送问题' }).click();
    await second.getByText('已沿用上一轮的依据。', { exact: true }).waitFor();
    const [stored] = app.store.threads('admin', 'workflow', null, 'governance.review');
    assert.equal(stored.title, title);
    assert.equal(stored.messages.length, 4);
    await second.getByRole('button', { name: '删除对话 · ' + title }).click();
    await second.getByText('已沿用上一轮的依据。', { exact: true }).waitFor({ state: 'detached' });
    await open(page);
    assert.equal(await page.getByRole('button', { name: title, exact: true }).count(), 0);
    assert.equal(app.store.thread('admin', stored.id), null);
  }
});

test('第二页的发布检查在手动刷新及重新聚焦后保留选中项和草稿，能沿用末条回复追问', { timeout: 45_000 }, async t => {
  const { app, browser, login } = await workspace(t, { businessDiscussionRuntimeOptions: { run: businessReply } });
  const title = '原版本的首次检查', id = randomUUID(), messageId = randomUUID();
  const content = '已核对这次业务的依据。';
  const original = { id, title, capabilityId: 'version.check', contextId: 'VER-012', updatedAt: '2026-11-20T00:00:00Z',
    messages: [{ id: messageId, role: 'assistant', content, references: [], steps: [] }] };
  app.store.saveThread('manager', original);
  for (let i = 1; i <= 30; i++) app.store.saveThread('manager', {
    ...original, id: randomUUID(), title: '后续检查 ' + i, updatedAt: '2026-11-24T00:00:00Z', messages: [{ role: 'user', content: '请核对业务内容' }],
  });
  const page = await login('manager', browser);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('产品管理').click();
  await page.getByRole('tab', { name: /产品版本/u }).click();
  await page.locator('tr[data-record-id="VER-012"]').getByRole('button', { name: '检查发布准备' }).click();
  await button('加载更早对话').click();
  await button(title).click();
  const question = page.getByLabel('业务问题');
  const draft = '沿用上次的版本，审批还缺什么？';
  await question.fill(draft);
  for (const refresh of [
    () => button('刷新历史对话').click(),
    () => page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); }),
  ]) {
    const response = page.waitForResponse(result => result.url().includes('/api/assistant?'));
    await refresh();
    assert.equal((await response).status(), 200);
    await page.locator('.aw-history-refresh:enabled').waitFor();
    assert.equal(await button(title).getAttribute('aria-pressed'), 'true');
    assert.ok(await page.getByText(content, { exact: true }).isVisible());
    assert.equal(await question.inputValue(), draft);
  }
  const next = page.waitForRequest(request => request.url().endsWith('/api/assistant/chat'));
  await page.locator('.aw-send').click();
  const input = (await next).postDataJSON();
  assert.equal(input.threadId, id);
  assert.equal(input.previousMessageId, messageId);
  await page.getByText('已沿用上一轮的依据。', { exact: true }).waitFor();
  app.store.deleteThread('manager', id);
  await button('刷新历史对话').click();
  await button(title).waitFor({ state: 'detached' });
  assert.equal(await page.getByText(content, { exact: true }).count(), 0);
  assert.equal(await page.locator('.aw-thread-open[aria-pressed="true"]').count(), 0);
});

test('每个注册的业务助手能从业务档案或列表找回并删除本人的既有对话', { timeout: 95_000 }, async t => {
  const { app, origin, browser, secondBrowser, login } = await workspace(t);
  const accounts = Object.fromEntries(await Promise.all(['manager', 'admin'].map(async username =>
    [username, await Promise.all([login(username, browser), login(username, secondBrowser)])])));
  const originals = {
    'knowledge.search': 'REC-KNOWLEDGE-ITEM-001', 'contract.quote-diff': 'REC-QUOTE-001',
    'application.deadlines': 'APP-SW-012', 'cost.period': 'PRJ-A', 'ops.brief': null, 'requirement.draft': null,
    'project.tasks': 'PRJ-A', 'project.execution': 'PRJ-A', 'requirement.change-impact': 'REC-CHANGE-REQUEST-001',
    'requirement.impact': 'REQ-017', 'test.design': 'REV-017-2', 'version.check': 'VER-012',
    'inspection.rectify': 'REC-INSPECTION-FINDING-001', 'delivery.check': 'REC-DELIVERY-BATCH-001',
    'cost.check': 'REQ-017', 'daily.compose': 'TASK-032',
  };
  assert.deepEqual(Object.keys(originals).sort(), assistantWorkspaces.map(item => item.capability).sort());
  for (const { capability, label, module } of assistantWorkspaces) {
    const contextId = originals[capability], username = capability === 'test.design' ? 'admin' : 'manager';
    const id = randomUUID(), outsider = username === 'admin' ? 'manager' : 'admin';
    const title = label + '的既有对话', answer = '已核对「' + label + '」的本次业务记录';
    const thread = { id, contextId, capabilityId: capability, title, updatedAt: new Date().toISOString(),
      messages: [{ id: randomUUID(), role: 'assistant', content: answer, references: [], steps: [] }] };
    app.store.saveThread(username, thread);
    const strangerId = randomUUID();
    app.store.saveThread(outsider, { ...thread, id: strangerId, title: '另一位经办人的' + label });
    const [source, reader] = accounts[username];
    const url = origin + '/#' + encodeURIComponent(contextId ? 'record/' + contextId : module);
    await source.goto(url);
    if (capability === 'daily.compose') await source.reload();
    await source.getByRole('button', { name: label, exact: true }).first().click();
    const old = source.getByRole('button', { name: title, exact: true });
    await old.waitFor();
    assert.equal(await old.getAttribute('aria-pressed'), 'false', capability);
    await old.click();
    await source.locator('.aw-messages').getByText(answer, { exact: true }).waitFor();
    await reader.goto(source.url());
    await reader.getByRole('button', { name: title, exact: true }).click();
    await reader.locator('.aw-messages').getByText(answer, { exact: true }).waitFor();
    assert.equal(await reader.getByRole('button', { name: '另一位经办人的' + label, exact: true }).count(), 0, capability);
    await reader.getByRole('button', { name: '删除对话 · ' + title, exact: true }).click();
    await reader.getByRole('button', { name: title, exact: true }).waitFor({ state: 'detached' });
    await source.getByRole('button', { name: '刷新历史对话', exact: true }).click();
    await old.waitFor({ state: 'detached' });
    assert.equal(app.store.thread(username, id), null, capability);
    assert.equal(app.store.thread(outsider, strangerId).id, strangerId, capability);
  }
});

test('需求计划、项目目标拆解和产品版本规划各自恢复与删除原档案的历史', { timeout: 45_000 }, async t => {
  const { app, origin, browser, secondBrowser, login } = await workspace(t, { projectPlanningRuntimeOptions: { run: ({ input }) => {
    assert.match(input.turns.at(-2).content, /已核对数据接口/u);
    return { value: { reply: '已沿用接口范围。', plan: { tasks: [{ key: 'verify', title: '核对数据接口' }], milestones: [] } } };
  } } });
  const [page, second] = await Promise.all([login('admin', browser), login('admin', secondBrowser)]);
  const versions = app.store.records();
  const reference = versions.find(item => item.id === 'VER-012');
  const status = name => versions.find(item => item.type === 'ControlledConcept' && item.data.nameZh === name).id;
  const target = { ...reference, id: 'VER-HISTORY-013', data: { ...reference.data, entityId: 'VER-HISTORY-013', nameZh: '协同平台 V1.3', versionLabel: 'V1.3', currentStatus: status('草稿') } };
  app.store.save([{ ...reference, data: { ...reference.data, currentStatus: status('已发布') } }, target]);
  for (const [requirementId, action, kind] of [
    ['REQ-017', '拟订项目计划', 'project-planning'], ['PRJ-A', '按目标拆解任务', 'project-planning'],
    ['REQ-017', '规划产品版本', 'product-version-planning'],
  ]) {
    const id = randomUUID(), title = action + '的范围', content = action + '已核对数据接口';
    const version = kind === 'product-version-planning';
    const original = { id, requirementId, kind, title, updatedAt: new Date().toISOString(),
      revisionOnly: true, basisRevisionId: 'REV-017-2', messages: [{ id: randomUUID(), role: 'assistant', content }],
      ...(version ? { selection: { productId: 'PRODUCT-RD', referenceVersionId: reference.id, targetVersionId: target.id },
        accessIds: [reference.id, target.id], items: [{ key: 'verify', title: '核对接口兼容性', status: 'unknown', disposition: 'verify', acceptanceCriteria: '打开原版本回执。' }] }
        : { plan: { tasks: [{ key: 'verify', title: '核对接口兼容性', acceptanceCriteria: '打开原版本回执。' }], milestones: [] } }),
    };
    const otherTitle = action + '的上一轮';
    app.store.saveThread('admin', original);
    app.store.saveThread('admin', { ...original, id: randomUUID(), title: otherTitle });
    await page.goto(origin + '/#' + encodeURIComponent('record/' + requirementId));
    await page.getByRole('button', { name: action, exact: true }).click();
    await second.goto(page.url());
    for (const client of [page, second]) {
      const history = client.getByRole('list', { name: '历史对话', exact: true });
      const choice = history.getByTitle(title, { exact: true });
      await choice.waitFor();
      const panel = client.locator('.pplan .history-rail');
      const contentArea = client.locator('.pplan .conversation-content');
      await checkPageHistory(client, client.locator('.pplan-source').first(), action);
      const side = await panel.boundingBox();
      const body = await contentArea.boundingBox();
      assert.ok(side.x + side.width <= body.x, action + '的历史列表位于对话左侧');
      await panel.locator('summary').click();
      assert.ok((await contentArea.boundingBox()).width > body.width + 100);
      await panel.locator('summary').click();
      assert.equal(await choice.getAttribute('aria-current'), null);
      await choice.click();
      await client.getByText(content, { exact: true }).waitFor();
    }
    const fieldLabel = version ? '验收条件' : '完成标准';
    const edited = page.locator('.pplan-item label').filter({ has: page.getByText(fieldLabel, { exact: true }) }).locator('textarea');
    const choice = page.getByTitle(title, { exact: true });
    await edited.fill('人工核对后的验收条件');
    await choice.click();
    assert.equal(await edited.inputValue(), '人工核对后的验收条件');
    await page.getByTitle(otherTitle, { exact: true }).click();
    assert.equal(await edited.inputValue(), '打开原版本回执。');
    await choice.click();
    assert.equal(await edited.inputValue(), '人工核对后的验收条件');
    assert.match(JSON.stringify(app.store.thread('admin', id)), /打开原版本回执。/u);
    const captureCopy = () => second.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.addEventListener('copy', event => {
        document.body.dataset.copied = document.activeElement.value;
        event.preventDefault();
      }, { once: true });
    });
    await captureCopy();
    await second.getByRole('button', { name: '复制回复', exact: true }).click();
    assert.match(await second.locator('body').getAttribute('data-copied'), /核对接口兼容性[\s\S]*打开原版本回执。/u);
    if (!version) {
      await second.getByLabel('给项目计划助手的消息').fill('沿用之前的数据接口，下一项任务是什么？');
      await second.getByRole('button', { name: '发送', exact: true }).click();
      await second.getByText('已沿用接口范围。', { exact: true }).waitFor();
      assert.equal(app.store.thread('admin', id).messages.length, 3);
      await captureCopy();
      await second.getByRole('button', { name: '复制回复', exact: true }).last().click();
      const copied = await second.locator('body').getAttribute('data-copied');
      assert.match(copied, /已沿用接口范围。[\s\S]*核对数据接口/u);
      assert.doesNotMatch(copied, /核对接口兼容性|打开原版本回执/u);
    }
    await second.getByRole('button', { name: '删除对话 · ' + title }).click();
    await second.getByText(content, { exact: true }).waitFor({ state: 'detached' });
    await second.getByRole('button', { name: '删除对话 · ' + otherTitle }).click();
    await page.reload();
    await page.getByText('暂无历史对话', { exact: true }).waitFor();
    assert.equal(app.store.thread('admin', id), null);
  }
});

test('离开客户反馈后，晚到的需求分析回执保留会话且不改变页面', { timeout: 35_000 }, async t => {
  const { app, origin, browser, login } = await workspace(t);
  const page = await login('manager', browser);
  const feedback = app.store.records().find(row => row.type === 'Feedback');
  const record = origin + '/#' + encodeURIComponent('record/' + feedback.id);
  const receipt = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  await page.route('**/api/feedback-analysis', async route => {
    const response = await route.fetch();
    receipt.resolve(await response.json());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.goto(record);
  await page.getByRole('button', { name: '从反馈整理需求', exact: true }).click();
  await page.getByRole('button', { name: '带入需求分析', exact: true }).click();
  const { threadId } = await receipt.promise;
  await page.getByRole('button', { name: '返回客户反馈', exact: true }).click();
  await page.waitForURL(record);
  const lateReply = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/feedback-analysis'));
  release.resolve();
  assert.equal((await lateReply).status(), 201);
  await page.waitForLoadState('networkidle');
  assert.equal(page.url(), record);
  assert.deepEqual(app.store.thread('manager', threadId).feedbackIds, [feedback.id]);
  const history = await login('manager', browser);
  await history.getByRole('button', { name: '开始分析新需求' }).click();
  await history.getByRole('list', { name: '历史对话' }).getByText(feedback.data.nameZh, { exact: true }).click();
  const original = app.store.thread('manager', threadId).messages[0].content;
  await history.getByRole('log').getByText(original, { exact: true }).waitFor();
});

test('从客户反馈生成的分析能在需求池找回，跨浏览器删除后原链接失效', { timeout: 35_000 }, async t => {
  const { app, origin, browser, secondBrowser, login } = await workspace(t);
  const [manager, reviewer] = await Promise.all([login('manager', browser), login('manager', secondBrowser)]);
  const feedback = app.store.records().find(row => row.type === 'Feedback');
  await manager.goto(origin + '/#' + encodeURIComponent('record/' + feedback.id));
  await manager.getByRole('button', { name: '从反馈整理需求', exact: true }).click();
  const created = manager.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/feedback-analysis'));
  await manager.getByRole('button', { name: '带入需求分析', exact: true }).click();
  const response = await created;
  assert.equal(response.status(), 201);
  const { threadId } = await response.json();
  const source = app.store.thread('manager', threadId);
  assert.deepEqual(source.feedbackIds, [feedback.id]);
  const original = source.messages[0].content;
  const originalIn = page => page.getByRole('log').getByText(original, { exact: true });
  await originalIn(manager).waitFor();
  const direct = manager.url();
  await reviewer.getByRole('button', { name: '开始分析新需求' }).click();
  const history = reviewer.getByRole('list', { name: '历史对话' });
  await history.getByText(feedback.data.nameZh, { exact: true }).click();
  await originalIn(reviewer).waitFor();
  assert.match(decodeURIComponent(direct), new RegExp(threadId));
  const member = await login('member', secondBrowser);
  await member.goto(direct);
  await member.getByRole('heading', { name: '无法打开原对话' }).waitFor();
  assert.equal(await member.getByText(original, { exact: true }).count(), 0);
  assert.equal(await member.getByRole('textbox', { name: '需求或追问' }).count(), 0);
  const deleted = reviewer.waitForResponse(r => r.request().method() === 'DELETE' && r.url().endsWith(threadId));
  await history.getByRole('button', { name: '删除对话 · ' + feedback.data.nameZh }).click();
  assert.equal((await deleted).status(), 200);
  const missing = manager.waitForResponse(r => r.request().method() === 'GET' && r.url().endsWith('/requirement-analysis/' + threadId));
  await manager.reload();
  assert.equal((await missing).status(), 404);
  assert.equal(await originalIn(manager).count(), 0);
  assert.equal(app.store.records().find(row => row.id === feedback.id).data.description, feedback.data.description);
});

test('单次整理可从原日报、周报、申报、报价和治理记录阅读并删除办理历史', { timeout: 60_000 }, async t => {
  const { app, origin, browser, secondBrowser, login } = await workspace(t);
  const accounts = Object.fromEntries(await Promise.all(['manager', 'admin'].map(async name =>
    [name, await Promise.all([login(name, browser), login(name, secondBrowser)])])));
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const weekly = await (await accounts.manager[0].request.get(origin + '/api/weekly-review/project/PRJ-A')).json();
  const opportunity = 'REC-OPPORTUNITY-001', quote = 'REC-QUOTE-001';
  const row = app.store.records().find(item => item.id === quote);
  app.store.save([{ ...row, data: { ...row.data, forOpportunity: opportunity } }]);
  for (const [entry, action, capabilityId, scope] of [
    ['work', '帮我填日报', 'work-report.organize', day],
    ['record/PRJ-A', '整理项目周报', 'project-weekly-review', 'PRJ-A:' + weekly.period.start],
    ['record/APP-SW-012', '核对申报材料', 'application.note', 'APP-SW-012'],
    ['record/' + opportunity, '准备报价', 'quote.note', opportunity],
    ['record/' + quote, '调整报价草稿', 'quote.note', quote],
    ['record/REC-ENTITY-REFERENCE-001', '核对治理影响', 'governance.note', 'REC-ENTITY-REFERENCE-001'],
  ]) {
    const account = capabilityId === 'governance.note' ? 'admin' : 'manager';
    const [page, second] = accounts[account];
    const title = action + '的办理记录', original = '上次' + action + '采用的材料', output = '已核对' + scope;
    const { id } = saveAssistantRun(app.store, { id: account }, capabilityId, scope, title, { text: original }, { description: output });
    for (const client of [page, second]) {
      await client.goto(origin + '/#' + encodeURIComponent(entry));
      await client.getByRole('button', { name: action, exact: true }).first().click();
      const record = client.getByRole('region', { name: '办理记录', exact: true });
      const item = client.getByRole('list', { name: '助手办理历史' }).getByTitle(title, { exact: true });
      await item.waitFor();
      await checkPageHistory(client, client.locator('.history-business .panel').first(), action);
      await item.click();
      await record.getByText(original, { exact: true }).waitFor();
      await record.getByText(output, { exact: true }).waitFor();
    }
    await second.getByRole('button', { name: '删除对话 · ' + title }).click();
    await second.getByText(output, { exact: true }).waitFor({ state: 'detached' });
    await page.reload();
    await page.locator('details').filter({ has: page.getByText('助手办理历史', { exact: true }) }).getByText('暂无历史对话', { exact: true }).waitFor();
    assert.equal(app.store.thread(account, id), null);
  }
});
