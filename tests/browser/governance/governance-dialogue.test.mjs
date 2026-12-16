import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { currentAssistantUsage } from '../../../server/assistants/assistant-stream.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';

test('从治理映射问冲突、回查原字段并只修订一段核对说明', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const seed = () => {
    const records = seedRecords();
    const original = records.find(row => row.type === 'EntityReference');
    for (const [id, name, target] of [['GOV-ONE', '治理核对映射甲', 'PRJ-A'], ['GOV-TWO', '治理核对映射乙', 'PRJ-B']]) {
      records.push({ ...original, id, archived: false, frozen: false, updatedAt: new Date().toISOString(),
        data: { ...original.data, entityId: id, nameZh: name, sourceNamespace: '治理项目台账', sourceKey: 'XM-128', mapsToEntity: target, mappingStatus: 'Proposed' } });
    }
    return records;
  };
  const followUp = '刚才第一条映射的原始编号是什么？';
  const revise = '把项目台账的核对步骤单独列出来。';
  const changed = Promise.withResolvers(), finished = Promise.withResolvers();
  const run = async ({ assistantId, input, tools }) => {
    if (assistantId === 'governance-review') {
      currentAssistantUsage().prediction = revise;
      if (input.拟修改内容 === '核对导入的验收说明。') return { value: { note: '请先核对本行导入依据。' } };
      assert.match(input.原文, /保留首段。\n请复查编号。/u);
      return { value: { replacements: [{ original: '请复查编号。', replacement: '请对照项目台账核实外部编号。' }] } };
    }
    if (input.当前问题 === '这两条现在还冲突吗？') {
      const facts = input.本次办理依据 || input.已查办理依据[0];
      assert.equal(facts.冲突判定.存在冲突, false);
      const sourceIds = ['GOV-ONE', 'GOV-TWO'];
      return input.修订要求
        ? { value: { hasConflict: false, answer: '两条映射仍在，现已共同指向项目乙，本次没有身份映射冲突。', sourceIds } }
        : { value: { hasConflict: true, answer: '两个目标虽然一样，仍需撤销一条映射。', sourceIds } };
    }
    if (input.已有对话.length) {
      assert.match(input.已有对话.at(-1).content, /映射到两个项目/u);
      const data = await tools.find(tool => tool.name === 'read_business_check').execute({ recordId: 'GOV-ONE' });
      return { value: { hasConflict: true, answer: '第一条映射的原始来源编号是 ' + data.原始字段[0].字段.sourceKey, sourceIds: ['GOV-ONE'] } };
    }
    const conflict = input.本次办理依据.核对发现.find(item => item.问题 === '同一来源编号映射到不同对象');
    assert.ok(conflict.记录.includes('GOV-TWO'));
    const stream = currentAssistantUsage();
    stream.prediction = followUp;
    stream.delta('正在对照来源编号。');
    await changed.promise;
    stream.delta('两个项目的记录都已核对。');
    await finished.promise;
    return { value: { hasConflict: true, answer: '同一个来源编号映射到两个项目。', sourceIds: ['GOV-ONE', 'GOV-TWO'] } };
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password, governanceReviewRuntimeOptions: { run } });
  t.after(() => { changed.resolve(); finished.resolve(); return closeBrowserApp(app); });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { hasTouch: true });
  await page.goto('http://127.0.0.1:' + app.server.address().port);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await openSidebarItem(page, '数据与治理', '数据治理');
  await page.getByPlaceholder(/搜索.*名称、编号/u).fill('治理核对映射甲');
  await page.locator('[data-record-id="GOV-ONE"]').getByRole('button', { name: '核对治理影响' }).click();
  const question = page.getByRole('textbox', { name: '治理问题', exact: true });
  const desktop = page.viewportSize();
  for (const width of [390, desktop.width]) {
    await page.setViewportSize({ width, height: desktop.height });
    const size = await question.evaluate(field => {
      const panel = field.closest('section');
      const style = getComputedStyle(panel);
      return { viewport: document.documentElement.clientWidth, page: document.documentElement.scrollWidth,
        available: panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        input: field.getBoundingClientRect().width };
    });
    assert.ok(size.input >= size.available * 0.94 && size.input <= size.available + 1, JSON.stringify(size));
    assert.equal(size.page, size.viewport, '治理问答应在视口内完整显示');
  }
  const scope = page.getByRole('combobox', { name: '提问范围' });
  await scope.selectOption({ index: 1 });
  const activeFinding = await scope.inputValue();
  await question.fill('为什么这项映射有冲突？');
  await page.goBack();
  const governanceSearch = page.getByPlaceholder(/搜索.*名称、编号/u);
  await governanceSearch.fill('治理核对映射乙');
  await page.locator('[data-record-id="GOV-TWO"]').getByRole('button', { name: '核对治理影响' }).click();
  await question.waitFor();
  assert.equal(await question.inputValue(), '');
  await question.fill('单独核对映射乙的来源');
  await page.goBack();
  await governanceSearch.fill('治理核对映射甲');
  await page.locator('[data-record-id="GOV-ONE"]').getByRole('button', { name: '核对治理影响' }).click();
  await question.waitFor();
  assert.equal(await question.inputValue(), '为什么这项映射有冲突？');
  assert.equal(await scope.inputValue(), activeFinding);
  await question.fill('');
  await scope.selectOption('');
  await question.fill('为什么显示映射冲突？');
  await button('发送问题').click();
  await page.getByText('正在对照来源编号。', { exact: true }).waitFor();
  const person = app.store.records().find(record => record.type === 'Person');
  app.store.save([{ ...person, data: { ...person.data, nameZh: '其他业务经办人' }, version: person.version + 1 }]);
  changed.resolve();
  await page.getByText(/正在对照来源编号。两个项目的记录都已核对。/u).waitFor();
  finished.resolve();
  const log = page.getByRole('log', { name: '问答记录' });
  await log.getByText('同一个来源编号映射到两个项目。').waitFor();
  const composer = page.getByRole('textbox', { name: '继续追问', exact: true });
  assert.equal(await composer.getAttribute('placeholder'), followUp);
  assert.equal(await composer.inputValue(), '');
  await scope.selectOption({ index: 1 });
  assert.equal(await composer.getAttribute('placeholder'), '例如，哪两个来源字段发生冲突？');
  await scope.selectOption('');
  assert.equal(await composer.getAttribute('placeholder'), followUp);
  await composer.press('Tab');
  assert.equal(await composer.inputValue(), followUp);
  assert.equal(await log.locator('article').count(), 2);
  const ownQuestion = '请从原始项目台账核对第一条映射的来源编号。';
  await composer.fill(ownQuestion);
  await button('发送问题').click();
  await log.getByText(ownQuestion, { exact: true }).waitFor();
  await log.getByText('第一条映射的原始来源编号是 XM-128').waitFor();
  const popup = page.waitForEvent('popup');
  await log.getByLabel('回答出处').last().getByRole('link', { name: '治理核对映射甲' }).click();
  const source = await popup;
  await source.getByRole('heading', { level: 1, name: '治理核对映射甲' }).waitFor();
  await source.close();
  await button('新对话').click();
  assert.equal(await log.count(), 0);
  await page.reload();
  await page.getByLabel('治理问题').waitFor();
  assert.equal(await log.count(), 0);
  const savedConversation = button('为什么显示映射冲突？');
  await savedConversation.waitFor();
  assert.equal(await savedConversation.getAttribute('aria-current'), null);
  await savedConversation.click();
  await log.getByText('第一条映射的原始来源编号是 XM-128').waitFor();
  assert.equal(await savedConversation.getAttribute('aria-current'), 'true');
  assert.ok(await savedConversation.isVisible());
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    }, { once: true });
  });
  await log.getByRole('button', { name: '复制回复', exact: true }).last().click();
  const copied = await page.locator('body').getAttribute('data-copied');
  assert.match(copied, /第一条映射的原始来源编号是 XM-128/u);
  assert.match(copied, /治理核对映射甲 · http:\/\/127\.0\.0\.1:\d+\/#record%2FGOV-ONE/u);
  await page.getByLabel('拟映射对象').selectOption('PRJ-B');
  await page.getByLabel('拟修改内容').fill('按原始台账核对来源编号。');
  await page.getByLabel('核对说明', { exact: true }).fill('保留首段。\n请复查编号。');
  await page.getByLabel('说明修改意见').fill('只改第二段，要求对照原台账。');
  await button('按意见修改核对说明').click();
  await button('拟订核对说明').waitFor();
  assert.equal(await page.getByLabel('核对说明', { exact: true }).inputValue(), '保留首段。\n请对照项目台账核实外部编号。');
  const preparation = page.locator('form').filter({ has: page.getByLabel('核对说明', { exact: true }) });
  const revision = preparation.getByLabel('说明修改意见', { exact: true });
  assert.equal(await revision.getAttribute('placeholder'), revise);
  await preparation.getByRole('button', { name: '采用追问建议', exact: true }).tap();
  assert.equal(await revision.inputValue(), revise);
  assert.equal(await page.getByLabel('继续追问', { exact: true }).inputValue(), '');
  await revision.fill('');
  const vote = preparation.getByRole('button', { name: '点赞', exact: true });
  await vote.click();
  await page.waitForFunction(() => document.querySelector('form [aria-label="点赞"][aria-pressed="true"]') !== null);
  await page.getByRole('button', { name: '拟订治理说明', exact: false }).first().click();
  const runHistory = page.getByRole('region', { name: '办理记录' });
  await runHistory.getByText('保留首段。\n请对照项目台账核实外部编号。').waitFor();
  assert.equal(await runHistory.getByRole('button', { name: '点赞', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(app.store.records().find(row => row.id === 'GOV-ONE').version, 1);
  // 首次办理已提交，但浏览器没有收到回执。重试取回原回执后再模拟列表刷新失败。
  const attempts = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/governance-review/save')) attempts.push(request.postDataJSON().requestId);
  });
  await page.route('**/api/governance-review/save', async route => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await button('保存核对结果').click();
  await page.getByRole('alert').filter({ hasText: '暂未收到办理结果' }).waitFor();
  const committed = app.store.records().find(row => row.id === 'GOV-ONE');
  assert.equal(committed.version, 2);
  await page.route('**/api/state?includeAudit=0&compactKnowledge=1', route => route.abort(), { times: 1 });
  const retry = page.waitForResponse(response => response.url().endsWith('/api/governance-review/save'));
  await button('保存核对结果').click();
  assert.equal((await (await retry).json()).replayed, true);
  await page.getByRole('heading', { level: 1, name: '治理核对映射甲' }).waitFor();
  await button('重新读取').click();
  await button('重新读取').waitFor({ state: 'hidden' });
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  const saved = app.store.records().find(row => row.id === 'GOV-ONE');
  assert.deepEqual(saved, committed);
  assert.equal(saved.data.mapsToEntity, 'PRJ-B');
  const evidence = app.store.records().find(row => row.id === saved.data.supportedBy.at(-1));
  assert.ok(evidence.frozen);
  assert.match(evidence.data.description, /保留首段。\n请对照项目台账核实外部编号。/u);
  await button('核对治理影响').click();
  await page.getByLabel('治理问题').fill('这两条现在还冲突吗？');
  await button('发送问题').click();
  await log.getByText('两条映射仍在，现已共同指向项目乙，本次没有身份映射冲突。').waitFor();
  assert.equal(await log.getByText('两个目标虽然一样，仍需撤销一条映射。').count(), 0);
  await button('数据管理').click();
  await page.getByLabel('导入内容').fill(JSON.stringify([
    { id: 'GOV-IMPORT-1', type: 'Requirement', data: { entityId: 'GOV-IMPORT-1', nameZh: '第一条验收规则' } },
    { id: 'GOV-IMPORT-2', type: 'Requirement', data: { entityId: 'GOV-IMPORT-2', nameZh: '第二条验收规则' } },
  ]));
  await button('检查导入文件').click();
  await page.getByLabel('待核对记录').selectOption({ label: '第 1 行 · 第一条验收规则' });
  await button('核对治理影响').first().click();
  await page.getByLabel('拟修改内容').fill('核对导入的验收说明。');
  await button('拟订核对说明').click();
  const history = page.getByRole('list', { name: '助手办理历史', exact: true });
  await history.getByRole('button', { name: /^拟订治理说明/u }).click();
  await page.getByRole('region', { name: '办理记录' }).getByText('请先核对本行导入依据。', { exact: true }).waitFor();
  await button('返回导入预检').click();
  await page.getByLabel('待核对记录').selectOption({ label: '第 2 行 · 第二条验收规则' });
  await button('核对治理影响').first().click();
  await page.getByText('暂无历史对话', { exact: true }).last().waitFor();
  assert.equal(await history.getByRole('button', { name: /^拟订治理说明/u }).count(), 0);
  await button('返回导入预检').click();
  await button('核对治理影响').last().click();
  await page.getByRole('heading', { name: '核对治理影响', exact: true }).waitFor();
  assert.equal(await history.getByRole('button', { name: /^拟订治理说明/u }).count(), 0);
});
