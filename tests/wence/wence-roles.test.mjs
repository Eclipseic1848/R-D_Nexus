import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { currentAssistantStream } from '../../server/assistants/assistant-stream.mjs';
import { createApp } from '../../server/index.mjs';
import { passwordCredentials } from '../../server/storage/store.mjs';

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
const filingQuestion = '按申报类型和办件状态核对下一步提醒。';
const testingQuestion = '按受理后登记的执行结果核对提测进度。';
const algorithmDueQuestion = '算法标注项目哪些任务在11月30日到期？';
const algorithmKeywordQuestion = '评测复核的出处在哪里？';

test('问策入口按十个指定账号与当前任职授权，中心知识发布单独校验', async t => {
  const password = randomBytes(18).toString('base64url');
  let pauseProductLookup;
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'center-admin', name: '系统管理员' },
    wenceRuntimeOptions: { run: async ({ input, tools, systemPrompt }) => {
      assert.equal(tools.some(item => item.name === 'read_individual_compensation'), false);
      assert.equal(tools.some(item => item.name === 'read_center_finance'), false);
      if (input.问题 === filingQuestion) {
        const read = tools.find(item => item.name === 'read_application_followup');
        const { cases } = await read.execute({}, { callId: 'application-status' });
        const software = cases.find(item => item.id === 'fixture-ip-case');
        const funding = cases.find(item => item.id === 'fixture-funded-case');
        assert.equal(software.followUp, false);
        assert.equal(software.internalDueOn, '2026-12-04');
        assert.equal(software.pendingRounds[0]?.replyDueOn, '2026-12-08');
        assert.deepEqual(software.pendingRounds[0]?.notice, { id: 'fixture-ip-notice', title: '补正通知原件' });
        assert.equal(software.receipt.number, '内部编号-001');
        assert.equal(funding.followUp, true);
        assert.equal(funding.internalDueOn, undefined);
        assert.equal(funding.programDeadline, undefined);
        assert.doesNotMatch(JSON.stringify(cases), /fixture-private-ip-notice|禁止读取/u);
        return { value: { message: '软件案件按本轮补正日期提醒，资金申报跟进办理进度。', referenceIds: [software.pendingRounds[0].notice.id] } };
      }
      if (input.问题 === testingQuestion) {
        const read = tools.find(item => item.name === 'read_test_request_progress');
        const progress = await read.execute({ requestId: 'fixture-test-request' }, { callId: 'test-progress' });
        assert.deepEqual(progress.counts, { Pass: 0, Fail: 1, Blocked: 0, pending: 1 });
        assert.deepEqual(progress.cases.map(item => item.id).sort(), ['fixture-test-case-failed', 'fixture-test-case-pending']);
        assert.deepEqual(await read.execute({ requestId: 'fixture-other-request' }, { callId: 'out-of-scope-test' }), { found: false });
        return { value: { message: '一项失败，一项待执行。', referenceIds: ['fixture-test-result'] } };
      }
      if (input.问题 === algorithmDueQuestion) {
        assert.match(systemPrompt, /追问同一项任务的计划完成日.*核对当前记录的计划结束日期.*写出完整年月日/u);
        const find = tools.find(item => item.name === 'find_center_records');
        const { records } = await find.execute({ type: 'Task', project: '算法标注项目', dueOn: '2026-11-30' }, { callId: 'dated-algorithm-work' });
        assert.deepEqual(records.map(item => [item.id, item.title, item.plannedEnd]), [['fixture-algorithm-task', '评测复核', '2026-11-30']]);
        const read = tools.find(item => item.name === 'read_center_record');
        const result = await read.execute({ id: 'Ta[REDACTED]', title: records[0].title }, { callId: 'read-by-task-title' });
        assert.equal(result.id, records[0].id);
        assert.equal((await read.execute({ title: '外组交付安排' }, { callId: 'outside-task-by-title' })).found, false);
        await read.execute({ id: 'fixture-algorithm-project' }, { callId: 'algorithm-project' });
        await read.execute({ id: 'fixture-algorithm-later' }, { callId: 'algorithm-later' });
        return { value: { message: '11月30日到期的是评测复核。下次评测复核属另一天，不计入。', referenceIds: ['fixture-algorithm-project', 'fixture-algorithm-later'] } };
      }
      if (input.问题 === algorithmKeywordQuestion) {
        const find = tools.find(item => item.name === 'find_center_records');
        const { count } = await find.execute({ type: 'Task', query: '评测复核' }, { callId: 'task-keyword' });
        assert.equal(count, 2);
        const read = tools.find(item => item.name === 'read_center_record');
        await read.execute({ id: 'fixture-algorithm-project' }, { callId: 'algorithm-project' });
        return { value: { message: '本次只核对「评测复核」。', referenceIds: ['fixture-algorithm-project'] } };
      }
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
  const { updatedAt: feedbackTime, ...feedbackDetail } = await centerAdmin(feedbackPath);
  assert.deepEqual(feedbackDetail, {
    question: recordQuestion.Product, answer: productAnswer.message, reason: feedback.reason, rating: 'down', status: 'pending',
  });
  await productDirectors[1](feedbackPath, { expected: 403 });
  for (const [code, type, id, title, outsideId] of [
    ['A01665', 'TestPlan', 'fixture-test-plan', '本部回归安排', 'fixture-algorithm-task'],
    ['A02148', 'ApplicationCase', 'fixture-ip-case', '软著申报', 'fixture-test-plan'],
    ['A06626', 'Project', 'fixture-project-two', '巡检协同', 'fixture-project-one'],
    ['A10851', 'Project', 'fixture-project-one', '作业交付', 'fixture-project-two'],
    ['A12719', 'Task', 'fixture-algorithm-task', '评测复核', 'fixture-test-plan'],
  ]) await confirmRecords(requests.get(code), type, id, title, outsideId);

  const issued = (id, type, data) => ({ ...row(id, type, data), frozen: true });
  const ipOfficer = person('A02148');
  const testLead = person('A01665');
  const currentCase = app.store.records().find(item => item.id === 'fixture-ip-case');
  app.store.save([
    row('fixture-algorithm-project', 'Project', { nameZh: '算法标注项目', description: '仅供项目负责人的详情' }),
    row('fixture-algorithm-task', 'Task', { nameZh: '评测复核', ownedBy: person('A12719'), taskInProject: 'fixture-algorithm-project', plannedEnd: '2026-11-30' }),
    row('fixture-algorithm-later', 'Task', { nameZh: '下次评测复核', ownedBy: person('A12719'), taskInProject: 'fixture-algorithm-project', plannedEnd: '2026-12-07' }),
    row('fixture-external-task', 'Task', { nameZh: '外组交付安排', ownedBy: testLead, taskInProject: 'fixture-algorithm-project', plannedEnd: '2026-11-30' }),
    row('fixture-issued-status', 'ControlledConcept', { nameZh: '已提交' }),
    row('fixture-reply-status', 'ControlledConcept', { nameZh: '待答复' }),
    row('fixture-ip-subject', 'IPRecord', { ownedBy: ipOfficer }),
    { ...currentCase, data: { ...currentCase.data, applicationSubject: 'fixture-ip-subject', internalDueOn: '2026-12-04' } },
    row('fixture-funded-case', 'ApplicationCase', { ownedBy: ipOfficer, applicationSubject: 'fixture-funding-program', currentStatus: 'fixture-issued-status', internalDueOn: '2026-12-03' }),
    row('fixture-funding-program', 'FundingProgram', { programDeadline: '2026-12-05' }),
    issued('fixture-ip-receipt', 'FilingSubmission', { submissionFor: currentCase.id, receiptNumber: '内部编号-001', submittedAt: '2026-11-27T10:00:00+08:00' }),
    row('fixture-ip-notice', 'DocumentVersion', { nameZh: '补正通知原件' }),
    row('fixture-private-ip-notice', 'DocumentVersion', { nameZh: '禁止读取的通知', securityLevel: 'restricted', ownedBy: testLead }),
    row('fixture-ip-round', 'ExaminationRound', { examinationCase: currentCase.id, currentStatus: 'fixture-reply-status', roundNumber: 1,
      replyDueOn: '2026-12-08', noticeVersion: 'fixture-ip-notice' }),
    row('fixture-private-ip-round', 'ExaminationRound', { examinationCase: currentCase.id, currentStatus: 'fixture-reply-status', roundNumber: 2,
      replyDueOn: '2026-12-18', noticeVersion: 'fixture-private-ip-notice' }),
    row('fixture-test-version', 'ProductVersion', {}),
    row('fixture-test-env', 'Environment', {}),
    row('fixture-test-case-failed', 'TestCase', {}),
    row('fixture-test-case-pending', 'TestCase', {}),
    row('fixture-test-request', 'TestRequest', { requestPlan: 'fixture-test-plan', ownedBy: testLead,
      targetsVersion: ['fixture-test-version'], plannedEnvironment: 'fixture-test-env', aboutEntity: ['fixture-test-case-failed', 'fixture-test-case-pending'] }),
    row('fixture-other-request', 'TestRequest', { ownedBy: ipOfficer }),
    issued('fixture-test-execution', 'TestExecution', { executionRequest: 'fixture-test-request', executionPlan: 'fixture-test-plan',
      targetsVersion: ['fixture-test-version'], testedIn: 'fixture-test-env', actualEnd: '2026-11-27T10:00:00+08:00',
      executesCase: ['fixture-test-case-failed'], produces: ['fixture-test-result'] }),
    issued('fixture-test-result', 'TestResult', { resultOfExecution: 'fixture-test-execution', resultForCase: 'fixture-test-case-failed', resultCode: 'Fail' }),
  ]);
  for (const [code, message, item] of [['A02148', filingQuestion, 'fixture-ip-notice'], ['A01665', testingQuestion, 'fixture-test-result']]) {
    const actor = requests.get(code);
    const { thread } = await actor('wence/chat', { body: { message, requestId: randomUUID() } });
    assert.equal(thread.messages.at(-1).references[0].id, item);
    const path = code === 'A02148' ? 'records/' + item : 'wence?evidenceId=' + item;
    await actor(path);
  }
  const algorithm = requests.get('A12719');
  const { thread: datedTasks } = await algorithm('wence/chat', { body: { message: algorithmDueQuestion, requestId: randomUUID() } });
  assert.deepEqual(datedTasks.messages.at(-1).references.map(item => item.id), ['fixture-algorithm-task', 'fixture-algorithm-project']);
  const receipts = datedTasks.messages.at(-1).replyMeta.trace.filter(step => step.details).map(step => step.details);
  const filtered = receipts.find(step => step.action.includes('2026-11-30'));
  assert.match(filtered.path, /从「评测复核」查到所属项目「算法标注项目」/u);
  const task = receipts.find(step => step.action.includes('打开「评测复核」'));
  assert.match(task.path, /沿“[^”]+”找到「算法标注项目」/u);
  assert.match(task.path, /沿“[^”]+”找到「隔离验收人员 A12719」/u);
  const project = receipts.find(step => step.action.includes('打开「算法标注项目」'));
  assert.match(project.path, /反查“[^”]+”找到「评测复核」（这一类共 2 条）/u);
  assert.ok(receipts.some(step => step.result === '没有找到可查看的记录。'));
  assert.doesNotMatch(JSON.stringify(receipts), /外组交付安排|fixture-|仅供项目负责人的详情/u);
  const { thread: namedTask } = await algorithm('wence/chat', { body: { message: algorithmKeywordQuestion, requestId: randomUUID() } });
  assert.deepEqual(namedTask.messages.at(-1).references.map(item => item.id), ['fixture-algorithm-task', 'fixture-algorithm-project']);
  assert.doesNotMatch(JSON.stringify(await algorithm('wence?evidenceId=fixture-algorithm-project')), /仅供项目负责人的详情/u);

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
  assert.deepEqual(await centerAdmin(feedbackPath), { question: '', answer: '', reason: '', updatedAt: feedbackTime, rating: 'down', status: 'pending' });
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
