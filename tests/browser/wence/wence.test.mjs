import { memoryIntentFixture, memoryTestBackend } from '../../fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { expandSidebarGroup, openSidebarItem } from '../fixtures/sidebar.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { passwordCredentials } from '../../../server/storage/store.mjs';
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';
import { staffingWeek } from '../../fixtures/wence-staffing.mjs';

test('问策逐轮复制正文和办理入口，链接能重新打开个人记忆和知识草稿', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ memoryBackend: memoryTestBackend(), filename: ':memory:', initialAdmin: { username: 'admin' }, initialPassword: password,
    seed: () => seedRecords().map(item => item.id === 'ORG-RD' ? { ...item, data: { ...item.data, nameZh: '研发中心' } } : item),
    workbenchRuntimeOptions: { intentRun: memoryIntentFixture },
    wenceRuntimeOptions: { run: async ({ input, systemPrompt }) => ({ value: {
      message: input.问题 === '帮我准备下次例会提纲。' && systemPrompt.includes('先列需要我拍板的事项')
        ? '一、需要我拍板的事项' : '这是只有正文的答复。', referenceIds: [],
    } }) } });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '我的工作台', exact: true }).click();
  const workbench = page.getByRole('textbox', { name: '向工作助手提问' });
  await workbench.fill('以后准备周会材料时，先列需要我拍板的事项。');
  await workbench.press('Enter');
  await page.getByRole('log').getByText(/已记住.*先列需要我拍板的事项/u).waitFor();
  await openSidebarItem(page, '平台能力', '问策Agent');
  const question = page.getByLabel('向问策Agent 提问', { exact: true });
  const dialogue = page.getByRole('log', { name: '对话消息' });
  const memoryText = '看项目时先列出交付风险';
  const knowledgeTitle = '周报第一段须写明交付验收依据';
  for (const [input, result] of [
    ['请记住' + memoryText, '已记住「' + memoryText + '」。'],
    [knowledgeTitle + '，这是研发中心统一要求', '已起草《' + knowledgeTitle + '》，打开草稿即可提交确认。'],
    ['这个页面有什么用途？', '这是只有正文的答复。'],
  ]) {
    await question.fill(input);
    await question.press('Enter');
    await dialogue.getByText(result, { exact: true }).waitFor();
  }
  await question.fill('帮我准备下次例会提纲。');
  await question.press('Enter');
  await dialogue.getByText('一、需要我拍板的事项', { exact: true }).waitFor();
  await page.reload();
  const copy = dialogue.getByRole('button', { name: '复制回复', exact: true });
  const copied = [];
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    });
  });
  for (const i of [0, 1, 2]) {
    await copy.nth(i).click();
    copied.push(await page.locator('body').getAttribute('data-copied'));
  }
  assert.equal(copied[0], '已记住「' + memoryText + '」。\n\n办理入口\n我的记忆 · ' + origin + '/#personal-memory');
  assert.match(copied[1], /打开待提交的知识草稿 · http:\/\/127\.0\.0\.1:\d+\/#knowledge-library%3Fentry%3DKnowledgeItem-/u);
  assert.doesNotMatch(copied[1], /我的记忆/u);
  assert.equal(copied[2], '这是只有正文的答复。');
  for (const [answer, heading] of [[copied[0], '我的记忆'], [copied[1], knowledgeTitle]]) {
    await page.goto(answer.split(' · ').at(-1));
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
  }
});

test('问策打开登录后新登记的原件', { timeout: 25_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const realId = 'WENCE-NEW-ALGORITHM-EVIDENCE';
  const restrictedId = 'WENCE-RESTRICTED-ALGORITHM-EVIDENCE';
  const title = '算法评测记录原文';
  const body = '同一版本的输出数量与留存口径已核对。';
  const row = (id, type, fields) => ({ id, type, version: 1, data: { entityId: id, nameZh: id, ...fields } });
  const evaluation = row('WENCE-ALGORITHM-RESULT', 'TestResult', { resultOfExecution: 'WENCE-ALGORITHM-EXECUTION', resultCode: 'Pass' });
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' }, seed: () => [
    ...seedRecords().map(item => item.id === 'ORG-RD' ? { ...item, data: { ...item.data, nameZh: '研发中心' } } : item),
    row('WENCE-ALGORITHM-DEPT', 'OrganizationalUnit', { nameZh: '算法部', orgUnitOf: 'ORG-RD' }),
    row('WENCE-ALGORITHM-LEAD', 'Person', { businessCode: ['A12719'], belongsToOrg: ['WENCE-ALGORITHM-DEPT'] }),
    row('WENCE-ALGORITHM-POSITION', 'Position', { nameZh: '经理' }),
    row('WENCE-ALGORITHM-EMPLOYMENT', 'Employment', { assignmentAgent: 'WENCE-ALGORITHM-LEAD', employmentUnit: 'WENCE-ALGORITHM-DEPT',
      holdsPosition: 'WENCE-ALGORITHM-POSITION', effectiveFrom: '2024-01-01' }),
    row('WENCE-ALGORITHM-EXECUTION', 'TestExecution', { participatedBy: ['WENCE-ALGORITHM-LEAD'] }),
    evaluation,
  ], wenceRuntimeOptions: { run: async ({ tools }) => {
    const read = tools.find(item => item.name === 'read_center_record');
    assert.equal((await read.execute({ id: restrictedId })).found, false);
    const evidence = await read.execute({ id: realId });
    assert.ok(Object.values(evidence.fields).includes(body));
    return { value: { message: '已核对评测原文。', referenceIds: [evidence.id] } };
  } } });
  t.after(() => closeBrowserApp(app));
  const { salt, hash } = await passwordCredentials(password);
  app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash,managementOrgId) VALUES (?,?,?,?,?,?,?)')
    .run('wence-algorithm', '隔离算法负责人', 'manager', 'WENCE-ALGORITHM-LEAD', salt, hash, 'WENCE-ALGORITHM-DEPT');
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const page = await returningUserPage(browser, app);
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('wence-algorithm');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await openSidebarItem(page, '平台能力', '问策Agent');
  await page.getByRole('list', { name: '提问示例' }).waitFor();
  app.store.save([
    row(realId, 'DocumentVersion', { nameZh: title, description: body }),
    row(restrictedId, 'DocumentVersion', { nameZh: '受限的评测原文', securityLevel: 'restricted', ownedBy: 'PERSON-CHEN' }),
    { ...evaluation, data: { ...evaluation.data, supportedBy: [realId, restrictedId] } },
  ]);
  assert.equal((await page.request.get(origin + '/api/records/' + realId)).status(), 200);
  assert.equal((await page.request.get(origin + '/api/records/' + restrictedId)).status(), 404);
  const question = page.getByLabel('向问策Agent 提问', { exact: true });
  await question.fill('打开本部新登记的评测依据。');
  await question.press('Enter');
  let documentLoads = 0;
  page.on('request', request => { if (request.resourceType() === 'document') documentLoads++; });
  await page.getByRole('log', { name: '对话消息' }).getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor({ timeout: 3_000 });
  await page.getByText(body, { exact: true }).first().waitFor({ timeout: 3_000 });
  assert.equal(documentLoads, 0);
  await page.goto(origin + '/#record/' + restrictedId);
  await page.getByRole('heading', { name: '暂时无法打开此记录' }).waitFor();
  assert.equal(await page.getByText('受限的评测原文').count(), 0);
});

test('问策Agent 的导航、示例、连续追问和出处', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const firstAnswer = Promise.withResolvers();
  const stopReceived = Promise.withResolvers();
  const pendingQuestion = '核对下一版预算';
  const partial = '正在核对的预算条目';
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' }, seed: () => [
    ...seedRecords().map(item => item.id === 'ORG-RD' ? { ...item, data: { ...item.data, nameZh: '研发中心' } } : item),
    ...staffingWeek('ORG-RD'),
    { id: 'WENCE-TEST-PROJECT', type: 'Project', version: 1, data: { nameZh: '巡检项目', belongsToOrg: 'ORG-RD', description: '发布前完成回归核对' } },
  ], wenceRuntimeOptions: { run: async ({ input, tools }) => {
    const stream = currentAssistantStream();
    if (input.问题.includes('排期核对组') || input.问题.includes('借调周宁')) {
      const follow = input.问题.includes('借调周宁');
      if (follow) assert.ok(input.对话.some(turn => turn.message.includes('在岗2人')));
      const facts = await tools.find(item => item.name === 'read_center_staffing').execute({
        asOf: '2026-11-25', from: '2026-11-23', through: '2026-11-27', organizationId: '排期核对组',
        ...(follow && { personId: 'WENCE-STAFF-A' }),
      }, { callId: 'staff' });
      const person = facts.staffing.find(item => item.id === 'WENCE-STAFF-A');
      const project = person.affectedProjects[0];
      return { value: { message: follow ? `借调须核对${project.title}，待核实空档${person.candidateGapHours}人时。`
        : `组内在岗${facts.confirmedPeople}人，周宁已排${person.bookedHours}人时。`,
      referenceIds: follow ? [project.id, 'WENCE-STAFF-TASK'] : ['WENCE-STAFF-ALLOCATION', 'WENCE-STAFF-LOG'] } };
    }
    if (input.问题 === pendingQuestion) {
      stream.status('正在查看预算条目');
      stream.delta(partial);
      await new Promise(resolve => stream.signal.addEventListener('abort', resolve, { once: true }));
      stopReceived.resolve();
      throw Object.assign(new Error('本轮已停止'), { status: 409 });
    }
    const result = await tools.find(item => item.name === 'read_center_record').execute({ id: 'WENCE-TEST-PROJECT' }, { callId: 'browser-project' });
    const followUp = input.对话.some(item => item.message.includes('发布前完成回归核对'));
    stream.status(followUp ? '正在整理例会事项' : '正在核对交付安排');
    if (!followUp) {
      stream.delta(result.title);
      await firstAnswer.promise;
    }
    return { value: { message: followUp ? '列入周会：发布前完成回归核对。\n\n- 核对联调回执\n- 确认交付依据' : result.title + '需要发布前完成回归核对。', referenceIds: ['WENCE-TEST-PROJECT'] } };
  } } });
  t.after(() => {
    firstAnswer.resolve();
    app.server.closeAllConnections();
    return app.close();
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function login(username) {
    const page = await returningUserPage(browser, app);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    return page;
  }
  const member = await login('member');
  await expandSidebarGroup(member, '平台能力');
  assert.equal(await member.getByRole('navigation').getByRole('button', { name: '问策Agent', exact: true }).count(), 0);
  await member.goto(origin + '/#wence');
  await member.getByText('当前账号无法打开此页面').waitFor();
  const admin = await login('admin');
  await admin.setViewportSize({ width: 1366, height: 768 });
  await openSidebarItem(admin, '平台能力', '问策Agent');
  const choices = admin.getByRole('list', { name: '提问示例' });
  await choices.waitFor();
  assert.equal(await choices.getByRole('button').count(), 6);
  const question = admin.getByLabel('向问策Agent 提问', { exact: true });
  const send = admin.getByRole('button', { name: '发送', exact: true });
  const checkComposer = async () => {
    const exampleBox = await choices.boundingBox();
    const questionBox = await question.boundingBox();
    const sendBox = await send.boundingBox();
    assert.equal(await send.innerText(), '', '发送按钮仅显示图标');
    assert.ok(sendBox.width === sendBox.height && sendBox.width >= 44);
    assert.ok(sendBox.y >= questionBox.y + questionBox.height - 1, '发送位于输入区下方');
    assert.ok(exampleBox.y + exampleBox.height <= questionBox.y, '提问示例应在输入框之前');
    for (const { y, height } of [questionBox, sendBox]) {
      assert.ok(y >= 0 && y + height <= admin.viewportSize().height, '输入框和发送按钮应完整显示在首屏');
    }
    return sendBox;
  };
  await checkComposer();
  await choices.getByRole('button', { name: /交付与质量/u }).click();
  assert.match(await question.inputValue(), /协调/u);
  await question.fill('巡检交付有何风险？');
  await question.press('Enter');
  const dialogue = admin.getByRole('log', { name: '对话消息' });
  await dialogue.getByText('巡检项目', { exact: true }).waitFor();
  assert.equal(await dialogue.getByRole('button', { name: '巡检项目' }).count(), 0);
  assert.equal(await admin.locator('.wence-form').getByRole('button', { name: '停止接收' }).isVisible(), true);
  assert.equal(await admin.getByRole('button', { name: '停止接收' }).count(), 1);
  assert.equal(await admin.locator('.wence-form .lucide-square').count(), 1);
  const traces = dialogue.locator('details.assistant-process-trace');
  const firstTrace = traces.first();
  assert.equal(await firstTrace.getAttribute('open'), null);
  await firstTrace.locator('summary').press('Enter');
  await firstTrace.locator('li').filter({ hasText: '正在核对交付安排' }).waitFor();
  firstAnswer.resolve();
  await dialogue.getByText('巡检项目需要发布前完成回归核对。').waitFor();
  assert.equal(await traces.count(), 1);
  assert.equal(await firstTrace.getAttribute('open'), null);
  await firstTrace.locator('summary').click();
  const firstSteps = await firstTrace.locator('li').allTextContents();
  assert.ok(firstSteps.length >= 2);
  await openSidebarItem(admin, '平台能力', '问策Agent');
  await choices.waitFor();
  const historyPanel = admin.getByRole('complementary', { name: '历史对话' });
  const history = historyPanel.locator('details[open]');
  const historyList = history.getByRole('list');
  await historyList.waitFor();
  const singleHistoryHeight = (await historyList.boundingBox()).height;
  assert.ok(singleHistoryHeight < 100, '单条历史应按内容高度展示');
  assert.equal(await history.locator('[aria-current="true"]').count(), 0);
  await history.getByRole('button', { name: /^巡检交付有何风险/u }).click();
  await question.fill('把刚才那条列入周会');
  await question.press('Enter');
  await dialogue.locator('.wence-turn.assistant').getByText('列入周会：发布前完成回归核对。').waitFor();
  assert.equal(await traces.count(), 2);
  assert.equal(await firstTrace.getAttribute('open'), null);
  await firstTrace.locator('summary').press('Space');
  assert.deepEqual(await firstTrace.locator('li').allTextContents(), firstSteps);
  await traces.last().locator('summary').click();
  await traces.last().locator('li').filter({ hasText: '正在整理例会事项' }).waitFor();
  assert.equal(await traces.last().locator('li').filter({ hasText: '正在核对交付安排' }).count(), 0);
  const replyList = dialogue.locator('.assistant-reply-body > ul');
  assert.equal(await replyList.getByRole('listitem').count(), 2);
  assert.notEqual(await replyList.evaluate(list => getComputedStyle(list).listStyleType), 'none');
  await admin.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.addEventListener('copy', event => {
      document.body.dataset.copied = document.activeElement.value;
      event.preventDefault();
    }, { once: true });
  });
  await dialogue.getByRole('button', { name: '复制回复', exact: true }).last().click();
  assert.match(await admin.locator('body').getAttribute('data-copied'),
    /核对联调回执[\s\S]*确认交付依据[\s\S]*业务依据[\s\S]*巡检项目/u);
  await dialogue.getByRole('button', { name: '巡检项目', exact: true }).last().click();
  await admin.getByRole('heading', { name: '巡检项目', exact: true }).first().waitFor();
  assert.match(admin.url(), /conversation/u);
  await admin.goBack();
  await dialogue.getByText('列入周会：发布前完成回归核对。').waitFor();
  await admin.setViewportSize({ width: 360, height: 810 });
  await admin.goto(origin + '/#wence');
  await choices.waitFor();
  assert.equal(await choices.evaluate(list => getComputedStyle(list).gridTemplateColumns.split(' ').length), 2);
  assert.equal(await choices.getByRole('button').count(), 6);
  const mobileSend = await checkComposer();
  assert.ok(mobileSend.y + mobileSend.height < (await history.boundingBox()).y);
  await question.fill(pendingQuestion);
  await question.press('Enter');
  await dialogue.getByText(partial, { exact: true }).waitFor();
  const stop = admin.locator('.wence-form').getByRole('button', { name: '停止接收' });
  await stop.focus();
  await stop.press('Enter');
  await stopReceived.promise;
  await dialogue.getByText('已停止接收', { exact: true }).waitFor();
  await firstTrace.locator('summary').click();
  await firstTrace.locator('li').filter({ hasText: '正在查看预算条目' }).waitFor();
  assert.equal(await question.inputValue(), pendingQuestion);
  assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth), 360);
  await history.getByRole('button', { name: /^巡检交付有何风险/u }).click();
  await dialogue.getByText('列入周会：发布前完成回归核对。').waitFor();
  assert.equal(await dialogue.getByText(partial, { exact: true }).count(), 0);
  admin.once('dialog', dialog => dialog.accept());
  await history.getByRole('button', { name: '删除对话 · 巡检交付有何风险？', exact: true }).click();
  await history.getByText('暂无历史对话', { exact: true }).waitFor();

  await choices.getByRole('button', { name: /团队调度/u }).click();
  await question.fill('排期核对组这周有多少人在岗、谁排了多少工时？');
  await question.press('Enter');
  await dialogue.getByText('组内在岗2人，周宁已排24人时。').waitFor();
  await firstTrace.locator('summary').click();
  const teamStep = firstTrace.locator('li').filter({ hasText: '已核对人员的应出勤时间、已有排期和请假' });
  await teamStep.waitFor();
  assert.match(await teamStep.innerText(), /查阅资料[\s\S]*出勤日历[\s\S]*处理方式[\s\S]*2026-11-23 至 2026-11-27[\s\S]*排期核对组/u);
  assert.match(await teamStep.innerText(), /处理结果[\s\S]*2 名/u);
  await question.fill('如果借调周宁，哪个项目会受影响、还要确认多少时间？');
  await question.press('Enter');
  await dialogue.getByText('借调须核对排期核对项目，待核实空档16人时。').waitFor();
  await traces.last().locator('summary').click();
  const personStep = traces.last().locator('li').filter({ hasText: '已核对这位同事的排期和关联项目' });
  await personStep.waitFor();
  const completed = await personStep.innerText();
  assert.match(completed, /关联路径[\s\S]*接口联验[\s\S]*排期核对项目/u);
  assert.match(completed, /处理结果[\s\S]*24 人时[\s\S]*16 人时/u);
  assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth), 360);
  assert.doesNotMatch(await traces.last().innerText(), /read_center_staffing|personId|WENCE-STAFF/u);
  await admin.reload();
  await dialogue.getByText('借调须核对排期核对项目，待核实空档16人时。').waitFor();
  assert.equal(await traces.last().getAttribute('open'), null);
  await traces.last().locator('summary').click();
  assert.equal(await personStep.innerText(), completed);
  await dialogue.getByRole('button', { name: '排期核对项目', exact: true }).click();
  await admin.getByRole('heading', { name: '排期核对项目', exact: true }).first().waitFor();
  await admin.goto(origin + '/#wence');
  await choices.waitFor();

  const threads = Array.from({ length: 30 }, (_, index) => ({
    id: 'thread-' + (index + 1),
    title: '交付进度与历史决策 ' + (index + 1),
    updatedAt: '2026-11-26T09:00:00.000Z',
  }));
  const centerProfile = { role: 'center', label: '研发中心', projectFinance: false };
  await admin.route('**/api/wence', route => route.fulfill({ json: { threads, next: null, profile: centerProfile } }));
  await admin.setViewportSize({ width: 1366, height: 768 });
  await admin.reload();
  await history.getByText(threads[0].title, { exact: true }).waitFor();
  await checkComposer();
  assert.equal(await historyPanel.evaluate(panel => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const listTop = panel.querySelector('ul').getBoundingClientRect().top - panel.getBoundingClientRect().top;
    const available = panel.clientHeight - listTop - parseFloat(getComputedStyle(panel).paddingBottom);
    return available > 12 * rem && panel.scrollHeight > panel.clientHeight && getComputedStyle(panel).overflowY === 'auto';
  }), true, '桌面历史应使用更高的空间，长列表可内部滚动');

  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.reload();
  await history.getByText(threads[0].title, { exact: true }).waitFor();
  const sendBox = await checkComposer();
  assert.ok(sendBox.y + sendBox.height < (await history.boundingBox()).y);
  assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth), 390);

  await t.test('分岗首页响应服务端视角，示例只填草稿', async () => {
    let profile = centerProfile;
    let chats = 0;
    const uiErrors = [];
    admin.on('pageerror', error => uiErrors.push(error.message));
    await admin.route('**/api/wence/chat', route => { chats++; return route.abort(); });
    await admin.route('**/api/wence', route => route.fulfill({ json: { threads: [], next: null, profile } }));
    const roles = [
      ['knowledge', '总监办 · 知识维护', '哪些已发布知识需要复核版本？'],
      ['ip', '知识产权部 · 申报与补正', '本月哪些申报需要先处理？'],
      ['quality', '测试部 · 版本质量与回归', '哪些版本的发布还受缺陷阻塞？'],
      ['algorithm', '算法部 · 评测与交付', '哪项算法交付受评测阻塞？'],
      ['product', '产品部 · 我负责的产品', '我负责的产品中，哪些需求反复出现？'],
      ['project', '研发一部 · 我负责的项目', '这个项目还有哪些工时待确认？'],
      ['project', '研发二部 · 我负责的项目', '当前项目的已确认成本接近预算了吗？', true],
    ];
    for (const [role, label, example, projectFinance = false] of roles) {
      profile = { role, label, projectFinance };
      await admin.setViewportSize({ width: 1366, height: 768 });
      await admin.reload();
      await admin.getByText(label, { exact: true }).waitFor();
      assert.equal(await choices.getByRole('button').count(), 6);
      assert.equal(await choices.getByRole('button', { name: /团队调度/u }).count(), 0);
      assert.equal(await choices.getByRole('button', { name: /项目预算/u }).count(), Number(projectFinance));
      await checkComposer();
      await admin.setViewportSize({ width: 360, height: 810 });
      await checkComposer();
      assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth), 360);
      await choices.getByRole('button', { name: new RegExp(example, 'u') }).click();
      assert.equal(await question.inputValue(), example);
      assert.ok(await question.evaluate(input => input === document.activeElement));
      await question.fill('我需要核对实际业务依据。');
      assert.equal(await question.inputValue(), '我需要核对实际业务依据。');
    }
    assert.equal(chats, 0);
    assert.deepEqual(uiErrors, []);
  });

  await t.test('查看岗位范围内的证据可返回原对话', async () => {
    const id = 'wence-browser-evidence';
    const title = '质量联验记录';
    const thread = { id: 'evidence-browser-thread', messages: [{ id: 'evidence-turn', role: 'assistant', message: '已核对交付质量。',
      references: [{ id, title, route: 'wence?evidence=' + id }] }] };
    await admin.route('**/api/wence?evidenceId=' + id, route => route.fulfill({ json: { evidence: {
      id, title, type: '测试执行', fields: { 执行结果: '通过', 关联项目: [{ id: 'wence-test-project', title: '巡检项目' }] },
    } } }));
    await admin.route('**/api/wence?threadId=' + thread.id, route => route.fulfill({ json: { thread } }));
    await admin.goto(origin + '/#' + encodeURIComponent('wence?conversation=' + thread.id));
    await question.fill('我正在准备下一轮追问。');
    const reference = dialogue.getByRole('button', { name: title });
    await reference.focus();
    assert.equal(await traces.count(), 0, '旧回复只展示当时保存的信息');
    await reference.press('Enter');
    const evidence = admin.getByRole('region', { name: '业务依据' });
    const heading = evidence.getByRole('heading', { name: title });
    await heading.waitFor();
    assert.match(decodeURIComponent(new URL(admin.url()).hash), new RegExp('conversation=' + thread.id));
    assert.ok(await heading.evaluate(element => element === document.activeElement));
    assert.equal(await evidence.getByText('通过', { exact: true }).count(), 1);
    assert.equal(await evidence.getByText('巡检项目', { exact: true }).count(), 1);
    const back = evidence.getByRole('button', { name: '返回对话' });
    await back.focus();
    await back.press('Enter');
    await reference.waitFor();
    assert.equal(await question.inputValue(), '我正在准备下一轮追问。');
    assert.ok(await question.evaluate(element => element === document.activeElement));
  });
});
