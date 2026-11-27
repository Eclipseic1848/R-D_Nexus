import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { currentAssistantStream } from '../server/assistant-stream.mjs';
import { createApp } from '../server/index.mjs';
import { passwordCredentials } from '../server/store.mjs';

const row = (id, type, data) => ({ id, type, version: 1, data: { nameZh: id, ...data } });
const nominees = [
  ['A00007', '总监办', '首席知识官', 'knowledge'],
  ['A01665', '测试部', '经理', 'quality'],
  ['A02148', '知识产权部', '经理', 'ip'],
  ['A03983', '产品部', '产品总监', 'product'],
  ['A06626', '研发二部', '经理', 'project'],
  ['A10851', '研发一部', '经理', 'project'],
  ['A12719', '算法部', '经理', 'algorithm'],
  ['A09454', '产品部', '产品总监', 'product'],
];
const recordQuestion = {
  Product: '这些产品中，我负责哪条产品线？',
  TestPlan: '我需要跟进哪些回归计划？',
  ApplicationCase: '我需要办理哪些申报？',
  Project: '我负责哪些项目？',
  Task: '算法评测有哪些待办工作？',
  KnowledgeItem: '已发布了哪些复盘口径？',
};
const followupQuestion = '打开刚才核对的出处，告诉我相关记录名称。';

test('问策入口按十个指定账号与当前任职授权，中心知识发布单独校验', async t => {
  const password = randomBytes(18).toString('base64url');
  let pauseProductLookup;
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'center-admin', name: '系统管理员' },
    wenceRuntimeOptions: { run: async ({ input, tools }) => {
      assert.equal(tools.some(item => item.name === 'read_individual_compensation'), false);
      assert.equal(tools.some(item => item.name === 'read_center_finance'), false);
      const type = Object.keys(recordQuestion).find(type => recordQuestion[type] === input.问题);
      if (type) {
        const find = tools.find(item => item.name === 'find_center_records');
        const result = await find.execute({ type }, { callId: 'business-scope' });
        const names = result.records.map(item => item.title).join('、');
        if (pauseProductLookup) {
          const stream = currentAssistantStream();
          stream.status('正在核对产品归属');
          await pauseProductLookup();
          stream.delta(names);
        }
        return { value: { message: '可核对 ' + names + '。', referenceIds: result.records.map(item => item.id) } };
      }
      assert.equal(input.问题, followupQuestion);
      const [reference] = input.对话.at(-1).references;
      const read = tools.find(item => item.name === 'read_center_record');
      const item = await read.execute({ id: reference.id }, { callId: 'business-detail' });
      return { value: { message: '出处为「' + item.title + '」。', referenceIds: [reference.id] } };
    } },
  });
  t.after(() => app.close());
  const { salt, hash } = await passwordCredentials(password);
  const insert = app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash,managementOrgId) VALUES (?,?,?,?,?,?,?)');
  const assign = (username, role, personId, department) => insert.run(username, username, role, personId, salt, hash, department);
  const person = code => 'fixture-person-' + code;
  const employment = code => 'fixture-employment-' + code;
  const center = 'fixture-center';
  const status = 'fixture-confirmed';
  const designated = [...nominees, ['A99999', '产品部', '产品总监', 'product']];
  app.store.save([
    row(center, 'OrganizationalUnit', { nameZh: '研发中心' }),
    row(status, 'ControlledConcept', { nameZh: '已确认' }),
    ...[...new Set(designated.map(([, department]) => department))]
      .map(department => row(department, 'OrganizationalUnit', { orgUnitOf: center })),
    ...[...new Set(designated.map(([, , title]) => title))].map(title => row(title, 'Position', {})),
    ...designated.flatMap(([code, department, title]) => [
      row(person(code), 'Person', { nameZh: '隔离验收人员 ' + code, businessCode: ['记录编号-' + code, code], belongsToOrg: [department] }),
      row(employment(code), 'Employment', {
        assignmentAgent: person(code), employmentUnit: department, holdsPosition: title,
        currentStatus: status, effectiveFrom: '2024-01-01',
      }),
    ]),
    row('fixture-director', 'Person', { belongsToOrg: ['总监办'] }),
    row('fixture-other-admin', 'Person', { belongsToOrg: ['产品部'] }),
    row('fixture-member', 'Person', { belongsToOrg: ['产品部'] }),
    row('fixture-product-one', 'Product', { nameZh: '甲产品', ownedBy: person('A03983'), belongsToOrg: ['产品部'],
      description: '面向现场巡检', unitPrice: 91234 }),
    row('fixture-product-two', 'Product', { nameZh: '乙产品', ownedBy: person('A09454'), belongsToOrg: ['产品部'] }),
    row('fixture-product-unassigned', 'Product', { nameZh: '待分配产品', belongsToOrg: ['产品部'] }),
    row('fixture-test-plan', 'TestPlan', { nameZh: '本部回归安排', ownedBy: person('A01665') }),
    row('fixture-ip-case', 'ApplicationCase', { nameZh: '软著申报', ownedBy: person('A02148') }),
    row('fixture-project-two', 'Project', { nameZh: '巡检协同', ownedBy: person('A06626') }),
    row('fixture-project-one', 'Project', { nameZh: '作业交付', ownedBy: person('A10851') }),
    row('fixture-algorithm-task', 'Task', { nameZh: '评测复核', ownedBy: person('A12719') }),
  ]);
  for (const [code, department, , profile] of designated) {
    assign(code, profile === 'knowledge' ? 'member' : 'manager', person(code), department);
  }
  assign('lipengbo', 'director', 'fixture-director', center);
  assign('other-admin', 'admin', 'fixture-other-admin', null);
  assign('other-member', 'member', 'fixture-member', null);

  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function login(username) {
    let cookie = '';
    const request = async (path, { body, expected = 200, sse = false, method = body === undefined ? 'GET' : 'POST' } = {}) => {
      const response = await fetch(origin + '/api/' + path, {
        method, headers: { cookie, Origin: origin, 'Content-Type': 'application/json', ...(sse && { Accept: 'text/event-stream' }) },
        body: JSON.stringify(body),
      });
      const result = sse ? await response.text() : await response.json();
      assert.equal(response.status, expected, username + ' ' + method + ' ' + path + ' ' + JSON.stringify(result));
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      return result;
    };
    await request('login', { body: { username, password } });
    return request;
  }
  const centerAdmin = await login('center-admin');
  const director = await login('lipengbo');
  for (const request of [centerAdmin, director]) {
    assert.equal((await request('state')).canUseWence, true);
    assert.equal((await request('wence')).profile.role, 'center');
  }

  const requests = new Map();
  for (const [code, department, , role] of nominees) {
    const request = await login(code);
    requests.set(code, request);
    assert.equal((await request('state')).canUseWence, true);
    const { profile, threads } = await request('wence');
    assert.equal(profile.role, role);
    assert.ok(profile.label.includes(department));
    assert.deepEqual(threads, []);
  }
  for (const username of ['A99999', 'other-admin', 'other-member']) {
    const request = await login(username);
    assert.equal((await request('state')).canUseWence, false);
    await request('wence', { expected: 403 });
    await request('wence/chat', { body: { message: '核对中心资料', requestId: randomUUID() }, expected: 403 });
  }

  async function confirmRecords(request, type, id, title, outsideId, fullRecord = false) {
    const { thread } = await request('wence/chat', { body: { message: recordQuestion[type], requestId: randomUUID() } });
    assert.deepEqual(thread.messages.at(-1).references.map(item => item.id), [id]);
    const { thread: followed } = await request('wence/chat', {
      body: { message: followupQuestion, threadId: thread.id, requestId: randomUUID() },
    });
    assert.equal(followed.messages.length, 4);
    assert.match(followed.messages.at(-1).message, new RegExp(title, 'u'));
    assert.deepEqual(followed.messages.at(-1).references.map(item => item.id), [id]);
    const evidence = fullRecord ? (await request('records/' + id)).record.data.nameZh
      : (await request('wence?evidenceId=' + id)).evidence.title;
    assert.equal(evidence, title);
    await request('wence?evidenceId=' + outsideId, { expected: 404 });
    return thread;
  }

  const productDirectors = [requests.get('A03983'), requests.get('A09454')];
  const firstProductThread = await confirmRecords(productDirectors[0], 'Product', 'fixture-product-one', '甲产品', 'fixture-product-two');
  await confirmRecords(productDirectors[1], 'Product', 'fixture-product-two', '乙产品', 'fixture-product-one');
  const { evidence } = await productDirectors[0]('wence?evidenceId=fixture-product-one');
  assert.ok(Object.values(evidence.fields).includes('面向现场巡检'));
  assert.doesNotMatch(JSON.stringify(evidence), /unitPrice|91234/u);
  const productAnswer = firstProductThread.messages.at(-1);
  const answerId = productAnswer.replyMeta.id;
  const feedbackPath = 'assistant/feedback-admin/' + encodeURIComponent(answerId);
  const feedback = { id: answerId, rating: 'down', reason: '需要细化甲产品场景' };
  await productDirectors[0]('assistant/reply-feedback', { body: feedback, method: 'PUT' });
  assert.deepEqual(await centerAdmin(feedbackPath), {
    question: recordQuestion.Product, answer: productAnswer.message, reason: feedback.reason,
  });
  await productDirectors[1](feedbackPath, { expected: 403 });
  for (const [code, type, id, title, outsideId] of [
    ['A01665', 'TestPlan', 'fixture-test-plan', '本部回归安排', 'fixture-algorithm-task'],
    ['A02148', 'ApplicationCase', 'fixture-ip-case', '软著申报', 'fixture-test-plan'],
    ['A06626', 'Project', 'fixture-project-two', '巡检协同', 'fixture-project-one'],
    ['A10851', 'Project', 'fixture-project-one', '作业交付', 'fixture-project-two'],
    ['A12719', 'Task', 'fixture-algorithm-task', '评测复核', 'fixture-test-plan'],
  ]) await confirmRecords(requests.get(code), type, id, title, outsideId);

  const moved = app.store.records().find(item => item.id === 'fixture-product-one');
  const modelHasRead = Promise.withResolvers();
  const canFinish = Promise.withResolvers();
  pauseProductLookup = () => {
    modelHasRead.resolve();
    return canFinish.promise;
  };
  const pending = productDirectors[0]('wence/chat', {
    body: { message: recordQuestion.Product, requestId: randomUUID() }, sse: true,
  });
  await Promise.race([modelHasRead.promise, pending.then(() => assert.fail('读取完成前会话意外结束'))]);
  app.store.save([{ ...moved, data: { ...moved.data, ownedBy: person('A09454') } }]);
  canFinish.resolve();
  const events = await pending;
  assert.match(events, /event: error\ndata: \{"status":409/u);
  assert.doesNotMatch(events, /event: (?:delta|result)|甲产品|fixture-product-one/u);
  const { thread: refreshed } = await productDirectors[0]('wence?threadId=' + firstProductThread.id);
  assert.doesNotMatch(JSON.stringify(refreshed), /甲产品|fixture-product-one/u);
  await productDirectors[0]('wence?evidenceId=fixture-product-one', { expected: 404 });
  assert.deepEqual(await centerAdmin(feedbackPath), { question: '', answer: '', reason: '' });
  await productDirectors[0]('assistant/reply-feedback', { body: feedback, method: 'PUT', expected: 404 });
  pauseProductLookup = undefined;

  const knowledge = requests.get('A00007');
  const library = 'knowledge-library';
  const { item: draft } = await knowledge(library, { body: { action: 'save', scope: 'center', title: '复盘归档口径', body: '核对复盘时间与出处。' } });
  const { item: submitted } = await knowledge(library, { body: { action: 'submit', id: draft.id, version: draft.version } });
  const publish = { action: 'publish', id: submitted.id, version: submitted.version };
  assert.equal((await knowledge(library)).items.find(item => item.id === draft.id).canPublish, false);
  await knowledge(library, { body: publish, expected: 403 });
  const { item: published } = await centerAdmin(library, { body: publish });
  assert.equal(published.status, 'published');

  const chat = { message: '哪些知识条目需要复核？', requestId: randomUUID() };
  const thread = await confirmRecords(knowledge, 'KnowledgeItem', published.id, '复盘归档口径', 'fixture-ip-case', true);
  await requests.get('A01665')('wence?threadId=' + thread.id, { expected: 404 });
  await centerAdmin('wence?threadId=' + thread.id, { expected: 404 });
  const job = app.store.records().find(item => item.id === employment('A00007'));
  app.store.save([{ ...job, data: { ...job.data, effectiveTo: '2025-01-01' } }]);
  assert.equal((await knowledge('state')).canUseWence, false);
  await knowledge('wence?threadId=' + thread.id, { expected: 403 });
  await knowledge('wence/chat', { body: { ...chat, threadId: thread.id }, expected: 403 });
  app.store.save([job, row('fixture-duplicate-code', 'Person', { businessCode: ['A00007'], belongsToOrg: ['总监办'] })]);
  assert.equal((await knowledge('state')).canUseWence, false);
});
