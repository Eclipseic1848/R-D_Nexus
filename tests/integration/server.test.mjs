import { memoryIntentFixture } from '../fixtures/memory-backend.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createApp, canWrite } from '../../server/index.mjs';
import { validateAll } from '../../server/ontology/validate.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

const fixturePassword = randomBytes(18).toString('base64url');
const row = (type, id, data = {}, frozen = false) => ({ id, type, data: { entityId: id, nameZh: id, isSynthetic: true, ...data }, version: 1, frozen, archived: false, createdAt: '2026-11-11T09:00:00Z', updatedAt: '2026-11-11T09:00:00Z' });
function fixture() {
  const records = [
    ...['ADMIN', 'MANAGER', 'CHEN', 'VIEWER'].map(name => row('Person', `PERSON-${name}`)),
    row('ControlledConcept', 'STATUS-DRAFT', { nameZh: '草稿' }),
    row('ControlledConcept', 'STATUS-PENDING', { nameZh: '待处理' }),
    row('Project', 'PRJ-A', { ownedBy: 'PERSON-MANAGER', nameZh: '报告平台交付' }),
    row('Project', 'PRJ-B', { ownedBy: 'PERSON-ADMIN', nameZh: '数据分析项目' }),
    row('Task', 'TASK-A', { taskInProject: 'PRJ-A', ownedBy: 'PERSON-CHEN', currentStatus: 'STATUS-PENDING', nameZh: '编写验收报告' }),
    row('Task', 'TASK-B', { taskInProject: 'PRJ-B', ownedBy: 'PERSON-ADMIN', currentStatus: 'STATUS-PENDING' }),
    row('Entity', 'PRIVATE-001', { securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN', nameZh: '受限合同信息' }),
    row('Entity', 'FROZEN-001', { ownedBy: 'PERSON-MANAGER' }, true),
  ];
  validateAll(records); return records;
}
async function start(filename, seed = fixture, initialPassword = fixturePassword) {
  return listen(createApp({ filename, seed, initialPassword }));
}
async function listen(app) {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body, extra = {}) => {
      const response = await fetch(url + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      const type = response.headers.get('content-type');
      return { status: response.status, headers: response.headers, body: type?.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()) };
    };
  }
  return { app, client };
}
async function login(client, username, password = fixturePassword) {
  const response = await client('/api/login', 'POST', { username, password });
  assert.equal(response.status, 200); assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/); return response.body.user;
}

test('工作台检索用尽调用次数后只按重新核对过的资料收尾，撤权和无读取时不补答', async t => {
  let mode = '正常', finalCalls = 0;
  const run = async ({ tools, input }) => {
    if (input.本轮查询结果) {
      finalCalls++;
      assert.deepEqual(tools, []);
      assert.deepEqual(input.本轮查询结果[0].result.itemIds, ['TASK-A']);
      return { value: { message: '请核对验收报告。', reportIntent: 'none', itemIds: ['TASK-A', 'PRIVATE-001'] } };
    }
    if (mode !== '未查') await tools.find(tool => tool.name === 'read_my_inbox').execute({ scope: 'all' });
    if (mode === '撤权') running.app.store.save([row('Task', 'TASK-A', { ownedBy: 'PERSON-ADMIN', securityLevel: 'restricted' })]);
    throw Object.assign(new Error('本轮处理未完成'), { status: 502, code: 'budget_exceeded',
      runtime: { budgetExceeded: { dimension: 'toolCalls' } } });
  };
  const running = await listen(createApp({ filename: ':memory:', seed: fixture, initialPassword: fixturePassword,
    workbenchRuntimeOptions: { intentRun: memoryIntentFixture, run } }));
  t.after(() => running.app.close());
  const member = running.client();
  await login(member, 'member');
  const ask = () => member('/api/workbench/chat', 'POST', { message: '我有哪些待办？' });
  const response = await ask();
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.itemIds, ['TASK-A']);
  mode = '未查';
  assert.equal((await ask()).status, 502);
  mode = '撤权';
  assert.equal((await ask()).status, 409);
  assert.equal(finalCalls, 1);
});

test('工作台每轮调用模型，用授权工具查日报、待办和业务记录，核对回复依据', async t => {
  let respond;
  let calls = 0;
  const seed = () => [
    ...fixture().map(item => item.id === 'TASK-A'
      ? { ...item, data: { ...item.data, plannedEnd: '2001-01-01' } } : item),
    { ...row('Task', 'WB-NEW', { taskInProject: 'PRJ-A', ownedBy: 'PERSON-CHEN', currentStatus: 'STATUS-PENDING',
      nameZh: '更新验收资料', plannedEnd: '9998-12-31' }), updatedAt: '2026-11-12T09:00:00Z' },
  ];
  const running = await listen(createApp({ filename: ':memory:', seed, initialPassword: fixturePassword,
    workbenchRuntimeOptions: { intentRun: memoryIntentFixture, run: request => { calls++; return respond(request); } } }));
  t.after(() => running.app.close());
  const member = running.client(), viewer = running.client();
  const path = '/api/workbench';
  assert.equal((await member(path)).status, 401);
  await login(member, 'member');
  await login(viewer, 'viewer');
  const initial = await member(path);
  assert.deepEqual(initial.body.items.map(item => item.id), ['TASK-A', 'WB-NEW']);
  assert.deepEqual(initial.body.reminders.map(item => item.id), ['WB-NEW', 'TASK-A']);
  assert.deepEqual((await viewer(path)).body.items, []);
  const ask = (message, history) => member(path + '/chat', 'POST', { message, history });
  assert.equal((await ask(' ')).status, 400);
  assert.equal(calls, 0);
  const tool = (request, name, args) => request.tools.find(item => item.name === name).execute(args);
  const answer = (message, itemIds = [], linkIds = []) => ({ value: { message, itemIds, linkIds } });
  respond = async request => {
    const result = await tool(request, 'read_my_inbox', { scope: 'overdue' });
    assert.deepEqual(result.itemIds, ['TASK-A']);
    return answer('验收报告已过计划截止日。', ['TASK-A', 'PRIVATE-001']);
  };
  const overdue = await ask('哪些事项已经逾期？');
  assert.equal(overdue.body.message, '验收报告已过计划截止日。');
  assert.deepEqual(overdue.body.itemIds, ['TASK-A']);
  respond = async request => {
    const result = await tool(request, 'read_my_work_report', {});
    assert.deepEqual(result.linkIds, ['work-report/workbench?date=' + result.date]);
    return { value: { ...answer('打开工作填报，按实际完成的事项和工时填写。', [], [...result.linkIds, 'invalid-url']).value, reportIntent: 'consult' } };
  };
  const report = await ask('我怎么写工作日报？');
  assert.equal(report.status, 200, JSON.stringify(report.body));
  assert.deepEqual(report.body.links.map(link => link.route), ['work-report/workbench?date=' + initial.body.today]);
  respond = async request => {
    assert.equal(request.input.对话.at(-1).message, report.body.message);
    const result = await tool(request, 'search_business_records', { query: '报告平台交付' });
    assert.ok(result.itemIds.includes('PRJ-A'));
    const detail = await tool(request, 'read_business_record', { id: 'PRJ-A' });
    assert.ok(detail.itemIds.includes('PRJ-A'));
    assert.ok(!JSON.stringify(await tool(request, 'read_business_record', { id: 'PRIVATE-001' })).includes('受限合同信息'));
    return answer('可以把联调经过和待核对的结果写成两句。', ['PRJ-A']);
  };
  const draft = await ask('上午做了联调，帮我结合项目整理一下。', [{ role: 'assistant', message: report.body.message }]);
  assert.deepEqual(draft.body.itemIds, ['PRJ-A']);
  respond = async () => answer('可以从今天做过的一件事开始。');
  assert.equal((await viewer(path + '/chat', 'POST', { message: '怎么整理工作思路？' })).body.message, '可以从今天做过的一件事开始。');
  respond = async request => {
    await tool(request, 'read_my_inbox', { scope: 'overdue' });
    await member('/api/logout', 'POST', {});
    return answer('这段内容不应送达');
  };
  assert.equal((await ask('继续上个问题')).status, 401);
  assert.equal(calls, 5);
  assert.equal(running.app.store.audits().filter(item => item.subject === 'workbench' && item.action === 'assistant.model.run').length, 5);
});

test('从模拟签约工作簿登记合同义务单价，核对差额及原件权限，重试不重复登记', async t => {
  const initialAdmin = { username: 'contract.pilot', name: '合同试点经办人' };
  const running = await listen(createApp({ filename: ':memory:', initialAdmin, initialPassword: fixturePassword }));
  t.after(() => running.app.close());
  const admin = running.client(), manager = running.client(), viewer = running.client();
  await login(admin, initialAdmin.username);
  const add = async (type, id, data = {}) => {
    const result = await admin('/api/records', 'POST', { type, data: { entityId: id, nameZh: id, ...data } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
  };
  const get = async id => (await admin('/api/records/' + id)).body.record;
  const act = async (id, name, input, requestId) => manager('/api/records/' + id + '/actions/' + name, 'POST',
    { version: (await get(id)).version, requestId, input });
  await add('Person', 'PRICE-VIEWER');
  assert.equal((await admin('/api/accounts', 'POST', { username: 'price.viewer', name: '价格只读试点', role: 'viewer', personId: 'PRICE-VIEWER', password: fixturePassword })).status, 201);
  await login(viewer, 'price.viewer');
  await add('Organization', 'CUSTOMER');
  await add('Organization', 'SELLER');
  await add('OrganizationalUnit', 'SALES-DEPT', { orgUnitOf: 'SELLER' });
  await add('Person', 'PRICE-MANAGER', { belongsToOrg: ['SALES-DEPT'] });
  assert.equal((await admin('/api/accounts', 'POST', { username: 'price.manager', name: '合同试点经理', role: 'manager', personId: 'PRICE-MANAGER', password: fixturePassword })).status, 201);
  await login(manager, 'price.manager');
  await add('Product', 'PRODUCT');
  await add('Quote', 'QUOTE', { hasCustomer: ['CUSTOMER'], ownedBy: 'PRICE-MANAGER' });
  await add('Contract', 'CONTRACT', { hasCustomer: ['CUSTOMER'], hasParty: ['CUSTOMER', 'SELLER'], ownedBy: 'PRICE-MANAGER' });
  const items = [
    { label: '计算节点', quantity: 2, unit: '台', quoted: 12000, signed: 11500, tax: '含税' },
    { label: '部署服务', quantity: 1, unit: '项', quoted: 3600, signed: 3600, tax: '不含税' },
  ];
  for (const [index, item] of items.entries()) {
    await add('QuoteLine', 'QL-' + index, { nameZh: item.label, quoteLineOf: 'QUOTE', amountFor: 'QUOTE', quotedItem: 'PRODUCT',
      quantity: item.quantity, unitPrice: item.quoted, amount: item.quoted * item.quantity, unitCode: item.unit, taxBasis: '含税', currency: 'CNY', amountKind: '对客报价' });
    await add('ContractObligation', 'OB-' + index, { nameZh: item.label, obligationOf: 'CONTRACT', quantity: item.quantity, unitCode: item.unit, ownedBy: 'PRICE-MANAGER' });
  }
  const approved = await act('QUOTE', 'quote.approve', { reason: '核对模拟报价' }, 'price-approval-pilot');
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const activated = await act('CONTRACT', 'contract.activate', { evidence: '签约价格见试点模拟清单' }, 'price-contract-pilot');
  assert.equal(activated.status, 200, JSON.stringify(activated.body));
  await add('Document', 'ORIGINAL', { nameZh: '模拟签约价格清单', aboutEntity: ['CONTRACT'] });
  const register = async (index, fileId, price = items[index].signed, request = 'register-pilot-' + index) =>
    act('OB-' + index, 'contract.register-price', { quoteLineId: 'QL-' + index, fileId, unitPrice: price, currency: 'CNY',
      taxBasis: items[index].tax, unitCode: items[index].unit }, request);
  assert.equal((await register(0, 'no-original')).status, 422);
  const fileName = '报价与签约价格核对样表.xlsx';
  const bytes = await readFile(new URL('../../docs/sales/' + fileName, import.meta.url));
  const upload = await admin('/api/files', 'POST', { recordId: 'ORIGINAL', name: fileName, content: bytes.toString('base64') });
  assert.equal(upload.status, 201, JSON.stringify(upload.body));
  assert.equal(upload.body.file.sha256, createHash('sha256').update(bytes).digest('hex'));
  const fileId = upload.body.file.id;
  const options = (await manager('/api/records/OB-0/actions')).body.actions.find(action => action.id === 'contract.register-price');
  assert.ok(options.enabled);
  assert.ok(options.fields.find(field => field.key === 'fileId').options.some(option => option.value === fileId && option.label.includes(fileName)));
  await add('Document', 'UNRELATED', { nameZh: '其他业务价格清单' });
  const unrelated = await admin('/api/files', 'POST', { recordId: 'UNRELATED', name: fileName, content: bytes.toString('base64') });
  assert.equal(unrelated.status, 201);
  assert.equal((await register(0, unrelated.body.file.id)).status, 422);
  let firstPrice, firstEvidence;
  for (const index of [0, 1]) {
    const result = await register(index, fileId);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    if (index === 0) { firstPrice = result.body.details.priceId; firstEvidence = result.body.details.evidenceId; }
  }
  assert.equal((await register(0, fileId)).body.replayed, true);
  assert.equal((await register(0, fileId, 11500, 'same-price-new-request')).body.details.priceId, firstPrice);
  const price = await get(firstPrice), evidence = await get(firstEvidence);
  assert.equal(price.frozen, true);
  assert.equal(price.data.recordBasis, 'Actual');
  assert.equal(evidence.frozen, true);
  assert.equal(evidence.data.fileLocation, '/api/files/' + fileId);
  assert.deepEqual((await viewer(evidence.data.fileLocation)).body, bytes);
  const question = { capabilityId: 'contract.quote-diff', contextId: 'CONTRACT', fields: { counterpartId: 'QUOTE' }, message: '核对合同与报价' };
  const answer = await viewer('/api/assistant/chat', 'POST', question);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const message = answer.body.thread.messages.at(-1);
  assert.match(message.content.replaceAll(',', ''), /-1000(?:\.00)?/u);
  assert.match(message.content, /税口径/u);
  assert.ok(message.references.some(ref => ref.id === 'ORIGINAL'));
  const correction = await register(0, fileId, 11520, 'correct-price-new-request');
  assert.equal(correction.status, 200, JSON.stringify(correction.body));
  assert.equal((await get(correction.body.details.priceId)).data.replacesPrice, firstPrice);
  assert.equal((await get(firstPrice)).data.unitPrice, 11500);
  const revised = await viewer('/api/assistant/chat', 'POST', question);
  assert.match(revised.body.thread.messages.at(-1).content, /-960\.00/u);
  const original = await get('ORIGINAL');
  assert.equal((await admin('/api/records/ORIGINAL', 'PUT', { version: original.version, data: { ...original.data, securityLevel: 'restricted', ownedBy: 'PERSON-' + initialAdmin.username } })).status, 200);
  assert.equal((await viewer('/api/records/' + firstPrice)).status, 404);
  assert.equal((await viewer('/api/records/' + firstEvidence)).status, 404);
  assert.equal((await viewer(evidence.data.fileLocation)).status, 404);
  await add('Contract', 'PRIVATE-CONTRACT', { securityLevel: 'restricted', ownedBy: 'PRICE-MANAGER', hasParty: ['CUSTOMER', 'SELLER'] });
  await add('ContractObligation', 'PRIVATE-CLAUSE', { obligationOf: 'PRIVATE-CONTRACT' });
  const privateUpload = await admin('/api/files', 'POST', { recordId: 'PRIVATE-CLAUSE', name: fileName, content: bytes.toString('base64') });
  assert.equal(privateUpload.status, 201);
  assert.equal((await viewer('/api/records/PRIVATE-CLAUSE')).status, 404);
  assert.equal((await viewer('/api/files/' + privateUpload.body.file.id)).status, 404);
  const again = await viewer('/api/assistant/chat', 'POST', question);
  assert.doesNotMatch(again.body.thread.messages.at(-1).content, /11,?5[02]0|模拟签约价格清单/u);
  const history = (await viewer('/api/assistant?capabilityId=contract.quote-diff')).body.threads.find(thread => thread.id === answer.body.thread.id);
  assert.equal(history, undefined);
});

test('新建回执丢失后，本人用同一提交标识可回查且只产生一次写入', async () => {
  const running = await start(':memory:');
  try {
    const author = running.client(), other = running.client();
    await login(author, 'member'); await login(other, 'manager');
    const input = { type: 'Requirement', data: { nameZh: '待核对的需求' }, requestId: 'create-review-test-0001' };
    const first = await author('/api/records', 'POST', input);
    assert.equal(first.status, 201);
    const second = await author('/api/records', 'POST', input);
    assert.equal(second.status, 200);
    assert.equal(second.body.record.id, first.body.record.id);
    assert.equal(second.body.replayed, true);
    assert.equal(running.app.store.records().filter(item => item.data.nameZh === input.data.nameZh && item.type === input.type).length, 1);
    const changed = await author('/api/records', 'POST', { ...input, data: { nameZh: '不同的需求' } });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.details.recordId, first.body.record.id);
    const foreign = await other('/api/records', 'POST', input);
    assert.equal(foreign.status, 409);
    assert.equal(foreign.body.details, undefined);
    const current = await author('/api/records/' + first.body.record.id, 'PUT', { data: first.body.record.data, version: 0 });
    assert.equal(current.status, 409);
    assert.equal(current.body.details.code, 'record-version-conflict');
  } finally {
    await running.app.close();
  }
});

test('研发从版本提交提测，测试部门受理后按原范围执行并回查结果', async () => {
  const initialAdmin = { username: 'rd.admin', name: '系统管理员' };
  let jointCheck;
  const running = await listen(createApp({ filename: ':memory:', initialAdmin, initialPassword: fixturePassword,
    wenceRuntimeOptions: { run: async ({ input, tools }) => {
      const read = (name, args) => tools.find(tool => tool.name === name).execute(args);
      const { requestId, defectId, qaResultId, qaDocumentId, algorithmExecutionId, algorithmResultId } = jointCheck;
      const version = await read('read_center_record', { id: 'VER-012' });
      assert.equal(version.id, 'VER-012');
      if (input.问题 === '核对本版本失败用例和阻塞缺陷。') {
        const progress = await read('read_test_request_progress', { requestId });
        assert.equal(progress.counts.Fail, 1);
        assert.equal(progress.cases.find(item => item.id === 'CASE-017-2').result.id, qaResultId);
        assert.ok((await read('read_center_record', { id: defectId })).related.some(row => row.id === 'VER-012'));
        assert.match(JSON.stringify(await read('read_center_record', { id: qaDocumentId })), /验证发现与预期不符/u);
        assert.equal((await read('read_center_record', { id: algorithmResultId })).found, false);
        return { value: { message: '本版本有一条失败用例，已核对缺陷和执行原文。', referenceIds: ['VER-012', defectId, qaDocumentId] } };
      }
      assert.equal(input.问题, '核对同一版本由算法部实际执行的结果。');
      assert.ok((await read('read_center_record', { id: algorithmExecutionId })).related.some(row => row.id === 'VER-012'));
      assert.ok(Object.values((await read('read_center_record', { id: algorithmResultId })).fields).includes('Pass'));
      assert.equal((await read('read_center_record', { id: defectId })).found, false);
      return { value: { message: '已核对算法部在本版本的执行记录及结果。', referenceIds: ['VER-012', algorithmExecutionId, algorithmResultId] } };
    } },
  }));
  try {
    const admin = running.client(), developer = running.client(), developmentLead = running.client();
    const testLead = running.client(), tester = running.client(), algorithmLead = running.client();
    const seed = seedRecords();
    const record = id => seed.find(item => item.id === id);
    record('ORG-RD').data.nameZh = '研发中心';
    record('PERSON-CHEN').data.belongsToOrg = ['DEV-DEPARTMENT'];
    record('PERSON-ZHOU').data.belongsToOrg = ['DEV-DEPARTMENT'];
    record('PERSON-LI').data.belongsToOrg = ['TEST-DEPARTMENT'];
    for (const item of seed) {
      if (item.type === 'Task' && item.data.ownedBy === 'PERSON-LI') item.data.ownedBy = 'PERSON-ZHOU';
    }
    const plan = record('PLAN-017');
    running.app.store.transaction(() => running.app.store.save([
      ...seed, row('OrganizationalUnit', 'DEV-DEPARTMENT', { orgUnitOf: 'ORG-RD' }),
      row('OrganizationalUnit', 'TEST-DEPARTMENT', { orgUnitOf: 'ORG-RD', nameZh: '测试部' }),
      row('OrganizationalUnit', 'ALGORITHM-DEPARTMENT', { orgUnitOf: 'ORG-RD', nameZh: '算法部' }),
      row('Person', 'PERSON-QA-LEAD', { belongsToOrg: ['TEST-DEPARTMENT'], businessCode: ['A01665'] }),
      row('Person', 'PERSON-ALGORITHM-LEAD', { belongsToOrg: ['ALGORITHM-DEPARTMENT'], businessCode: ['A12719'] }),
      row('Position', 'DEPARTMENT-LEAD-POSITION', { nameZh: '经理' }),
      ...[['PERSON-QA-LEAD', 'TEST-DEPARTMENT'], ['PERSON-ALGORITHM-LEAD', 'ALGORITHM-DEPARTMENT']].map(([personId, department]) =>
        row('Employment', personId + '-EMPLOYMENT', { assignmentAgent: personId, employmentUnit: department,
          holdsPosition: 'DEPARTMENT-LEAD-POSITION', effectiveFrom: '2024-01-01' })),
      row('TestCase', 'ALGORITHM-CASE', { ownedBy: 'PERSON-ALGORITHM-LEAD', coversRequirement: ['REV-017-2'], testCaseKey: 'ALG-01' }, true),
      row('TestPlan', 'ALGORITHM-PLAN', { ownedBy: 'PERSON-ALGORITHM-LEAD', targetsVersion: ['VER-012'],
        plannedEnvironment: ['ENV-UAT'], planRequirement: ['REV-017-2'], planCase: ['ALGORITHM-CASE'],
        testScope: '算法输出完整性', entryCriteria: '读取固定版本数据', exitCriteria: '核对算法结果完整' }, true),
      row('Environment', 'ENV-UNPLANNED', { ...record('ENV-UAT').data, entityId: 'ENV-UNPLANNED', nameZh: '备用测试环境' }),
      row('ProductVersion', 'VER-OTHER', { versionOf: 'PRODUCT-RD' }),
    ]));
    await login(admin, initialAdmin.username);
    for (const [client, username, personId, role] of [
      [developer, 'rd.developer', 'PERSON-CHEN', 'member'], [developmentLead, 'rd.dev-lead', 'PERSON-ZHOU', 'manager'],
      [testLead, 'rd.qa-lead', 'PERSON-QA-LEAD', 'manager'], [tester, 'rd.tester', 'PERSON-LI', 'member'],
      [algorithmLead, 'rd.algorithm-lead', 'PERSON-ALGORITHM-LEAD', 'manager'],
    ]) {
      const result = await admin('/api/accounts', 'POST', { username, personId, name: username, role, password: fixturePassword });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      await login(client, username);
    }
    const get = async (client, id) => (await client(`/api/records/${id}`)).body.record;
    const actions = async (client, id) => (await client(`/api/records/${id}/actions`)).body.actions;
    const submit = (client, id, actionId, input, requestId, version = 1) =>
      client(`/api/records/${id}/actions/${actionId}`, 'POST', { input, requestId, version });
    const submitInput = { planId: 'PLAN-017', environmentId: 'ENV-UAT', evidence: '提测范围包括修订和验收用例。' };
    assert.equal((await get(developer, 'VER-012')).canEdit, false);
    assert.equal((await actions(developer, 'VER-012')).find(item => item.id === 'test.request.submit').enabled, true);
    assert.equal((await submit(tester, 'VER-012', 'test.request.submit', submitInput, 'request-unauthorized')).status, 403);
    const wrongEnvironment = await submit(developer, 'VER-012', 'test.request.submit', { ...submitInput, environmentId: 'ENV-UNPLANNED' }, 'request-bad-environment');
    assert.equal(wrongEnvironment.status, 422, JSON.stringify(wrongEnvironment.body));
    assert.match(wrongEnvironment.body.error, /环境不在测试计划范围/);
    const wrongVersion = await submit(developmentLead, 'VER-OTHER', 'test.request.submit', submitInput, 'request-bad-version');
    assert.equal(wrongVersion.status, 422, JSON.stringify(wrongVersion.body));
    assert.match(wrongVersion.body.error, /版本不匹配/);
    running.app.store.save([{ ...plan, data: { ...plan.data, planCase: [] } }]);
    const incomplete = await submit(developer, 'VER-012', 'test.request.submit', submitInput, 'request-missing-case');
    assert.equal(incomplete.status, 422, JSON.stringify(incomplete.body));
    assert.match(incomplete.body.error, /缺少.*用例/);
    running.app.store.save([plan]);
    const submitted = await submit(developer, 'VER-012', 'test.request.submit', submitInput, 'request-submit-valid');
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    const requestId = submitted.body.details.requestId;
    const duplicate = await submit(developer, 'VER-012', 'test.request.submit', submitInput, 'request-submit-valid');
    assert.equal(duplicate.body.replayed, true);
    assert.equal(duplicate.body.details.requestId, requestId);
    assert.equal((await submit(developer, 'VER-012', 'test.request.submit', submitInput, 'request-submit-duplicate')).status, 409);
    const requested = await get(developer, requestId);
    assert.equal(requested.data.ownedBy, 'PERSON-LI');
    assert.deepEqual(requested.data.aboutEntity, ['REV-017-2', 'CASE-017-1', 'CASE-017-2']);
    assert.equal((await testLead('/api/state')).body.notifications.find(item => item.id === requestId)?.actionId, 'test.request.accept');
    const acceptInput = { reason: '研发材料齐全，测试排期确认。' };
    assert.equal((await submit(developmentLead, requestId, 'test.request.accept', acceptInput, 'request-wrong-dept')).status, 403);
    assert.equal((await submit(tester, requestId, 'test.request.accept', acceptInput, 'request-wrong-role')).status, 403);
    const executeInput = { caseId: 'CASE-017-1', resultCode: 'Pass', evidence: '在提测环境复现步骤，结果与预期一致。' };
    assert.equal((await submit(tester, requestId, 'test.request.execute', executeInput, 'request-not-accepted')).status, 403);
    const direct = await submit(tester, 'CASE-017-1', 'test.execute', { ...submitInput, versionId: 'VER-012', resultCode: 'Pass' }, 'request-execute-outside');
    assert.equal(direct.status, 422, JSON.stringify(direct.body));
    assert.match(direct.body.error, /请打开提测单/);
    running.app.store.save([{ ...plan, data: { ...plan.data, planCase: ['CASE-017-2'] } }]);
    const changedMaterials = await submit(testLead, requestId, 'test.request.accept', acceptInput, 'request-changed-scope');
    assert.equal(changedMaterials.status, 422, JSON.stringify(changedMaterials.body));
    assert.match(changedMaterials.body.error, /用例已变更/);
    running.app.store.save([plan]);
    const accepted = await submit(testLead, requestId, 'test.request.accept', acceptInput, 'request-accept-valid');
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal((await get(tester, accepted.body.record.data.currentStatus)).data.nameZh, '已受理');
    assert.equal((await submit(testLead, requestId, 'test.request.accept', acceptInput, 'request-accept-valid')).body.replayed, true);
    const currentVersion = accepted.body.record.version;
    const action = (await actions(tester, requestId)).find(item => item.id === 'test.request.execute');
    assert.deepEqual(action.fields.find(item => item.key === 'caseId').optionIds, ['CASE-017-1', 'CASE-017-2']);
    const premature = await submit(tester, requestId, 'test.request.execute', executeInput, 'request-unfrozen', currentVersion);
    assert.equal(premature.status, 422, JSON.stringify(premature.body));
    assert.match(premature.body.error, /先冻结/);
    running.app.store.save([plan, record('CASE-017-1'), record('CASE-017-2')].map(item => ({ ...item, frozen: true })));
    assert.equal((await submit(developer, requestId, 'test.request.execute', executeInput, 'request-wrong-tester', currentVersion)).status, 403);
    assert.equal((await submit(tester, requestId, 'test.request.execute', { ...executeInput, versionId: 'VER-OTHER' }, 'request-execute-wrong-version', currentVersion)).status, 422);
    const executed = await submit(tester, requestId, 'test.request.execute', executeInput, 'request-execute-valid', currentVersion);
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    const executionReplay = await submit(tester, requestId, 'test.request.execute', executeInput, 'request-execute-valid', currentVersion);
    assert.equal(executionReplay.body.replayed, true);
    const { executionId, resultId } = executed.body.details;
    const repeatedExecution = await submit(tester, requestId, 'test.request.execute', executeInput, 'request-execute-repeat', currentVersion);
    assert.deepEqual(repeatedExecution.body.details, { executionId, resultId });
    const execution = await get(developer, executionId), result = await get(developer, resultId);
    assert.equal(execution.data.executionRequest, requestId);
    assert.equal(execution.data.executionPlan, 'PLAN-017');
    assert.deepEqual(execution.data.targetsVersion, ['VER-012']);
    assert.equal(execution.data.testedIn, 'ENV-UAT');
    assert.equal(result.data.resultOfExecution, executionId);
    assert.equal(result.data.resultCode, 'Pass');
    const { records } = (await developer('/api/state')).body;
    assert.equal(records.filter(item => item.type === 'TestExecution' && item.data.executionRequest === requestId).length, 1);
    assert.ok(records.some(item => item.type === 'Decision' && item.data.decisionAbout.includes(requestId) && item.data.ownedBy === 'PERSON-QA-LEAD'));

    const actionOf = async (client, id, actionId) => (await actions(client, id)).find(item => item.id === actionId);
    const currentStatus = async id => (await get(developer, (await get(developer, id)).data.currentStatus)).data.nameZh;
    assert.match((await actionOf(testLead, requestId, 'test.request.complete')).reason, /1 条用例待执行/);
    assert.equal((await submit(developer, requestId, 'test.request.withdraw', { evidence: '已受理后撤回' }, 'request-withdraw-accepted', currentVersion)).status, 403);
    const blocked = await submit(tester, requestId, 'test.request.execute', {
      caseId: 'CASE-017-2', resultCode: 'Blocked', evidence: '外部依赖受阻，未能完成本用例。',
    }, 'request-case-blocked', currentVersion);
    assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
    assert.match((await actionOf(testLead, requestId, 'test.request.complete')).reason, /1 条用例受阻/);
    assert.equal((await submit(developmentLead, requestId, 'test.request.return', { reason: '尝试退回' }, 'request-return-denied', currentVersion)).status, 403);
    const returned = await submit(testLead, requestId, 'test.request.return', { reason: '外部依赖未就绪，请研发重新安排。' }, 'request-return-valid', currentVersion);
    assert.equal(returned.status, 200, JSON.stringify(returned.body));
    assert.equal(await currentStatus(requestId), '已退回');
    assert.equal((await get(developer, blocked.body.details.resultId)).data.resultCode, 'Blocked');
    assert.equal((await get(developer, executionId)).data.executionRequest, requestId);

    const resubmit = key => submit(developer, 'VER-012', 'test.request.submit', submitInput, key);
    const withdrawnDraft = await resubmit('request-resubmit-after-return');
    assert.equal(withdrawnDraft.status, 200, JSON.stringify(withdrawnDraft.body));
    const withdrawalId = withdrawnDraft.body.details.requestId;
    const withdrawal = { evidence: '研发调整提测时间。' };
    assert.equal((await submit(developmentLead, withdrawalId, 'test.request.withdraw', withdrawal, 'request-withdraw-other')).status, 403);
    const withdrawn = await submit(developer, withdrawalId, 'test.request.withdraw', withdrawal, 'request-withdraw-valid');
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
    assert.equal(await currentStatus(withdrawalId), '已撤回');
    assert.equal((await submit(developer, withdrawalId, 'test.request.withdraw', withdrawal, 'request-withdraw-valid')).body.replayed, true);
    const nextRound = await resubmit('request-resubmit-after-withdrawal');
    assert.equal(nextRound.status, 200, JSON.stringify(nextRound.body));
    const nextId = nextRound.body.details.requestId;
    const nextAccepted = await submit(testLead, nextId, 'test.request.accept', acceptInput, 'request-accept-next-round');
    assert.equal(nextAccepted.status, 200, JSON.stringify(nextAccepted.body));
    const nextVersion = nextAccepted.body.record.version;
    assert.match((await actionOf(testLead, nextId, 'test.request.complete')).reason, /2 条用例待执行/);
    assert.equal((await submit(tester, nextId, 'test.request.execute', executeInput, 'request-next-pass', nextVersion)).status, 200);
    const failed = await submit(tester, nextId, 'test.request.execute', {
      caseId: 'CASE-017-2', resultCode: 'Fail', evidence: '验证发现与预期不符，已登记缺陷。',
    }, 'request-next-fail', nextVersion);
    assert.equal(failed.status, 200, JSON.stringify(failed.body));
    const qaFailure = await get(testLead, failed.body.details.resultId);
    assert.equal(qaFailure.data.resultCode, 'Fail');
    const [defectId] = qaFailure.data.revealsDefect;
    const [qaDocumentId] = qaFailure.data.supportedBy;
    const defect = await get(testLead, defectId);
    assert.deepEqual(defect.data.blocks, ['VER-012']);
    assert.deepEqual(defect.data.supportedBy, [qaFailure.id]);

    const algorithmRequest = await submit(developer, 'VER-012', 'test.request.submit', { ...submitInput, planId: 'ALGORITHM-PLAN' }, 'algorithm-request-for-wence');
    assert.equal(algorithmRequest.status, 200, JSON.stringify(algorithmRequest.body));
    const algorithmRequestId = algorithmRequest.body.details.requestId;
    const algorithmAccept = await submit(algorithmLead, algorithmRequestId, 'test.request.accept', acceptInput, 'algorithm-accept-for-wence');
    assert.equal(algorithmAccept.status, 200, JSON.stringify(algorithmAccept.body));
    const algorithmRun = await submit(algorithmLead, algorithmRequestId, 'test.request.execute', {
      caseId: 'ALGORITHM-CASE', resultCode: 'Pass', evidence: '评测环境的相同版本输出符合指标。',
    }, 'algorithm-execution-for-wence', algorithmAccept.body.record.version);
    assert.equal(algorithmRun.status, 200, JSON.stringify(algorithmRun.body));
    const { executionId: algorithmExecutionId, resultId: algorithmResultId } = algorithmRun.body.details;
    assert.deepEqual((await get(algorithmLead, algorithmExecutionId)).data.targetsVersion, ['VER-012']);
    jointCheck = { requestId: nextId, qaResultId: qaFailure.id, defectId, qaDocumentId, algorithmExecutionId, algorithmResultId };
    for (const [client, question, ownEvidenceId, otherEvidenceId] of [
      [testLead, '核对本版本失败用例和阻塞缺陷。', defectId, algorithmResultId],
      [algorithmLead, '核对同一版本由算法部实际执行的结果。', algorithmResultId, defectId],
    ]) {
      const answer = await client('/api/wence/chat', 'POST', { message: question, requestId: randomUUID() });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      const references = answer.body.thread.messages.at(-1).references.map(item => item.id);
      assert.ok(references.includes('VER-012') && references.includes(ownEvidenceId));
      assert.ok(!references.includes(otherEvidenceId));
      assert.equal((await client('/api/wence?evidenceId=' + ownEvidenceId)).status, 200);
      assert.equal((await client('/api/wence?evidenceId=' + otherEvidenceId)).status, 404);
    }
    assert.equal((await get(testLead, qaDocumentId)).type, 'DocumentVersion');
    assert.equal((await actionOf(testLead, nextId, 'test.request.complete')).enabled, true);
    assert.equal((await submit(tester, nextId, 'test.request.complete', {}, 'request-complete-denied', nextVersion)).status, 403);
    const finished = await submit(testLead, nextId, 'test.request.complete', {}, 'request-complete-valid', nextVersion);
    assert.equal(finished.status, 200, JSON.stringify(finished.body));
    assert.equal(await currentStatus(nextId), '已完成');
    assert.equal((await submit(testLead, nextId, 'test.request.complete', {}, 'request-complete-valid', nextVersion)).body.replayed, true);
    assert.equal((await resubmit('request-resubmit-after-completion')).status, 200);
  } finally {
    await running.app.close();
  }
});

test('会话只存令牌摘要，旧会话迁移后仍可使用且退出立即失效', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rd-session-test-'));
  const filename = join(dir, 'work.sqlite');
  const legacy = randomBytes(32).toString('hex');
  const transform = token => `sha256:${createHash('sha256').update(token).digest('hex')}`;
  let running;
  try {
    running = await start(filename);
    running.app.store.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(legacy, 'member', Date.now() + 60_000);
    await running.app.close();
    running = null;

    running = await start(filename);
    const client = running.client();
    const headers = { Cookie: `rd_session=${legacy}` };
    const keys = () => running.app.store.db.prepare('SELECT token FROM sessions').all().map(row => row.token);
    assert.deepEqual(keys(), [transform(legacy)]);
    assert.equal((await client('/api/session', 'GET', undefined, headers)).body.user?.id, 'member');

    const loginResult = await client('/api/login', 'POST', { username: 'admin', password: fixturePassword });
    assert.equal(loginResult.status, 200);
    const current = loginResult.headers.get('set-cookie').match(/^rd_session=([a-f0-9]{64})/)[1];
    assert.deepEqual(new Set(keys()), new Set([transform(legacy), transform(current)]));
    assert.equal((await client('/api/session')).body.user?.id, 'admin');
    running.app.store.db.prepare('UPDATE sessions SET expires=? WHERE token=?').run(Date.now() - 1, transform(current));
    assert.equal((await client('/api/session')).body.user, null);
    assert.equal((await client('/api/logout', 'POST', {}, headers)).status, 200);
    assert.equal((await client('/api/session', 'GET', undefined, headers)).body.user, null);
    assert.ok(!keys().includes(transform(legacy)));
  } finally {
    await running?.app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('正式账号可修改本人密码，管理员重置他人密码后目标账号需重新登录', async () => {
  const running = await listen(createApp({ filename: ':memory:', initialAdmin: { username: 'lin.admin', name: '林芮' }, initialPassword: fixturePassword }));
  const changedPassword = randomBytes(18).toString('base64url');
  const resetPassword = randomBytes(18).toString('base64url');
  const username = 'chen.engineer';
  try {
    const admin = running.client(), member = running.client(), otherSession = running.client(), guest = running.client();
    await login(admin, 'lin.admin');
    const { body: { record: person } } = await admin('/api/records', 'POST', { type: 'Person', data: { nameZh: '陈旭' } });
    const opened = await admin('/api/accounts', 'POST', {
      username, name: '陈旭', personId: person.id, role: 'member', password: fixturePassword, expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    });
    assert.equal(opened.status, 201);
    await login(member, username);
    await login(otherSession, username);

    const change = { currentPassword: fixturePassword, newPassword: changedPassword };
    const reset = { username, newPassword: resetPassword };
    assert.equal((await guest('/api/account/password', 'POST', change)).status, 401);
    assert.equal((await member('/api/accounts/password', 'POST', reset)).status, 403);
    assert.equal((await admin('/api/accounts/password', 'POST', { ...reset, username: 'lin.admin' })).status, 400);
    assert.equal((await member('/api/account/password', 'POST', { ...change, newPassword: '短密码' })).status, 400);
    const incorrect = await member('/api/account/password', 'POST', { ...change, currentPassword: resetPassword });
    assert.equal(incorrect.status, 400);
    assert.equal(incorrect.body.error, '当前密码不正确');

    const concurrent = await Promise.all([member, otherSession].map(client => client('/api/account/password', 'POST', change)));
    assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 401]);
    assert.equal(concurrent.find(response => response.status === 200).body.message, '密码已修改，请重新登录');
    assert.match(concurrent.find(response => response.status === 200).headers.get('set-cookie'), /Max-Age=0/);
    for (const client of [member, otherSession]) assert.equal((await client('/api/session')).body.user, null);
    assert.equal((await guest('/api/login', 'POST', { username, password: fixturePassword })).status, 401);
    assert.equal((await login(member, username, changedPassword)).personId, person.id);

    const resetResult = await admin('/api/accounts/password', 'POST', reset);
    assert.equal(resetResult.status, 200);
    assert.equal(resetResult.body.message, '密码已重置');
    assert.equal((await member('/api/session')).body.user, null);
    assert.equal((await guest('/api/login', 'POST', { username, password: changedPassword })).status, 401);
    await login(member, username, resetPassword);
    const accounts = await admin('/api/accounts');
    assert.equal(accounts.status, 200);
    assert.deepEqual(accounts.body.accounts.find(account => account.username === username), opened.body.account);
    const audit = running.app.store.audits().filter(item => item.action.startsWith('account.password.'));
    assert.deepEqual(audit.map(({ actor, action, subject, result }) => [actor, action, subject, result]), [
      ['lin.admin', 'account.password.reset', person.id, '成功'],
      [username, 'account.password.change', person.id, '成功'],
    ]);
    for (const password of [fixturePassword, changedPassword, resetPassword]) assert.ok(!JSON.stringify(audit).includes(password));
  } finally { await running.app.close(); }
});

test('正式空库只开通指定管理员，个人开户后记录来源随业务办理和导入保存', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rd-work-database-'));
  const filename = join(directory, 'work.sqlite');
  const initialAdmin = { username: 'lin.admin', name: '林芮' };
  let running;
  try {
    assert.throws(() => createApp({ filename, initialAdmin, initialPassword: '' }), /首次启动请设置/);
    running = await listen(createApp({ filename, initialAdmin, initialPassword: fixturePassword }));
    const admin = running.client(), manager = running.client(), member = running.client();
    await login(admin, initialAdmin.username);
    const initial = (await admin('/api/state')).body;
    assert.equal(initial.workDatabase, true);
    assert.deepEqual(initial.records.filter(item => !['DataSource', 'SourceRecord'].includes(item.type)).map(item => item.type), ['ControlledConcept', 'Person']);
    assert.ok(!initial.governanceReviewIds.some(id => id.startsWith('RD-ORIGIN-') || id.startsWith('RD-SOURCE-')));
    assert.deepEqual((await admin('/api/accounts')).body.accounts.map(account => account.username), [initialAdmin.username]);
    assert.equal((await admin('/api/login', 'POST', { username: 'manager', password: fixturePassword })).status, 401);
    const create = async (client, type, data) => {
      const response = await client('/api/records', 'POST', { type, data });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      return response.body.record;
    };
    const get = async (client, id) => {
      const response = await client(`/api/records/${id}`);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.record;
    };
    const openAccount = async (name, username, role) => {
      const person = await create(admin, 'Person', { nameZh: name });
      const input = { username, name, role, personId: person.id, password: fixturePassword };
      assert.equal((await admin('/api/accounts', 'POST', input)).status, 201);
      return person;
    };
    const managerPerson = await openAccount('梁悦', 'liang.manager', 'manager');
    const memberPerson = await openAccount('许宁', 'xu.engineer', 'member');
    assert.equal((await admin('/api/accounts', 'POST', {
      username: 'xu.backup', name: '许宁', role: 'member', personId: memberPerson.id, password: fixturePassword,
    })).status, 409);
    const { accounts } = (await admin('/api/accounts')).body;
    const { version } = accounts.find(account => account.username === 'xu.engineer');
    const transfer = await admin('/api/accounts', 'POST', { username: 'xu.engineer', version, personId: managerPerson.id });
    assert.equal(transfer.status, 409);
    assert.match(transfer.body.error, /沿用原人员档案/u);
    assert.equal((await login(manager, 'liang.manager')).personId, managerPerson.id);
    assert.equal((await login(member, 'xu.engineer')).personId, memberPerson.id);
    assert.equal((await member('/api/accounts')).status, 403);
    const project = await create(manager, 'Project', { nameZh: '研发样机资料归档' });
    const task = await create(manager, 'Task', { nameZh: '整理样机接线表', taskInProject: project.id, ownedBy: memberPerson.id });
    assert.equal(task.data.isSynthetic, false);
    const origin = await get(member, task.data.sourcedFrom[0]);
    assert.equal(origin.data.sourceKey, task.id);
    assert.equal(origin.data.nameZh, '页面登记');
    assert.match(origin.data.description, /liang\.manager/);
    assert.equal((await admin(`/api/records/${origin.id}`, 'PUT', { version: origin.version, data: { ...origin.data, nameZh: '修改来源' } })).status, 403);
    assert.equal((await member(`/api/records/${task.id}`, 'PUT', {
      version: task.version, data: { ...task.data, nameZh: '归档样机接线表', sourcedFrom: [], isSynthetic: true },
    })).status, 200);
    const beforeStart = await get(member, task.id);
    assert.deepEqual(beforeStart.data.sourcedFrom, [origin.id]);
    assert.equal(beforeStart.data.isSynthetic, false);
    const started = await member(`/api/records/${task.id}/actions/task.start`, 'POST', {
      version: beforeStart.version, requestId: 'work-db-start-task', input: {},
    });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const state = (await manager('/api/state')).body;
    const transition = state.records.find(item => item.type === 'StateRecord' && item.data.stateOf === task.id);
    const transitionOrigin = await get(manager, transition.data.sourcedFrom[0]);
    assert.equal(transitionOrigin.data.nameZh, '业务办理');
    assert.match(transitionOrigin.data.description, /xu\.engineer/);
    const restricted = await create(admin, 'Document', { nameZh: '受限附件', securityLevel: 'restricted' });
    assert.equal((await member(`/api/records/${restricted.data.sourcedFrom[0]}`)).status, 404);
    const data = { entityId: 'DOC-ARCHIVE-001', nameZh: '历史接线清单' };
    const imported = { sourceName: '试验设备历史台账.json', records: [{ id: data.entityId, type: 'Document', data }] };
    const preview = await admin('/api/import/preview', 'POST', imported);
    assert.equal(preview.body.valid, true, JSON.stringify(preview.body));
    assert.equal((await admin('/api/import', 'POST', { ...imported, records: preview.body.records })).body.added, 1);
    const repeated = (await admin('/api/import', 'POST', imported)).body;
    assert.equal(repeated.added, 0);
    assert.equal(repeated.duplicates, 1);
    const stored = await get(admin, data.entityId);
    const importedOrigin = await get(admin, stored.data.sourcedFrom[0]);
    assert.equal(stored.data.isSynthetic, false);
    assert.equal(importedOrigin.data.sourceFile, imported.sourceName);
    assert.equal((await admin('/api/import', 'POST', { ...imported, records: [row('Document', 'DOC-SAMPLE-001')] })).status, 422);
    await running.app.close();
    running = undefined;
    running = await listen(createApp({ filename }));
    const returning = running.client();
    await login(returning, 'xu.engineer');
    assert.deepEqual((await get(returning, task.id)).data.sourcedFrom, [origin.id]);
  } finally {
    if (running) await running.app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('投入成本按同范围确认的工时核算，保存时重新核对并保留来源', async () => {
  const projectId = 'PRJ-A', budgetId = 'COST-BUDGET-A', rateId = 'COST-RATE-A';
  const seed = () => [...fixture(),
    row('ControlledConcept', 'STATUS-SUBMITTED', { nameZh: '已提交' }),
    row('TimePeriod', 'COST-PERIOD', { nameZh: '十一月', periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    row('Document', 'COST-BASIS', { nameZh: '月度人工预算编制表' }),
    row('Budget', budgetId, { nameZh: '十一月人工预算', amountFor: projectId, amount: 500, amountKind: '人工预算',
      currency: 'CNY', inPeriod: 'COST-PERIOD', accountingBasis: '管理核算', taxBasis: '不含税', supportedBy: ['COST-BASIS'], currentStatus: 'STATUS-DRAFT' }),
    row('PriceRecord', rateId, { nameZh: '工程人工费率', priceFor: projectId, revisionId: 'V1.0', scopeKey: 'PRJ-A/2026-11',
      unitPrice: 120, unitCode: 'person-hour', currency: 'CNY', taxBasis: '不含税', effectiveFrom: '2026-11-01', ownedBy: 'PERSON-MANAGER' }),
    ...[['COST-LOG-A', 2.5, '2026-11-06'], ['COST-LOG-B', 1.25, '2026-11-07']].map(([id, effortValue, reportedDate]) =>
      row('WorkLog', id, { workFor: 'TASK-A', workAssignee: 'PERSON-CHEN', ownedBy: 'PERSON-CHEN', reportedDate,
        effortValue, effortUnit: 'person-hour', currentStatus: 'STATUS-SUBMITTED' })),
  ];
  const running = await start(':memory:', seed);
  try {
    const manager = running.client(), admin = running.client(), viewer = running.client();
    await login(manager, 'manager'); await login(admin, 'admin'); await login(viewer, 'viewer');
    const runAction = async (id, action) => {
      const { record } = (await manager(`/api/records/${id}`)).body;
      const result = await manager(`/api/records/${id}/actions/${action}`, 'POST', {
        version: record.version, requestId: `cost-check-${id}`, input: { reason: '经办人确认本期投入范围' },
      });
      assert.equal(result.status, 200, JSON.stringify(result.body));
    };
    await runAction(budgetId, 'finance.confirm');
    await runAction('COST-LOG-A', 'worklog.confirm');
    const setup = await manager(`/api/assistant/cost-check/${projectId}`);
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    assert.deepEqual(setup.body.budgets.map(item => item.id), [budgetId]);
    assert.equal((await viewer(`/api/assistant/cost-check/${projectId}`)).status, 403);
    const review = async threadId => {
      const response = await manager('/api/assistant/chat', 'POST', {
        threadId, contextId: projectId, capabilityId: 'cost.check', message: '核对投入成本', fields: { budgetId },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const thread = response.body.thread;
      return { thread, message: thread.messages.at(-1) };
    };
    const first = await review();
    assert.equal(first.message.costCheck.actualAmount, 300);
    const confirm = ({ thread, message }) => manager(`/api/assistant/proposals/${message.proposal.id}/confirm`, 'POST', { threadId: thread.id });
    await runAction('COST-LOG-B', 'worklog.confirm');
    assert.equal((await confirm(first)).status, 409);
    const second = await review(first.thread.id);
    assert.equal(second.message.costCheck.actualAmount, 450);
    assert.equal(second.message.costCheck.difference, -50);
    const saved = await confirm(second);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual((await confirm(second)).body.recordIds, saved.body.recordIds);
    const [reportId] = saved.body.recordIds;
    const { record: report } = (await manager(`/api/records/${reportId}`)).body;
    assert.equal(report.data.reportKind, '投入成本核对');
    assert.equal(report.frozen, true);
    assert.equal(report.data.aboutEntity[0], projectId);
    assert.ok([budgetId, rateId, 'COST-LOG-A', 'COST-LOG-B'].every(id => report.data.aboutEntity.includes(id)));
    assert.match(report.data.description, /V1\.0/);
    assert.match(report.data.description, /-50\.00 CNY/);
    const { record: rate } = (await admin(`/api/records/${rateId}`)).body;
    assert.equal((await admin(`/api/records/${rateId}`, 'PUT', { version: rate.version, data: { ...rate.data, securityLevel: 'restricted' } })).status, 200);
    assert.equal((await viewer(`/api/records/${reportId}`)).status, 404);
    assert.equal((await manager(`/api/records/${reportId}`)).status, 200);
  } finally { await running.app.close(); }
});

test('价值测算复算不入库，保存校验依据版本并沿原流程确认归因', async () => {
  const calculationId = 'VALUE-SERVER-MEASURE', actualId = 'VALUE-SERVER-ACTUAL';
  const base = { priceFor: 'PRJ-A', scopeKey: '视觉标注/十月', unitCode: 'box', currency: 'CNY', taxBasis: '不含税' };
  const seed = () => [...fixture(),
    row('TimePeriod', 'VALUE-SERVER-PERIOD', { periodStart: '2026-10-01', periodEnd: '2026-11-01' }),
    row('EvaluationRule', 'VALUE-SERVER-RULE', { versionLabel: 'R1' }),
    row('PriceRecord', 'VALUE-SERVER-BASE', { ...base, unitPrice: 0.20, revisionId: 'P1' }),
    row('PriceRecord', actualId, { ...base, unitPrice: 0.15, revisionId: 'P2' }),
    row('Product', 'VALUE-SERVER-PRODUCT'),
    row('ProductVersion', 'VALUE-SERVER-VERSION', { versionOf: 'VALUE-SERVER-PRODUCT' }),
    row('VersionUsageRecord', 'VALUE-SERVER-USED', { usageFor: 'PRJ-A', usedVersion: 'VALUE-SERVER-VERSION', reportedDate: '2026-10-20' }),
    row('VersionUsageRecord', 'VALUE-SERVER-SPARE', { usageFor: 'PRJ-A', usedVersion: 'VALUE-SERVER-VERSION', reportedDate: '2026-10-27' }),
    row('ValueCalculation', calculationId, { calculationFor: 'PRJ-A', calculationRule: 'VALUE-SERVER-RULE',
      calculationInput: ['VALUE-SERVER-BASE', actualId], currency: 'CNY', scopeKey: base.scopeKey, costCategory: '人工',
      baselinePrice: 'VALUE-SERVER-BASE', actualPrice: actualId, inPeriod: 'VALUE-SERVER-PERIOD',
      inputBindings: '{}', calculationStatus: '待测算', currentStatus: 'STATUS-DRAFT' }),
  ];
  const running = await start(':memory:', seed);
  try {
    const manager = running.client(), viewer = running.client();
    await login(manager, 'manager'); await login(viewer, 'viewer');
    assert.ok((await manager('/api/state')).body.valueMeasurementIds.includes(calculationId));
    assert.ok(!(await viewer('/api/state')).body.valueMeasurementIds.includes(calculationId));
    const endpoint = `/api/records/${calculationId}/value-measurement`;
    const { body: source } = await manager(endpoint);
    assert.equal(source.rule.versionLabel, 'R1');
    assert.deepEqual(source.usages.map(item => item.id), ['VALUE-SERVER-USED', 'VALUE-SERVER-SPARE']);
    const calculate = { method: '价格差法', quantity: 10_000, actualQuantity: 10_000, quantityUnit: 'box',
      incrementalCost: 40, evidence: '同批次标注范围及质量口径一致，增量投入按 40 元计。' };
    const preview = async (actionId, input) => {
      const result = await manager(`${endpoint}/preview`, 'POST', { actionId, input });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body;
    };
    const save = (actionId, input, version, previewToken) => manager(`/api/records/${calculationId}/actions/${actionId}`, 'POST',
      { version, requestId: `value-server-${actionId}`, input, previewToken });
    const initial = await preview('value.calculate', calculate);
    assert.equal(initial.calculation.calculatedSaving, 460);
    assert.equal((await manager(endpoint)).body.calculation, null);
    const { record: price } = (await manager(`/api/records/${actualId}`)).body;
    const revised = await manager(`/api/records/${actualId}`, 'PUT', { version: price.version, data: { ...price.data, unitPrice: 0.16 } });
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    assert.equal((await save('value.calculate', calculate, source.record.version, initial.previewToken)).status, 409);
    const current = await preview('value.calculate', calculate);
    assert.equal(current.calculation.calculatedSaving, 360);
    const saved = await save('value.calculate', calculate, source.record.version, current.previewToken);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const confirm = { share: 0.8, usageId: 'VALUE-SERVER-USED', reason: '实际交付版本用于本项目，并核对业务贡献归因。' };
    const estimated = await preview('value.confirm', confirm);
    assert.equal(estimated.claim.amount, 288);
    assert.deepEqual((await manager(endpoint)).body.claims, []);
    const approved = await save('value.confirm', confirm, saved.body.record.version, estimated.previewToken);
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.record.frozen, true);
    const checked = (await manager(endpoint)).body;
    assert.deepEqual(checked.confirmedUsageIds, ['VALUE-SERVER-USED']);
    assert.equal(checked.claims[0].amount, 288);
    assert.equal(checked.calculation.actualUnitPrice, 0.16);
    assert.ok((await save('value.confirm', confirm, saved.body.record.version, estimated.previewToken)).body.replayed);
  } finally { await running.app.close(); }
});

test('已测算档案变更币种须重新测算，归因按保存时的单价和币种确认', async t => {
  const rate = { priceFor: 'PRJ-A', scopeKey: '复核', unitCode: 'box', currency: 'CNY', taxBasis: '不含税' };
  const running = await start(':memory:', () => [...fixture(),
    row('TimePeriod', 'PERIOD', { periodStart: '2026-10-01', periodEnd: '2026-11-01' }),
    row('EvaluationRule', 'RULE', { versionLabel: 'R1' }),
    row('PriceRecord', 'BASE', { ...rate, unitPrice: 0.20 }),
    row('PriceRecord', 'ACTUAL', { ...rate, unitPrice: 0.15 }),
    row('Product', 'PRODUCT'), row('ProductVersion', 'VERSION', { versionOf: 'PRODUCT' }),
    row('VersionUsageRecord', 'USED', { usageFor: 'PRJ-A', usedVersion: 'VERSION' }),
  ]);
  t.after(() => running.app.close());
  const manager = running.client();
  await login(manager, 'manager');
  const created = await manager('/api/records', 'POST', { type: 'ValueCalculation', data: {
    entityId: 'CALC', nameZh: '实际投入测算', calculationFor: 'PRJ-A', calculationRule: 'RULE',
    calculationInput: ['BASE', 'ACTUAL'], baselinePrice: 'BASE', actualPrice: 'ACTUAL',
    currency: 'CNY', scopeKey: rate.scopeKey, inPeriod: 'PERIOD',
  } });
  assert.equal(created.status, 201);
  assert.equal(created.body.record.data.calculationStatus, '待计算');
  assert.deepEqual(JSON.parse(created.body.record.data.inputBindings), {});
  const path = '/api/records/CALC';
  const calculate = { method: '价格差法', quantity: 10000, actualQuantity: 10000, quantityUnit: 'box', incrementalCost: 40, evidence: '对比相同工作量' };
  const confirm = { usageId: 'USED', share: 0.8, reason: '核实实际版本使用' };
  const preview = (actionId, input) => manager(path + '/value-measurement/preview', 'POST', { actionId, input });
  const save = (version, actionId, input, previewToken) => manager(path + '/actions/' + actionId, 'POST', { version, requestId: randomUUID(), input, previewToken });
  const calc = await save(created.body.record.version, 'value.calculate', calculate, (await preview('value.calculate', calculate)).body.previewToken);
  assert.equal(calc.body.record.data.calculatedSaving, 460);
  assert.equal(calc.body.record.data.calculationStatus, '已测算');
  const bindings = JSON.parse(calc.body.record.data.inputBindings);
  assert.deepEqual([bindings.currency, bindings.calculatedSaving, bindings.actualUnitPrice], ['CNY', 460, 0.15]);
  assert.deepEqual((await preview('value.confirm', confirm)).body.claim, { amount: 368, currency: 'CNY', share: 0.8 });
  const edit = changes => manager(path, 'PUT', { version: calc.body.record.version, changes });
  for (const changes of [{ calculatedSaving: 1000 }, { inputBindings: '{}' }]) assert.equal((await edit(changes)).status, 409);
  const changed = await edit({ currency: 'USD' });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.record.data.calculationStatus, '待计算');
  assert.equal((await preview('value.confirm', confirm)).status, 422);
  assert.equal((await save(changed.body.record.version, 'value.confirm', confirm)).status, 403);
  const reset = (await manager(path + '/value-measurement')).body;
  assert.equal(reset.calculation, null);
  assert.deepEqual(reset.claims, []);
  for (const id of ['BASE', 'ACTUAL']) {
    assert.equal((await manager('/api/records/' + id, 'PUT', { version: 1, changes: { currency: 'USD' } })).status, 200);
  }
  const revised = await save(reset.record.version, 'value.calculate', calculate, (await preview('value.calculate', calculate)).body.previewToken);
  assert.equal((await manager('/api/records/ACTUAL', 'PUT', { version: 2, changes: { unitPrice: 0.18 } })).status, 200);
  const approved = await save(revised.body.record.version, 'value.confirm', confirm, (await preview('value.confirm', confirm)).body.previewToken);
  assert.equal(approved.status, 200);
  const result = (await manager(path + '/value-measurement')).body;
  assert.equal(result.calculation.actualUnitPrice, 0.15);
  assert.equal(result.claims[0].currency, 'USD');
  assert.equal(result.claims[0].amount, 368);
});

test('人员匹配核对能力与同期安排，沿原流程确认并可重复读取回执', async () => {
  const seed = () => [
    ...fixture().map(item => item.id === 'TASK-A' ? { ...item, data: { ...item.data, targetsSkill: ['STAFF-TEST-SKILL'] } } : item),
    row('ControlledConcept', 'STAFF-STATUS-CONFIRMED', { nameZh: '已确认' }),
    row('Skill', 'STAFF-TEST-SKILL', { nameZh: '接口联调' }),
    row('Document', 'STAFF-TEST-DOC', { nameZh: '接口联调评价记录' }),
    row('CapabilityAssessment', 'STAFF-TEST-ASSESS', {
      assessesAgent: 'PERSON-CHEN', assessesCapability: 'STAFF-TEST-SKILL', assessedBy: ['PERSON-MANAGER'],
      supportedBy: ['STAFF-TEST-DOC'], resultCode: '达标', effectiveFrom: '2026-11-01', effectiveTo: '2027-01-01',
      currentStatus: 'STAFF-STATUS-CONFIRMED',
    }, true),
  ];
  const running = await start(':memory:', seed);
  try {
    const manager = running.client(), member = running.client(), admin = running.client();
    await login(manager, 'manager'); await login(member, 'member'); await login(admin, 'admin');
    assert.deepEqual((await manager('/api/staffing-match')).body.tasks.map(task => task.id), ['TASK-A']);
    assert.equal((await member('/api/staffing-match')).status, 403);
    const query = { taskId: 'TASK-A', start: '2026-11-23', end: '2026-11-23', hours: 4 };
    const preview = input => manager('/api/staffing-match/preview', 'POST', input);
    assert.equal((await preview({ ...query, taskId: 'TASK-B' })).status, 403);
    assert.equal((await preview({ ...query, end: '2026-02-30' })).status, 422);
    const initial = await preview(query);
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    const candidate = initial.body.candidates.find(item => item.person.id === 'PERSON-CHEN');
    assert.equal(candidate.status, 'recommended');
    assert.equal(candidate.assessments[0].evidence[0].id, 'STAFF-TEST-DOC');
    const overlapping = await manager('/api/records', 'POST', { type: 'WorkAllocation', data: {
      nameZh: '已有工作安排', workFor: 'TASK-A', workAssignee: 'PERSON-CHEN', effectiveFrom: '2026-11-23',
      effectiveTo: '2026-11-24', effortValue: 2, effortUnit: 'person-hour',
    } });
    assert.equal(overlapping.status, 201, JSON.stringify(overlapping.body));
    const draft = overlapping.body.record;
    assert.equal((await manager(`/api/records/${draft.id}/actions/work.assign`, 'POST', { version: draft.version,
      requestId: 'staff-test-existing', input: { reason: '按已确认交付计划安排两人时' } })).status, 200);
    const confirm = previewToken => manager('/api/staffing-match/confirm', 'POST', { ...query, personId: 'PERSON-CHEN',
      reason: '已核对联调能力及两人时原安排，本次另安排四人时', requestId: 'staff-test-confirm', previewToken });
    assert.equal((await confirm(candidate.previewToken)).status, 409);
    const checked = (await preview(query)).body.candidates.find(item => item.person.id === 'PERSON-CHEN');
    assert.equal(checked.status, 'review');
    assert.equal(checked.allocations[0].hours, 2);
    assert.equal((await manager('/api/state')).body.records.filter(item => item.type === 'WorkAllocation').length, 1);
    const saved = await confirm(checked.previewToken);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const allocation = saved.body.record;
    assert.deepEqual([allocation.type, allocation.data.workAssignee, allocation.data.workFor,
      allocation.data.effectiveFrom, allocation.data.effectiveTo, allocation.data.effortValue],
    ['WorkAllocation', 'PERSON-CHEN', 'TASK-A', '2026-11-23', '2026-11-24', 4]);
    assert.ok(allocation.data.supportedBy.includes('STAFF-TEST-ASSESS'));
    assert.equal((await member(`/api/records/${allocation.id}`)).body.record.data.workFor, 'TASK-A');
    assert.ok((await confirm(checked.previewToken)).body.replayed);
    const state = (await manager('/api/state')).body;
    assert.equal(state.records.filter(item => item.type === 'WorkAllocation').length, 2);
    assert.equal(state.records.find(item => item.id === allocation.data.currentStatus).data.nameZh, '已生效');
    const { record: person } = (await admin('/api/records/PERSON-CHEN')).body;
    const secured = await admin('/api/records/PERSON-CHEN', 'PUT', { version: person.version,
      data: { ...person.data, ownedBy: 'PERSON-MANAGER', securityLevel: 'restricted' } });
    assert.equal(secured.status, 200, JSON.stringify(secured.body));
    assert.equal((await member(`/api/records/${allocation.id}`)).status, 404);
  } finally { await running.app.close(); }
});

test('设备与环境调配核对占用和校准，同编号确认草稿并交给设备经办人', async () => {
  const envId = 'RESOURCE-TEST-ENV', equipmentId = 'RESOURCE-TEST-DEVICE', draftId = 'RESOURCE-TEST-DRAFT';
  const seed = () => [
    ...fixture(),
    row('ControlledConcept', 'RESOURCE-STATUS-BOOKED', { nameZh: '已分配' }),
    row('ControlledConcept', 'RESOURCE-STATUS-REVIEWED', { nameZh: '已确认' }),
    row('Environment', envId, { environmentKind: '集成验证', networkZone: '内网' }),
    row('Equipment', equipmentId, { serialNumber: 'AC-1203' }),
    row('Document', 'RESOURCE-TEST-CERT', { nameZh: '信号采集器校准报告' }),
    row('CalibrationRecord', 'RESOURCE-TEST-CAL', { calibrationOf: equipmentId,
      effectiveFrom: '2026-11-01', effectiveTo: '2027-01-01', supportedBy: ['RESOURCE-TEST-CERT'], currentStatus: 'RESOURCE-STATUS-REVIEWED' }),
    row('ResourceAllocation', 'RESOURCE-TEST-SLOT-1', { allocatedResource: envId, allocatedTo: 'TASK-A',
      quantity: 3, unitCode: 'seat', effectiveFrom: '2026-12-07', effectiveTo: '2026-12-08', currentStatus: 'RESOURCE-STATUS-BOOKED' }),
    row('ResourceAllocation', 'RESOURCE-TEST-SLOT-2', { allocatedResource: envId, allocatedTo: 'TASK-B',
      quantity: 4, unitCode: 'seat', effectiveFrom: '2026-12-08', effectiveTo: '2026-12-09', currentStatus: 'RESOURCE-STATUS-BOOKED',
      securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' }),
    row('ResourceAllocation', draftId, { allocatedResource: envId, allocatedTo: 'TASK-A', ownedBy: 'PERSON-CHEN',
      quantity: 2, unitCode: 'seat', effectiveFrom: '2026-12-07', effectiveTo: '2026-12-09', currentStatus: 'STATUS-DRAFT' }),
  ];
  const running = await start(':memory:', seed);
  try {
    const manager = running.client(), member = running.client();
    await login(manager, 'manager'); await login(member, 'member');
    const options = await manager(`/api/resource-scheduling?allocationId=${draftId}`);
    assert.equal(options.status, 200, JSON.stringify(options.body));
    assert.equal(options.body.draft.end, '2026-12-08');
    assert.deepEqual(options.body.uses.map(item => item.id).sort(), ['PRJ-A', 'TASK-A']);
    assert.equal((await member('/api/resource-scheduling')).status, 403);
    const endpoint = '/api/resource-scheduling';
    const preview = query => manager(`${endpoint}/preview`, 'POST', query);
    const confirm = (query, previewToken, requestId) => manager(`${endpoint}/confirm`, 'POST', {
      ...query, previewToken, requestId, reason: '核对原预约和可用容量后确认',
    });
    const query = { resourceId: envId, allocatedTo: 'TASK-A', start: '2026-12-07', end: '2026-12-08',
      quantity: 2, unitCode: 'seat', capacity: 6, allocationId: draftId };
    assert.equal((await preview({ ...query, allocatedTo: 'TASK-B' })).status, 403);
    const checked = await preview(query);
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    assert.equal(checked.body.canConfirm, true);
    assert.equal(checked.body.peak, 4);
    assert.deepEqual(checked.body.slots.map(slot => [slot.start, slot.end, slot.used, slot.remaining]),
      [['2026-12-07', '2026-12-07', 3, 3], ['2026-12-08', '2026-12-08', 4, 2]]);
    assert.equal(checked.body.hiddenBookings, 1);
    assert.ok(!JSON.stringify(checked.body).includes('RESOURCE-TEST-SLOT-2'));
    assert.equal((await manager(`/api/records/${draftId}`)).body.record.data.currentStatus, 'STATUS-DRAFT');
    assert.equal((await confirm({ ...query, quantity: 3 }, checked.body.previewToken, 'resource-test-env')).status, 409);
    const assigned = await confirm(query, checked.body.previewToken, 'resource-test-env');
    assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
    assert.equal(assigned.body.record.id, draftId);
    assert.equal(assigned.body.record.data.effectiveTo, '2026-12-09');
    assert.ok((await confirm(query, checked.body.previewToken, 'resource-test-env')).body.replayed);
    const deviceQuery = { ...query, resourceId: equipmentId, allocationId: undefined, unitCode: 'each', quantity: 1, capacity: 1 };
    const device = (await preview(deviceQuery)).body;
    assert.equal(device.calibrations[0].evidence[0].id, 'RESOURCE-TEST-CERT');
    const reservation = await confirm(deviceQuery, device.previewToken, 'resource-test-device');
    assert.equal(reservation.status, 200, JSON.stringify(reservation.body));
    const saved = reservation.body.record;
    assert.equal(saved.data.ownedBy, 'PERSON-CHEN');
    assert.ok(saved.data.supportedBy.includes('RESOURCE-TEST-CAL'));
    const detailPath = `/api/records/${saved.id}`;
    assert.equal((await member(detailPath, 'PUT', { version: saved.version, data: { ...saved.data, quantity: 2 } })).status, 409);
    const use = await member(`${detailPath}/actions/resource.use`, 'POST', { requestId: 'resource-test-use', version: saved.version,
      input: { evidence: '核对设备编号后领用' } });
    assert.equal(use.status, 200, JSON.stringify(use.body));
    const released = await member(`${detailPath}/actions/resource.release`, 'POST', { requestId: 'resource-test-release', version: use.body.record.version,
      input: { evidence: '设备归还到柜台' } });
    assert.equal(released.status, 200, JSON.stringify(released.body));
    assert.equal((await manager('/api/state')).body.records.find(item => item.id === released.body.record.data.currentStatus).data.nameZh, '已释放');
  } finally { await running.app.close(); }
});

test('采购准备沿用草稿编号和证据，提交后从主管待办批准', async () => {
  const orderId = 'BUY-TEST-DRAFT', lineId = 'BUY-TEST-LINE', itemId = 'BUY-TEST-SPEC';
  const seed = () => [
    ...fixture(),
    row('MaterialSpec', itemId, { modelText: '量程 0–10 A，R2' }),
    row('Organization', 'BUY-TEST-VENDOR-A'), row('Organization', 'BUY-TEST-VENDOR-B'),
    row('Document', 'BUY-TEST-QUOTE-A'), row('Document', 'BUY-TEST-QUOTE-B'),
    row('Document', 'BUY-TEST-NEED-DOC'),
    ...['A', 'B'].map((suffix, index) => row('PriceRecord', `BUY-TEST-PRICE-${suffix}`, {
      priceFor: itemId, priceSupplier: `BUY-TEST-VENDOR-${suffix}`, unitPrice: index ? 88.5 : 95,
      unitCode: '只', currency: 'CNY', taxBasis: '含税', scopeKey: '校准工装采购', effectiveFrom: '2020-01-01', effectiveTo: '2099-01-01',
      supportedBy: [`BUY-TEST-QUOTE-${suffix}`],
    })),
    row('ProcurementOrder', orderId, { ownedBy: 'PERSON-CHEN', aboutEntity: ['PRJ-A'], suppliedBy: ['BUY-TEST-VENDOR-A'], description: '校准工装改造' }),
    row('ProcurementLine', lineId, { ownedBy: 'PERSON-CHEN', procurementLineOf: orderId, amountFor: orderId, purchasesItem: itemId,
      quantity: 7, unitPrice: 95, amount: 665, unitCode: '只', currency: 'CNY', amountKind: '采购预算',
      supportedBy: [itemId, 'BUY-TEST-PRICE-A', 'BUY-TEST-QUOTE-A', 'BUY-TEST-NEED-DOC'] }),
  ];
  const running = await start(':memory:', seed);
  try {
    const member = running.client(), manager = running.client(), viewer = running.client();
    await login(member, 'member'); await login(manager, 'manager'); await login(viewer, 'viewer');
    const endpoint = '/api/procurement-preparation';
    const options = () => member(`${endpoint}?orderId=${orderId}`);
    assert.equal((await viewer(endpoint)).status, 403);
    const initial = await options();
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    const price = await member(`${endpoint}/item?itemId=${itemId}&orderId=${orderId}`);
    assert.equal(price.status, 200, JSON.stringify(price.body));
    assert.ok(price.body.prices.find(item => item.id === 'BUY-TEST-PRICE-B').usable);
    const input = { orderId, version: initial.body.draft.version, draftToken: initial.body.draftToken,
      title: '校准工装改造采购', purpose: '补齐 6 只转接件用于校准工装', projectId: 'PRJ-A', requestId: 'procurement-test-save',
      lines: [{ id: lineId, itemId, title: 'R2 转接件', quantity: 6, unitCode: '只', currency: 'CNY',
        unitPrice: 88.5, priceId: 'BUY-TEST-PRICE-B', note: '', basisToken: price.body.basisToken }] };
    assert.equal((await member(`${endpoint}/save`, 'POST', { ...input, draftToken: '旧明细' })).status, 409);
    assert.equal((await member(`${endpoint}/save`, 'POST', { ...input, lines: [{ ...input.lines[0], unitCode: '箱' }] })).status, 422);
    const saved = await member(`${endpoint}/save`, 'POST', input);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.record.id, orderId);
    assert.deepEqual(saved.body.record.data.suppliedBy, ['BUY-TEST-VENDOR-B']);
    assert.ok((await member(`${endpoint}/save`, 'POST', input)).body.replayed);
    const readLine = async () => (await member(`/api/records/${lineId}`)).body.record;
    const line = await readLine();
    assert.equal(line.data.amount, 531);
    assert.deepEqual(line.data.supportedBy.sort(), [itemId, 'BUY-TEST-NEED-DOC', 'BUY-TEST-PRICE-B', 'BUY-TEST-QUOTE-B'].sort());
    const submitted = await member(`/api/records/${orderId}/actions/procurement.submit`, 'POST', {
      version: saved.body.record.version, requestId: 'procurement-test-submit', input: { evidence: '核对规格和报价原件后提交' },
    });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    assert.equal(submitted.body.record.frozen, true);
    assert.equal((await member(`/api/records/${lineId}`, 'PUT', { version: line.version, data: { ...line.data, quantity: 5 } })).status, 409);
    assert.equal((await member('/api/records', 'POST', { type: 'ProcurementLine',
      data: { ...line.data, entityId: 'BUY-TEST-UNAPPROVED-LINE' } })).status, 409);
    const managerState = (await manager('/api/state')).body;
    assert.equal(managerState.notifications.find(item => item.id === orderId).actionId, 'procurement.approve');
    const approved = await manager(`/api/records/${orderId}/actions/procurement.approve`, 'POST', {
      version: submitted.body.record.version, requestId: 'procurement-test-approve', input: { reason: '按复核后清单批准' },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal((await readLine()).data.amount, 531);

    const manualBasis = (await member(`${endpoint}/item?itemId=${itemId}`)).body;
    const manual = await member(`${endpoint}/save`, 'POST', {
      title: '新耗材补库', purpose: '补充调试用件', requestId: 'procurement-test-manual',
      lines: [{ itemId, title: 'R2 转接件补库', quantity: 5, unitCode: '只', currency: 'CNY', unitPrice: 90,
        note: '按部门补库预算每只 90 元估算', basisToken: manualBasis.basisToken }],
    });
    assert.equal(manual.status, 200, JSON.stringify(manual.body));
    const manualLine = (await member('/api/state')).body.records.find(item => item.data.procurementLineOf === manual.body.record.id);
    assert.equal(manualLine.data.amount, 450);
    assert.ok(!Object.hasOwn(manualLine.data, 'taxBasis'));
    assert.match(manualLine.data.description, /部门补库预算/);
  } finally { await running.app.close(); }
});

test('治理负责人调整待核对身份，沿原动作确认并回查冻结的核对依据', async () => {
  const endpoint = '/api/governance-review';
  const mapping = { sourceNamespace: '项目台账/项目', sourceKey: 'P-2026-013', mappingStatus: 'Proposed' };
  const seed = () => [
    ...fixture(),
    row('EntityReference', 'GOV-OLD', { ...mapping, mapsToEntity: 'PRJ-A' }),
    row('EntityReference', 'GOV-DRAFT', { ...mapping, mapsToEntity: 'PRJ-B' }),
    row('EntityReference', 'GOV-OTHER', { ...mapping, sourceNamespace: '其他部门/项目', mapsToEntity: 'PRJ-B' }),
  ];
  let drafted = 0;
  const running = await listen(createApp({ filename: ':memory:', seed, initialPassword: fixturePassword,
    governanceReviewRuntimeOptions: { run: async ({ assistantId, input }) => {
      drafted++;
      assert.equal(assistantId, 'governance-review');
      assert.equal(input.拟映射对象, '报告平台交付');
      assert.ok(input.冲突.some(item => item.问题 === '同一来源编号映射到不同对象'));
      return { value: { note: '核对原台账后统一映射到报告平台交付。' } };
    } },
  }));
  try {
    const admin = running.client(), viewer = running.client();
    await login(admin, 'admin'); await login(viewer, 'viewer');
    const contextId = 'GOV-DRAFT';
    const review = await admin(`${endpoint}?contextId=${contextId}`);
    assert.equal(review.status, 200, JSON.stringify(review.body));
    assert.deepEqual(review.body.targets.map(item => item.id).sort(), ['PRJ-A', 'PRJ-B']);
    assert.ok(!review.body.findings.flatMap(item => item.records).some(item => item.id === 'GOV-OTHER'));
    assert.ok(review.body.affected.some(item => item.type === 'EntityReference' && item.pages.some(page => page.route === 'D11/sources')));
    const inspect = await admin(`${endpoint}/inspect`, 'POST', { candidate: { id: 'PRJ-A', type: 'Project', row: 2,
      data: { entityId: 'PRJ-A', nameZh: '更名项目', ownerName: '台账负责人' } } });
    assert.equal(inspect.status, 200, JSON.stringify(inspect.body));
    assert.ok(inspect.body.findings.some(item => item.kind === 'identity'));
    assert.ok(inspect.body.findings.some(item => item.kind === 'field' && item.fields.some(field => field.key === 'ownerName')));
    const payload = { contextId, targetId: 'PRJ-A', modification: '以正式交付项目核对该来源编号', reviewToken: review.body.reviewToken };
    assert.equal((await viewer(`${endpoint}/suggest`, 'POST', payload)).status, 403);
    const suggested = await admin(`${endpoint}/suggest`, 'POST', payload);
    assert.equal(suggested.status, 200, JSON.stringify(suggested.body));
    assert.equal(drafted, 1);
    const draft = (await admin(`/api/records/${contextId}`)).body.record;
    assert.equal(draft.data.mapsToEntity, 'PRJ-B');
    assert.equal((await admin(`/api/records/${contextId}`, 'PUT', { version: draft.version,
      data: { ...draft.data, mappingStatus: 'Confirmed' } })).status, 403);
    const confirmation = { ...payload, note: `${suggested.body.note}已核对编号和实际归属。`, requestId: 'governance-review-save' };
    const saved = await admin(`${endpoint}/save`, 'POST', confirmation);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.record.data.mapsToEntity, 'PRJ-A');
    assert.equal(saved.body.record.data.mappingStatus, 'Proposed');
    assert.ok((await admin(`${endpoint}/save`, 'POST', confirmation)).body.replayed);
    const proofId = saved.body.record.data.supportedBy.at(-1);
    const proof = (await admin(`/api/records/${proofId}`)).body.record;
    assert.equal(proof.frozen, true);
    assert.match(proof.data.reportedDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(proof.data.description, /已核对编号和实际归属/);
    assert.ok(['GOV-DRAFT', 'GOV-OLD', 'PRJ-A', 'PRJ-B'].every(id => proof.data.aboutEntity.includes(id)));
    const action = (id, version, mappingDecision, requestId) => admin(`/api/records/${id}/actions/source.verify`, 'POST', {
      version, requestId, input: { mappingDecision, evidence: '按实际台账和治理核对依据办理' },
    });
    const approved = await action(contextId, saved.body.record.version, '确认映射', 'governance-map-verify');
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.record.data.mappingStatus, 'Confirmed');
    assert.equal(approved.body.record.frozen, true);
    assert.ok(approved.body.record.data.supportedBy.includes(proofId));
    const competing = await action('GOV-OLD', 1, '确认映射', 'governance-map-conflict');
    assert.equal(competing.status, 422, JSON.stringify(competing.body));
    assert.match(competing.body.error, /已有相同的正式映射/);
    const rejected = await action('GOV-OLD', 1, '不采用', 'governance-map-reject');
    assert.equal(rejected.body.record.data.mappingStatus, 'Rejected');
    assert.equal((await admin('/api/records', 'POST', { type: 'EntityReference', data: { ...mapping,
      mapsToEntity: 'PRJ-B', mappingStatus: 'Confirmed' } })).status, 422);
    const other = (await admin('/api/records/PRJ-B')).body.record;
    const restricted = await admin('/api/records/PRJ-B', 'PUT', { version: other.version, data: { ...other.data, securityLevel: 'restricted' } });
    assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
    assert.equal((await viewer(`/api/records/${contextId}`)).status, 200);
    assert.equal((await viewer(`/api/records/${proofId}`)).status, 404);
  } finally { await running.app.close(); }
});

test('经营问数沿已发布快照回查原记录，来源撤权后同步收回回答和快照', async () => {
  const endpoint = '/api/indicator-inquiry';
  const metricId = 'INQUIRY-METRIC', scopeId = 'PRJ-A', periodId = 'INQUIRY-PERIOD';
  const seed = () => [
    ...fixture(),
    row('ControlledConcept', 'INQUIRY-DONE', { nameZh: '已完成' }), row('ControlledConcept', 'INQUIRY-ACTIVE', { nameZh: '已生效' }),
    row('MetricDefinition', metricId, { nameZh: '项目任务完成率', versionLabel: '1.0', formulaText: '已验收完成任务数 / 项目任务总数', populationDefinition: '按项目及计划结束日期统计' }),
    row('TimePeriod', periodId, { nameZh: '十一月', periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    row('Objective', 'INQUIRY-GOAL', { aboutEntity: [scopeId], plannedStart: '2026-11-01', plannedEnd: '2026-12-31', currentStatus: 'INQUIRY-ACTIVE' }),
    row('KeyResult', 'INQUIRY-TARGET', { keyResultOf: 'INQUIRY-GOAL', metricDefinition: metricId, targetValue: 0.8, currentStatus: 'INQUIRY-ACTIVE' }),
    row('Task', 'INQUIRY-COMPLETE', { taskInProject: scopeId, actualEnd: '2026-11-15', currentStatus: 'INQUIRY-DONE' }),
    row('Task', 'INQUIRY-OPEN', { taskInProject: scopeId, plannedEnd: '2026-11-22', currentStatus: 'STATUS-PENDING' }),
    row('Task', 'INQUIRY-OTHER', { taskInProject: 'PRJ-B', plannedEnd: '2026-11-22', currentStatus: 'STATUS-PENDING' }),
  ];
  let sent = 0;
  const running = await listen(createApp({ filename: ':memory:', seed, initialPassword: fixturePassword,
    indicatorInquiryRuntimeOptions: { run: async ({ input, tools }) => {
      sent++;
      const facts = input.当前指标;
      assert.deepEqual(facts.sources.map(item => item.id).sort(), ['INQUIRY-COMPLETE', 'INQUIRY-OPEN']);
      if (input.问题 === '异常数值') return { value: { answer: '本期 99%', citations: [] } };
      if (input.问题 === '错误出处') return { value: { answer: '请核对其他工单', citations: ['INQUIRY-OTHER'] } };
      if (input.对话.length) {
        assert.match(input.对话[0].answer, /低于目标/);
        const source = tools.find(tool => tool.name === 'read_indicator_source');
        const detail = await source.execute({ sourceId: 'INQUIRY-OPEN' });
        assert.equal(detail.fields.计划结束, '2026-11-22');
        assert.equal(detail.basis, '统计快照中的原记录');
        assert.ok((await source.execute({ sourceId: 'INQUIRY-OTHER' })).error);
        return { value: { answer: '这条任务计划在 ' + detail.fields.计划结束 + ' 结束。', citations: [detail.source.id] } };
      }
      return { value: { answer: '本期 ' + facts.readings.本期 + '，本期低于目标 30 个百分点；INQUIRY-OPEN 仍待处理。',
        citations: [facts.observation.id, 'INQUIRY-OPEN'] } };
    } },
  }));
  try {
    const admin = running.client(), manager = running.client(), member = running.client(), viewer = running.client();
    await login(admin, 'admin'); await login(manager, 'manager'); await login(member, 'member'); await login(viewer, 'viewer');
    const state = await manager(`/api/records/${metricId}`);
    const calculated = await manager(`/api/records/${metricId}/actions/metric.calculate`, 'POST', { version: state.body.record.version,
      requestId: 'inquiry-calculate', input: { scopeId, periodId, method: '任务完成率', evidence: '统计选定项目本月两项工作' } });
    assert.equal(calculated.status, 200, JSON.stringify(calculated.body));
    const path = `/api/records/${calculated.body.details.observationId}`;
    const draft = (await manager(path)).body.record;
    const selection = `${endpoint}?contextId=INQUIRY-GOAL&metricId=${metricId}&scopeId=${scopeId}&periodId=${periodId}`;
    const pending = await viewer(selection);
    assert.equal(pending.body.facts.value, null);
    assert.equal(pending.body.facts.status, '待发布');
    const published = await manager(`${path}/actions/metric.publish`, 'POST', { version: draft.version, requestId: 'inquiry-publish', input: { reason: '核对统计明细' } });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const approvedEvidence = `/api/records/${published.body.record.data.supportedBy.at(-1)}`;
    const receipt = (await viewer(approvedEvidence)).body.record;
    assert.match(receipt.data.description, /核对统计明细/);
    const receiptDocument = `/api/records/${receipt.data.documentVersionOf}`;
    const recordsBefore = (await admin('/api/state')).body.records.length;
    const reply = await viewer(endpoint, 'POST', { contextId: 'INQUIRY-GOAL', metricId, scopeId, periodId, question: '本期比目标差多少？' });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(sent, 1);
    assert.match(reply.body.answer, /50%.*本期低于目标 30 个百分点/s);
    assert.match(reply.body.answer, /INQUIRY-OPEN.*待处理/);
    assert.doesNotMatch(reply.body.answer, /99%|INQUIRY-OTHER/);
    assert.equal(reply.body.facts.period.end, '2026-11-30');
    assert.equal(reply.body.facts.metric.population, '按项目及计划结束日期统计');
    assert.equal((await admin('/api/state')).body.records.length, recordsBefore);
    const history = `${endpoint}/${reply.body.id}`;
    assert.deepEqual((await viewer(history)).body, reply.body);
    const follow = await viewer(endpoint, 'POST', { threadId: reply.body.id, turnCount: 1, question: '那条没完成的任务具体哪天到期？' });
    assert.equal(follow.status, 200, JSON.stringify(follow.body));
    assert.equal(follow.body.id, reply.body.id);
    assert.deepEqual(follow.body.turns.map(turn => turn.question), ['本期比目标差多少？', '那条没完成的任务具体哪天到期？']);
    assert.deepEqual(follow.body.citations.map(item => item.id), ['INQUIRY-OPEN']);
    const sampleReads = follow.body.turns.at(-1).replyMeta.trace.filter(step => step.message === '已回查指标样本的原始记录');
    assert.deepEqual(sampleReads.map(step => step.details.result), ['找到对应样本原件。', '本期没有可查看的对应样本原件。']);
    assert.equal(sampleReads[0].details.path, '指标观测 → 计算依据 → 样本原件');
    assert.equal(sampleReads[1].details.path, undefined);
    assert.equal((await viewer(endpoint, 'POST', { threadId: reply.body.id, turnCount: 1, question: '旧标签页追问' })).status, 409);
    for (const question of ['异常数值', '错误出处']) {
      assert.equal((await viewer(endpoint, 'POST', { metricId, scopeId, periodId, question })).status, 502);
    }
    running.app.store.saveThread('viewer', { id: '11111111-1111-1111-1111-111111111111', kind: 'indicator-inquiry',
      updatedAt: reply.body.askedAt, referenceIds: [metricId, scopeId, periodId, 'INQUIRY-OPEN'], response: {
        id: '11111111-1111-1111-1111-111111111111', askedAt: reply.body.askedAt, question: '旧版问数', answer: reply.body.answer, facts: reply.body.facts } });
    const old = await viewer(endpoint, 'POST', { threadId: '11111111-1111-1111-1111-111111111111', turnCount: 1, question: '续问旧记录的待办日期' });
    assert.equal(old.status, 200, JSON.stringify(old.body));
    assert.equal(old.body.turns[0].question, '旧版问数');
    assert.equal((await member(history)).status, 404);
    assert.equal((await member(endpoint, 'POST', { threadId: reply.body.id, turnCount: 2, question: '接着看看' })).status, 404);
    const original = await admin('/api/records/INQUIRY-OPEN');
    const restricted = await admin('/api/records/INQUIRY-OPEN', 'PUT', { version: original.body.record.version,
      data: { ...original.body.record.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } });
    assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
    const snapshotPath = `/api/records/${reply.body.facts.snapshot.id}`;
    for (const lookup of [path, snapshotPath, approvedEvidence, receiptDocument, history]) assert.equal((await viewer(lookup)).status, 404);
    assert.equal((await viewer(endpoint, 'POST', { threadId: reply.body.id, turnCount: 2, question: '再看看' })).status, 404);
    const remaining = await viewer(`${endpoint}?contextId=INQUIRY-GOAL`);
    assert.deepEqual(remaining.body.history, []);
    assert.equal(remaining.body.facts?.value, null);
  } finally { await running.app.close(); }
});

test('报价准备和经营问数在同次读取中只汇总一次需求关联，下一次重新核对权限', async t => {
  const seed = () => [...fixture(), row('Opportunity', 'SCOPE-OP', { ownedBy: 'PERSON-CHEN' }),
    ...Array.from({ length: 12 }, (_, i) => row('Requirement', 'SCOPE-REQ-' + i, { ownedBy: 'PERSON-CHEN' }))];
  const running = await start(':memory:', seed);
  t.after(() => running.app.close());
  const member = running.client();
  await login(member, 'member');
  const store = running.app.store, load = store.records;
  let counts = [];
  t.mock.method(store, 'records', () => {
    const rows = load();
    const count = t.mock.fn(Array.prototype.flatMap);
    Object.defineProperty(rows, 'flatMap', { value: count });
    counts.push(count);
    return rows;
  });
  const quote = '/api/quote-preparation?opportunityId=SCOPE-OP';
  for (const path of [quote, '/api/indicator-inquiry']) {
    counts = [];
    const result = await member(path);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.ok(counts.length);
    for (const fn of counts) assert.ok(fn.mock.callCount() <= 1, path + ' 重复扫描 ' + fn.mock.callCount() + ' 次');
  }
  store.save([row('Opportunity', 'SCOPE-OP', { ownedBy: 'PERSON-ADMIN', securityLevel: 'restricted' })]);
  assert.equal((await member(quote)).status, 403);
});

test('报价经办人保存和调整草稿，主管批准后明细随报价版本保留', async () => {
  const endpoint = '/api/quote-preparation';
  const seed = () => [
    ...fixture(),
    row('Organization', 'QUOTE-CUSTOMER'), row('Product', 'QUOTE-PRODUCT'),
    row('Opportunity', 'QUOTE-OPPORTUNITY', { ownedBy: 'PERSON-CHEN', hasCustomer: ['QUOTE-CUSTOMER'],
      supportedBy: ['QUOTE-PLAN'], description: '报表服务和交付培训' }),
    row('Document', 'QUOTE-PLAN', { description: '按月提供运行报表，交付时开展一次培训。' }),
    row('Document', 'QUOTE-OTHER-PLAN', { description: '另一个项目的工作说明。' }),
  ];
  const running = await listen(createApp({ filename: ':memory:', seed, initialPassword: fixturePassword,
    quotePreparationRuntimeOptions: { run: async args => {
      assert.equal(args.assistantId, 'quote-preparation');
      assert.deepEqual(args.input.技术资料.map(item => item.title), ['QUOTE-PLAN']);
      return { value: { description: '提供月度报表和交付培训。' } };
    } },
  }));
  try {
    const member = running.client(), manager = running.client(), viewer = running.client();
    await login(member, 'member'); await login(manager, 'manager'); await login(viewer, 'viewer');
    const opportunityId = 'QUOTE-OPPORTUNITY';
    const view = await member(`${endpoint}?opportunityId=${opportunityId}`);
    assert.equal(view.status, 200, JSON.stringify(view.body));
    assert.equal((await viewer(`${endpoint}?opportunityId=${opportunityId}`)).status, 403);
    const proposal = await member(`${endpoint}/suggest`, 'POST', { opportunityId, basisToken: view.body.basisToken });
    assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
    const input = { opportunityId, basisToken: view.body.basisToken, requestId: 'quote-prepare-test-save', title: '月度报表报价',
      description: `${proposal.body.description}培训安排在首批报表交付后。`, start: '2026-12-01', end: '2026-12-31',
      lines: [{ itemId: 'QUOTE-PRODUCT', title: '报表服务', quantity: '3.3', unitCode: '人时', currency: 'CNY',
        unitPrice: '120.05', taxBasis: '含税', serviceTerm: 'P1M', note: '按实施工时与报价单价计算', costIds: [] },
      { itemId: 'QUOTE-PRODUCT', title: '交付培训', quantity: 1, unitCode: '次', currency: 'CNY',
        unitPrice: 150, taxBasis: '不含税', serviceTerm: '', note: '按次报价', costIds: [] }] };
    assert.equal((await member(`${endpoint}/save`, 'POST', { ...input, basisToken: '原资料' })).status, 409);
    const saved = await member(`${endpoint}/save`, 'POST', input);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const { id, data } = saved.body.record;
    assert.ok(data.businessCode.length);
    assert.deepEqual(data.forOpportunity, [opportunityId]);
    assert.deepEqual(data.supportedBy, ['QUOTE-PLAN']);
    assert.equal(data.effectiveTo, '2027-01-01');
    assert.ok((await member(`${endpoint}/save`, 'POST', input)).body.replayed);
    const reopen = (await member(`${endpoint}?quoteId=${id}`)).body;
    assert.equal(reopen.draft.end, input.end);
    const draftLine = reopen.draft.lines.find(item => item.title === '报表服务');
    const noTermLine = reopen.draft.lines.find(item => item.title === '交付培训');
    assert.equal(draftLine.serviceTerm, 'P1M');
    const edit = { ...input, quoteId: id, basisToken: reopen.basisToken, requestId: 'quote-prepare-test-edit',
      lines: [{ ...draftLine, quantity: '4', serviceTerm: '' }, noTermLine] };
    const reference = await member('/api/records', 'POST', { type: 'Document', data: { nameZh: '培训范围核对', aboutEntity: [noTermLine.id] } });
    assert.equal(reference.status, 201);
    const removal = await member(`${endpoint}/save`, 'POST', { ...edit, requestId: 'quote-prepare-test-remove', lines: [edit.lines[0]] });
    assert.equal(removal.status, 422);
    assert.match(removal.body.error, /恢复该明细/);
    const amended = await member(`${endpoint}/save`, 'POST', edit);
    assert.equal(amended.status, 200, JSON.stringify(amended.body));
    assert.equal(amended.body.record.id, id);
    assert.deepEqual(amended.body.record.data.businessCode, data.businessCode);
    assert.equal((await member(`${endpoint}/save`, 'POST', { ...edit, requestId: 'quote-prepare-test-old-edit' })).status, 409);
    const approved = await manager(`/api/records/${id}/actions/quote.approve`, 'POST', {
      version: amended.body.record.version, requestId: 'quote-prepare-test-approve', input: { reason: '已核对服务范围和金额' },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const line = (await member(`/api/records/${draftLine.id}`)).body.record;
    assert.equal(line.data.amount, 480.2);
    assert.equal(Object.hasOwn(line.data, 'serviceTerm'), false);
    assert.equal(line.canEdit, false);
    assert.equal((await member(`/api/records/${line.id}`, 'DELETE', { version: line.version })).status, 409);
    assert.equal((await member('/api/records', 'POST', { type: 'QuoteLine', data: { ...line.data, entityId: 'QUOTE-EXTRA-LINE' } })).status, 409);
    assert.equal((await member(`${endpoint}?quoteId=${id}`)).status, 403);
  } finally { await running.app.close(); }
});

test('成果申报在原案核对规则和材料，保存并完成本人的待办', async () => {
  const caseId = 'APP-TEST-CASE', matched = 'APP-TEST-MANUAL-RULE', missing = 'APP-TEST-REPORT-RULE';
  const seed = () => [
    ...fixture(),
    row('SoftwareCopyright', 'APP-TEST-SUBJECT'),
    row('Organization', 'APP-TEST-OFFICE'),
    row('Document', 'APP-TEST-GUIDE'),
    row('Document', 'APP-TEST-MANUAL'),
    row('Document', 'APP-TEST-NOTICE-DOC'),
    row('EvaluationRule', matched, { nameZh: '提交操作手册', versionLabel: '2026.2', supportedBy: ['APP-TEST-GUIDE'] }),
    row('EvaluationRule', missing, { nameZh: '补齐试验材料', versionLabel: '2026.2', supportedBy: ['APP-TEST-GUIDE'] }),
    row('ApplicationCase', caseId, { applicationSubject: 'APP-TEST-SUBJECT', applicationOffice: 'APP-TEST-OFFICE',
      applicationKind: '软件著作权登记', procedureKind: '登记', ownedBy: 'PERSON-CHEN', internalDueOn: '2026-12-07',
      governedBy: [matched, missing] }),
    row('ApplicationCase', 'APP-TEST-OTHER', { applicationSubject: 'APP-TEST-SUBJECT', applicationKind: '软件著作权登记', procedureKind: '登记' }),
    row('DocumentVersion', 'APP-TEST-MANUAL-R2', { documentVersionOf: 'APP-TEST-MANUAL', versionLabel: 'R2',
      aboutEntity: [caseId], governedBy: [matched] }),
    row('DocumentVersion', 'APP-TEST-OTHER-MATERIAL', { documentVersionOf: 'APP-TEST-MANUAL',
      aboutEntity: ['APP-TEST-OTHER'], governedBy: [missing] }),
    row('DocumentVersion', 'APP-TEST-NOTICE', { documentVersionOf: 'APP-TEST-NOTICE-DOC', aboutEntity: [caseId] }),
    row('ExaminationRound', 'APP-TEST-ROUND', { examinationCase: caseId, noticeVersion: 'APP-TEST-NOTICE',
      roundNumber: 1, noticeKind: '补正通知', noticeReceivedOn: '2026-11-20', replyDueOn: '2026-12-10', internalDueOn: '2026-12-05' }),
  ];
  let prompt;
  const running = await listen(createApp({ filename: ':memory:', seed, initialPassword: fixturePassword,
    applicationPreparationRuntimeOptions: { run: async args => {
      prompt = args;
      return { value: { title: '补齐试验记录', description: '按本轮通知核对试验材料后整理。' } };
    } } }));
  try {
    const member = running.client(), viewer = running.client();
    await login(member, 'member'); await login(viewer, 'viewer');
    const endpoint = `/api/records/${caseId}/application-preparation`;
    const inspected = await member(endpoint);
    assert.equal(inspected.status, 200, JSON.stringify(inspected.body));
    const view = inspected.body;
    assert.equal(view.canSave, true);
    assert.equal((await viewer(endpoint)).body.canSave, false);
    assert.deepEqual(view.requirements.map(rule => rule.materialIds), [['APP-TEST-MANUAL-R2'], []]);
    assert.deepEqual(view.rounds.map(round => [round.internalDueOn, round.replyDueOn]), [['2026-12-05', '2026-12-10']]);
    const input = { basisToken: view.basisToken, ruleId: missing, roundId: 'APP-TEST-ROUND',
      selections: [{ ruleId: matched, materialId: 'APP-TEST-MANUAL-R2' }] };
    const suggested = await member(`${endpoint}/suggest`, 'POST', input);
    assert.equal(suggested.status, 200, JSON.stringify(suggested.body));
    assert.equal(prompt.assistantId, 'application-follow-up');
    assert.equal(prompt.input.待办目标, '补齐试验材料');
    assert.deepEqual(prompt.input.requirements.map(requirement => requirement.title), ['补齐试验材料']);
    assert.ok(!JSON.stringify(prompt.input).includes('APP-TEST-MANUAL-R2'));
    assert.ok(!JSON.stringify(prompt.input).includes('2026.2'));
    assert.ok(!JSON.stringify(prompt.input).includes('APP-TEST-OTHER-MATERIAL'));
    assert.ok(!(await member('/api/state')).body.records.some(item => item.type === 'Issue'));
    const followup = { ...input, title: suggested.body.title, description: '复核本轮通知并补齐本次试验记录',
      dueOn: '2026-12-05', requestId: 'application-test-followup' };
    const save = (body, client = member) => client(`${endpoint}/follow-up`, 'POST', body);
    assert.equal((await save(followup, viewer)).status, 403);
    assert.equal((await save({ ...followup, basisToken: '旧核对' })).status, 409);
    assert.equal((await save({ ...followup, dueOn: '2026-12-11' })).status, 422);
    assert.equal((await save({ ...followup, selections: [{ ruleId: matched, materialId: 'APP-TEST-OTHER-MATERIAL' }] })).status, 422);
    const saved = await save(followup);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const issue = saved.body.record;
    assert.equal(issue.data.ownedBy, 'PERSON-CHEN');
    assert.deepEqual(issue.data.affects, [caseId]);
    assert.deepEqual(issue.data.governedBy, [matched, missing]);
    assert.ok(issue.data.supportedBy.includes('APP-TEST-NOTICE'));
    assert.ok(issue.data.supportedBy.includes('APP-TEST-MANUAL-R2'));
    assert.equal(issue.data.plannedEnd, '2026-12-05');
    assert.ok((await save(followup)).body.replayed);
    const inbox = async () => (await member('/api/state')).body.notifications;
    assert.equal((await inbox()).find(item => item.id === issue.id).actionId, 'application.follow-up.complete');
    const done = await member(`/api/records/${issue.id}/actions/application.follow-up.complete`, 'POST', {
      version: issue.version, requestId: 'application-test-finish', input: { evidence: '试验记录整理完毕，待正式材料审核' },
    });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.ok(!(await inbox()).some(item => item.id === issue.id));
    assert.equal((await member(endpoint)).body.application.status, view.application.status);
  } finally { await running.app.close(); }
});

test('资金申报收回执后在负责人待办跟进主办方，补正显示截止日期，核定及到账后退出', async t => {
  const caseId = 'INBOX-APPLICATION', programId = 'INBOX-PROGRAM', materialId = 'INBOX-DOCUMENT-R1';
  const seed = () => [...fixture(),
    row('ControlledConcept', 'INBOX-TO-FILE', { nameZh: '待提交' }),
    row('ControlledConcept', 'INBOX-FILED', { nameZh: '已提交' }),
    row('Organization', 'INBOX-OFFICE'),
    row('FundingProgram', programId, { programIssuer: ['INBOX-OFFICE'], programBatch: '第一批', programDeadline: '2026-10-10' }),
    row('FundingProgram', 'INBOX-PRIVATE-PROGRAM', { programIssuer: ['INBOX-OFFICE'], programBatch: '受限批次',
      securityLevel: 'restricted', ownedBy: 'PERSON-MANAGER' }),
    row('ApplicationCase', 'INBOX-PRIVATE-CASE', { ownedBy: 'PERSON-CHEN', applicationSubject: 'INBOX-PRIVATE-PROGRAM',
      currentStatus: 'INBOX-FILED', applicationKind: '资金荣誉', procedureKind: '申报' }),
    row('ApplicationCase', caseId, { ownedBy: 'PERSON-CHEN', applicationSubject: programId, applicationOffice: 'INBOX-OFFICE',
      currentStatus: 'INBOX-TO-FILE', applicationKind: '资金荣誉', procedureKind: '申报', internalDueOn: '2026-10-09' }),
    row('Document', 'INBOX-DOCUMENT'),
    row('DocumentVersion', materialId, { documentVersionOf: 'INBOX-DOCUMENT', versionLabel: 'R1' }, true),
  ];
  const running = await start(':memory:', seed);
  t.after(() => running.app.close());
  const member = running.client(), manager = running.client();
  await login(member, 'member'); await login(manager, 'manager');
  const next = async client => (await client('/api/state')).body.notifications.filter(item => item.id === caseId);
  const act = async (id, input, requestId = id) => {
    const record = (await manager('/api/records/' + caseId)).body.record;
    const reply = await manager('/api/records/' + caseId + '/actions/' + id, 'POST', { version: record.version, requestId, input });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  };
  const submit = receiptNumber => act('application.submit', { evidence: '已收到受理回执', materialIds: materialId, receiptNumber }, receiptNumber);
  await submit('INBOX-RECEIPT-1');
  const roster = (await member('/api/state')).body;
  assert.ok(!roster.records.some(item => item.id === 'INBOX-PRIVATE-CASE'));
  assert.ok(!roster.notifications.some(item => item.id === 'INBOX-PRIVATE-CASE'));
  const [follow] = await next(member);
  assert.equal(follow.actionLabel, '跟进主办方办理进度');
  assert.equal(follow.actionId, undefined);
  assert.equal(follow.actionReason, '');
  const workbenchFollowup = async () => (await member('/api/workbench')).body.items.find(item => item.id === caseId);
  assert.equal((await workbenchFollowup()).dueAt, undefined);
  const managerTasks = await next(manager);
  assert.ok(managerTasks.some(item => item.actionId && item.actionLabel !== follow.actionLabel));
  assert.ok(managerTasks.every(item => item.actionLabel !== follow.actionLabel));
  await act('application.examine', { noticeId: materialId, noticeKind: '补正通知', receivedOn: '2026-11-22',
    replyDueOn: '2026-12-08', internalDueOn: '2026-12-01' });
  assert.match((await next(member))[0].actionReason, /待答复轮次最近截止日：2026-12-08/u);
  assert.equal((await workbenchFollowup()).dueAt, '2026-12-08');
  await submit('INBOX-RECEIPT-2');
  assert.equal((await next(member)).length, 1);
  await act('funding.approve', { programId, amount: 10000, currency: 'CNY', reason: '主办方已核定金额' });
  assert.deepEqual(await next(member), []);
  await act('funding.receive', { amount: 4000, paymentReference: 'INBOX-BANK-01', paymentOn: '2026-12-11', evidence: '首笔到账' });
  assert.deepEqual(await next(member), []);
});

test('空库生成首次登录密码，重启后仍使用原密码', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rd-platform-initial-'));
  const filename = join(directory, 'workspace.sqlite');
  const passwordFile = `${filename}.initial-password.txt`;
  let running;
  try {
    running = await start(filename, fixture, '');
    const password = (await readFile(passwordFile, 'utf8')).trim();
    assert.ok(password.length >= 16);
    const admin = await login(running.client(), 'admin', password);
    assert.equal(admin.role, 'admin');
    await running.app.close();
    running = undefined;
    running = await start(filename, fixture, randomBytes(18).toString('base64url'));
    assert.equal((await login(running.client(), 'admin', password)).role, 'admin');
    assert.ok((await readFile(passwordFile, 'utf8')).trim() === password);
  } finally {
    if (running) await running.app.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.includes('rd-platform-initial-'));
    await rm(directory, { recursive: true, force: true });
  }
});

test('业务办理日期在上海零点切换，记录时间保留实际时点', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-18T15:59:59.999Z') });
  const running = await start(':memory:');
  try {
    const member = running.client();
    await login(member, 'member');
    const draft = await member('/api/records', 'POST', { type: 'Task', data: { entityId: 'TASK-NIGHT', nameZh: '夜间发布核对', taskInProject: 'PRJ-A' } });
    assert.equal(draft.status, 201);
    assert.equal(running.app.store.records().find(record => record.id === draft.body.executionId).data.actualStart, '2026-11-18');

    t.mock.timers.setTime(Date.parse('2026-11-18T16:00:00.000Z'));
    const started = await member('/api/records/TASK-NIGHT/actions/task.start', 'POST', { version: 1, requestId: 'task-night-start', input: {} });
    assert.equal(started.status, 200);
    assert.equal(started.body.record.data.actualStart, '2026-11-19');
    assert.equal(started.body.record.updatedAt, '2026-11-18T16:00:00.000Z');
    const records = running.app.store.records();
    const state = records.find(record => record.type === 'StateRecord' && record.data.stateOf === 'TASK-NIGHT');
    assert.equal(state.data.effectiveFrom, '2026-11-19');
    assert.equal(state.data.recordedAt, '2026-11-18T16:00:00.000Z');
    assert.equal(records.find(record => record.id === started.body.executionId).data.actualEnd, '2026-11-19');
  } finally {
    await running.app.close();
  }
});

test('任务和日报随实际办理交接到对应岗位待办', async () => {
  const seed = () => [...fixture(),
    row('ControlledConcept', 'STATUS-SUBMITTED', { nameZh: '已提交' }),
    row('Entity', 'NO-INBOX-ACTION', { currentStatus: 'STATUS-PENDING', ownedBy: 'PERSON-CHEN' }),
    row('WorkLog', 'DAILY-OWN', { workFor: 'TASK-A', ownedBy: 'PERSON-CHEN', workAssignee: 'PERSON-CHEN', currentStatus: 'STATUS-DRAFT', reportedDate: '2026-11-18', effortValue: 2.5, effortUnit: 'person-hour' }),
    row('WorkLog', 'DAILY-OTHER', { workFor: 'TASK-A', ownedBy: 'PERSON-ADMIN', workAssignee: 'PERSON-ADMIN', currentStatus: 'STATUS-DRAFT', reportedDate: '2026-11-18', effortValue: 1, effortUnit: 'person-hour' }),
    row('WorkLog', 'DAILY-OTHER-PROJECT', { workFor: 'TASK-B', ownedBy: 'PERSON-ADMIN', workAssignee: 'PERSON-ADMIN', currentStatus: 'STATUS-SUBMITTED', reportedDate: '2026-11-18', effortValue: 2, effortUnit: 'person-hour' }),
  ];
  const running = await start(':memory:', seed);
  try {
    const member = running.client(), manager = running.client(), viewer = running.client();
    await login(member, 'member'); await login(manager, 'manager'); await login(viewer, 'viewer');
    const inbox = async client => new Map((await client('/api/state')).body.notifications.map(item => [item.id, item]));
    const act = async (client, id, actionId, input = {}) => {
      const record = (await client(`/api/records/${id}`)).body.record;
      const result = await client(`/api/records/${id}/actions/${actionId}`, 'POST', { version: record.version, requestId: `inbox-${actionId}`, input });
      assert.equal(result.status, 200, JSON.stringify(result.body));
    };
    const memberBefore = await inbox(member), managerBefore = await inbox(manager);
    assert.equal(memberBefore.get('TASK-A').actionLabel, '开始任务');
    assert.equal(memberBefore.get('DAILY-OWN').actionLabel, '提交日报与工时');
    for (const id of ['TASK-B', 'DAILY-OTHER', 'DAILY-OTHER-PROJECT', 'NO-INBOX-ACTION']) assert.ok(!memberBefore.has(id));
    for (const id of ['TASK-A', 'TASK-B', 'DAILY-OWN', 'DAILY-OTHER', 'DAILY-OTHER-PROJECT']) assert.ok(!managerBefore.has(id));
    assert.equal((await inbox(viewer)).size, 0);

    await act(member, 'TASK-A', 'task.start');
    assert.equal((await inbox(member)).get('TASK-A').actionId, 'task.complete');
    await act(member, 'TASK-A', 'task.complete', { evidence: '已提交联调验收报告。' });
    await act(member, 'DAILY-OWN', 'worklog.submit');
    const memberSubmitted = await inbox(member), managerSubmitted = await inbox(manager);
    assert.ok(!memberSubmitted.has('TASK-A'));
    assert.ok(!memberSubmitted.has('DAILY-OWN'));
    assert.equal(managerSubmitted.get('TASK-A').actionId, 'task.accept');
    assert.deepEqual(managerSubmitted.get('DAILY-OWN'), { id: 'DAILY-OWN', title: 'DAILY-OWN', status: '已提交',
      actionId: 'worklog.confirm', actionLabel: '确认日报', actionEnabled: true, actionReason: '' });

    await act(manager, 'DAILY-OWN', 'worklog.confirm', { reason: '已核对工作内容和实际工时。' });
    await act(manager, 'TASK-A', 'task.accept', { reason: '已核对验收报告。' });
    const managerDone = await inbox(manager);
    assert.ok(!managerDone.has('TASK-A'));
    assert.ok(!managerDone.has('DAILY-OWN'));
  } finally { await running.app.close(); }
});

test('HTTP权限、持久化、版本冲突、幂等、失败回滚及附件同源权限', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rd-platform-'));
  const filename = join(directory, 'workspace.sqlite');
  let running;
  try {
    running = await start(filename);
    const admin = running.client(), manager = running.client(), member = running.client(), viewer = running.client();
    assert.equal((await viewer('/api/state')).status, 401);
    assert.equal((await viewer('/api/session')).body.user, null);
    await login(admin, 'admin'); await login(manager, 'manager'); await login(member, 'member'); await login(viewer, 'viewer');
    assert.equal((await admin('/api/records', 'POST', { type: 'Entity', data: { nameZh: '越站请求' } }, { Origin: 'https://external.example' })).status, 403);
    const vState = (await viewer('/api/state')).body;
    assert.ok(!vState.records.some(r => r.id === 'PRIVATE-001'));
    assert.ok(!(await viewer('/api/export')).body.records.some(r => r.id === 'PRIVATE-001'));
    assert.equal((await viewer('/api/records/PRIVATE-001')).status, 404);
    assert.equal((await viewer('/api/records', 'POST', { type: 'Entity', data: { nameZh: '越权新增' } })).status, 403);
    const foreign = (await manager('/api/records/TASK-B')).body.record;
    assert.equal(foreign.canEdit, false);
    const foreignActions = (await manager('/api/records/TASK-B/actions')).body.actions;
    assert.ok(foreignActions.length && foreignActions.every(action => !action.applicable && !action.enabled));
    assert.equal((await manager('/api/records/TASK-B', 'PUT', { version: 1, data: { ...foreign.data, nameZh: '非法修改' } })).status, 403);
    assert.equal((await member('/api/records/TASK-B/actions/task.start', 'POST', { version: 1, requestId: 'foreign-request-1', input: {} })).status, 403);
    assert.equal((await manager('/api/records', 'POST', { type: 'Project', data: { nameZh: '代建未授权项目', ownedBy: 'PERSON-ADMIN' } })).status, 403);
    assert.equal((await manager('/api/records', 'POST', { type: 'Task', data: { nameZh: '跨项目新建任务', taskInProject: 'PRJ-B', ownedBy: 'PERSON-MANAGER' } })).status, 403);
    const created = await member('/api/records', 'POST', { type: 'Task', data: { entityId: 'TASK-NEW', nameZh: '补齐验收材料', taskInProject: 'PRJ-A' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const initial = created.body.record;
    assert.equal(initial.data.ownedBy, 'PERSON-CHEN');
    const updated = await member('/api/records/TASK-NEW', 'PUT', { version: 1, data: { ...initial.data, description: '关联产品版本' } });
    assert.equal(updated.status, 200); assert.equal(updated.body.record.version, 2);
    assert.equal((await member('/api/records/TASK-NEW', 'PUT', { version: 1, data: initial.data })).status, 409);
    assert.equal((await member('/api/records/TASK-NEW', 'PUT', { version: 2, data: { ...updated.body.record.data, currentStatus: 'STATUS-PENDING' } })).status, 403);
    const concurrent = await member('/api/records', 'POST', { type: 'Entity', data: { entityId: 'CONCURRENT-001', nameZh: '并发校验记录' } });
    const competing = await Promise.all(['第一项', '第二项'].map(description => member('/api/records/CONCURRENT-001', 'PUT', { version: 1, data: { ...concurrent.body.record.data, description } })));
    assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
    const beforeFailure = running.app.store.records().length;
    const invalid = await admin('/api/records', 'POST', { type: 'Task', data: { entityId: 'BAD-TASK', nameZh: '缺少项目' } });
    assert.equal(invalid.status, 422); assert.equal(running.app.store.records().length, beforeFailure);
    assert.ok(!running.app.store.records().some(r => r.id === 'BAD-TASK'));
    const meeting = await manager('/api/records', 'POST', { type: 'Meeting', data: { entityId: 'MEETING-A', nameZh: '项目例会' } });
    assert.equal(meeting.status, 201);
    const countBeforeCrossScope = running.app.store.records().length;
    const crossScope = await manager('/api/records/MEETING-A/actions/meeting.finish', 'POST', { version: 1, requestId: 'meeting-cross-scope-001', input: { projectId: 'PRJ-B', taskName: '不能创建的任务', ownerId: 'PERSON-CHEN', evidence: '会议决定' } });
    assert.equal(crossScope.status, 403, JSON.stringify(crossScope.body));
    assert.equal(running.app.store.records().length, countBeforeCrossScope);
    const startInput = { version: 1, requestId: 'task-start-request-001', input: {} };
    const started = await member('/api/records/TASK-A/actions/task.start', 'POST', startInput);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const firstCount = running.app.store.records().length;
    const replay = await member('/api/records/TASK-A/actions/task.start', 'POST', startInput);
    assert.equal(replay.status, 200); assert.equal(replay.body.replayed, true); assert.equal(replay.body.executionId, started.body.executionId);
    assert.equal(running.app.store.records().length, firstCount);
    assert.equal((await member('/api/records/TASK-A/actions/task.start', 'POST', { ...startInput, input: { reason: '改变请求内容' } })).status, 409);
    assert.equal((await member('/api/records/TASK-A/actions/task.start', 'POST', { ...startInput, requestId: 'task-start-request-002' })).status, 409);
    const upload = await member('/api/files', 'POST', { recordId: 'TASK-A', name: '需求说明.txt', mediaType: 'text/plain', content: Buffer.from('验收记录', 'utf8').toString('base64') });
    assert.equal(upload.status, 201, JSON.stringify(upload.body));
    const download = await viewer(`/api/files/${upload.body.file.id}`);
    assert.equal(download.status, 200); assert.equal(download.body.toString('utf8'), '验收记录');
    const secretUpload = await admin('/api/files', 'POST', { recordId: 'PRIVATE-001', name: '范围.txt', mediaType: 'text/plain', content: Buffer.from('受限内容', 'utf8').toString('base64') });
    assert.equal(secretUpload.status, 201); assert.equal((await viewer(`/api/files/${secretUpload.body.file.id}`)).status, 404);
    assert.equal((await manager('/api/files', 'POST', { recordId: 'FROZEN-001', name: '追加.txt', content: 'YQ==' })).status, 409);
    assert.equal((await manager('/api/files', 'POST', { recordId: 'TASK-A', name: '错误.txt', content: 'invalid!' })).status, 400);
    assert.equal((await manager('/api/records/PRJ-A/archive', 'POST', { version: 1 })).status, 409);
    assert.equal((await admin('/api/records', 'POST', { type: 'Approval', data: { nameZh: '绕过审批' } })).status, 403);
    const scoped = await viewer('/api/export', 'POST', {
      ids: ['PRIVATE-001', 'TASK-A', 'TASK-A'], fields: ['currentStatus', 'taskInProject'], scope: 'current',
    });
    assert.equal(scoped.status, 200);
    assert.deepEqual(scoped.body.records.map(item => item.id), ['TASK-A']);
    assert.deepEqual(new Set(Object.keys(scoped.body.records[0].data)), new Set(['nameZh', 'ownedBy', 'currentStatus', 'taskInProject']));
    const { ownedBy, currentStatus, taskInProject } = scoped.body.records[0].data;
    const references = [ownedBy, currentStatus, taskInProject].flat().filter(Boolean);
    assert.deepEqual(new Set(scoped.body.labels.map(item => item.id)), new Set(references));
    assert.ok(scoped.body.labels.every(item => Object.keys(item.data).join() === 'nameZh'));
    assert.match(running.app.store.auditPage({ user: { id: 'admin', role: 'admin' }, action: 'export', page: 1 })
      .items.find(item => item.actor === 'viewer').detail, /业务列表1条/u);
    const selected = { ids: ['TASK-NEW'], fields: [], scope: 'current' };
    assert.equal((await viewer('/api/export', 'POST', selected)).body.records[0].id, 'TASK-NEW');
    const restricted = await admin('/api/records/TASK-NEW', 'PUT', {
      version: updated.body.record.version, data: { ...updated.body.record.data, securityLevel: 'restricted' },
    });
    assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
    assert.deepEqual((await viewer('/api/export', 'POST', selected)).body.records, []);
    const archived = await admin('/api/records/TASK-NEW/archive', 'POST', { version: restricted.body.record.version });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    assert.deepEqual((await admin('/api/export', 'POST', selected)).body.records, []);
    assert.equal((await admin('/api/export', 'POST', { ...selected, scope: 'includingArchived' })).body.records[0].id, 'TASK-NEW');
    const source = (await admin('/api/export')).body;
    const repeated = await admin('/api/import/preview', 'POST', source);
    assert.equal(repeated.body.valid, true); assert.equal(repeated.body.added, 0); assert.equal(repeated.body.duplicates, source.records.length);
    const conflict = structuredClone(source.records.find(r => r.id === 'TASK-NEW')); conflict.data.nameZh = '冲突内容';
    assert.equal((await admin('/api/import/preview', 'POST', { records: [conflict] })).body.valid, false);
    const countBeforeImport = running.app.store.records().length;
    const rejectedImport = await admin('/api/import', 'POST', { records: [conflict, {}] });
    assert.equal(rejectedImport.status, 422);
    assert.deepEqual(rejectedImport.body.details.map(({ row, id }) => ({ row, id })), [{ row: 1, id: 'TASK-NEW' }, { row: 2, id: undefined }]);
    assert.equal(running.app.store.records().length, countBeforeImport);
    assert.equal((await manager('/api/accounts')).status, 403);
    const account = await admin('/api/accounts', 'POST', { username: 'collaborator', name: '外协观察员', role: 'viewer', personId: 'PERSON-VIEWER', password: fixturePassword, active: true });
    assert.equal(account.status, 201); assert.equal(account.body.account.password, undefined);
    assert.equal(account.body.account.hash, undefined);
    const oldAuditDetail = '调整账号collaborator，角色viewer，启用，授权截止2026-11-18T16:00:00.000Z';
    running.app.store.audit('admin', 'account.update', 'PERSON-VIEWER', '成功', oldAuditDetail);
    running.app.store.audit('admin', 'record.update', 'PERSON-VIEWER', '成功', oldAuditDetail);
    const audit = (await admin('/api/state')).body.audit;
    assert.match(audit.find(item => item.action === 'account.update').detail, /授权截止2026\/11\/19\s+00:00:00$/);
    assert.equal(audit.find(item => item.action === 'record.update').detail, oldAuditDetail);
    const savedAudit = running.app.store.db.prepare("SELECT detail FROM audit WHERE action='account.update' ORDER BY id DESC LIMIT 1").get();
    assert.equal(savedAudit.detail, oldAuditDetail);
    const collaborator = running.client(); await login(collaborator, 'collaborator');
    assert.equal((await collaborator('/api/state')).status, 200);
    const updateAccount = async (username, data) => {
      const { accounts } = (await admin('/api/accounts')).body;
      const { version } = accounts.find(item => item.username === username);
      return admin('/api/accounts', 'POST', { username, version, ...data });
    };
    assert.equal((await updateAccount('collaborator', { active: false })).status, 200);
    assert.equal((await collaborator('/api/state')).status, 401);
    const disableSelf = await updateAccount('admin', { active: false });
    assert.equal(disableSelf.status, 409);
    assert.match(disableSelf.body.error, /不能停用当前管理员/u);
    assert.equal((await updateAccount('collaborator', { active: true, expiresAt: new Date(Date.now() + 1200).toISOString() })).status, 200);
    await login(collaborator, 'collaborator');
    assert.equal((await collaborator('/api/state')).status, 200);
    await new Promise(resolve => setTimeout(resolve, 1300));
    assert.equal((await collaborator('/api/state')).status, 401);
    assert.equal((await updateAccount('collaborator', { active: false })).status, 200);
    await running.app.close(); running = await start(filename);
    const again = running.client(); await login(again, 'member');
    assert.equal((await again('/api/records/TASK-NEW')).body.record.data.description, '关联产品版本');
    assert.equal((await again(`/api/files/${upload.body.file.id}`)).body.toString('utf8'), '验收记录');
    await again('/api/logout', 'POST'); assert.equal((await again('/api/state')).status, 401);
  } finally { if (running) await running.app.close(); assert.equal(dirname(resolve(directory)), resolve(tmpdir())); assert.ok(directory.includes('rd-platform-')); await rm(directory, { recursive: true, force: true }); }
});

test('归档项目及任务不影响共享需求的在用测试用例，其他在用项目仍受权限约束', async t => {
  const manager = { role: 'manager', personId: 'PERSON-MANAGER', managementOrgId: null };
  const requirement = row('Requirement', 'SHARED');
  const testCase = row('TestCase', 'CASE', { tracesRequirement: [requirement.id] });
  const records = [...fixture(), requirement, testCase];
  records.find(item => item.id === 'PRJ-A').data.addressesRequirement = [requirement.id];
  const otherProject = records.find(item => item.id === 'PRJ-B');
  const otherTask = records.find(item => item.id === 'TASK-B');
  const running = await start(':memory:', () => records);
  t.after(() => running.app.close());
  const client = running.client();
  await login(client, 'manager');
  // 同时核对直接办理检查和使用项目索引的详情入口。
  async function checkScope(items, expected) {
    assert.equal(canWrite(manager, testCase, items), expected);
    running.app.store.save(items);
    const detail = await client('/api/records/CASE');
    assert.equal(detail.status, 200);
    assert.equal(detail.body.record.canEdit, expected);
  }
  for (const source of [otherProject, otherTask]) {
    source.data.addressesRequirement = [requirement.id];
    await checkScope(records, false);
    const archived = records.map(item => item === otherProject || item === otherTask ? { ...item, archived: true } : item);
    await checkScope(archived, true);
    delete source.data.addressesRequirement;
  }
});

test('真实账号经理可完成主需求发布链，共用产品的其他项目保持只读', async () => {
  const records = seedRecords();
  const managerIdentity = { role: 'manager', personId: 'PERSON-MANAGER' };
  for (const id of ['REQ-017', 'REV-017-2', 'CASE-017-2', 'DEFECT-017', 'PLAN-017', 'BASELINE-012', 'VER-012', 'PRJ-A']) {
    assert.equal(canWrite(managerIdentity, records.find(record => record.id === id), records), true, `${id}不能被同产品的其他项目牵连`);
  }
  assert.equal(canWrite(managerIdentity, records.find(record => record.id === 'PRJ-C'), records), false);
  const running = await start(':memory:', seedRecords);
  try {
    const client = running.client();
    const user = await login(client, 'manager');
    assert.equal(user.personId, 'PERSON-MANAGER');
    const releaseTodo = (await client('/api/state')).body.notifications.find(item => item.id === 'VER-012');
    assert.equal(releaseTodo.actionId, 'version.review');
    assert.equal(releaseTodo.actionLabel, '补齐发布材料');
    assert.equal(releaseTodo.actionEnabled, false);
    assert.ok(releaseTodo.actionReason);
    let threadId;
    const checkRelease = async () => {
      const response = await client('/api/assistant/chat', 'POST', {
        capabilityId: 'version.check', contextId: 'VER-012', message: '检查发布准备', ...(threadId ? { threadId } : {}),
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      threadId = response.body.thread.id;
      return response.body.thread.messages.at(-1);
    };
    const initial = await checkRelease();
    assert.equal(initial.proposal, undefined);
    assert.equal(initial.versionRelease.ready, false);
    assert.deepEqual(initial.versionRelease.issues.map(({ code, sourceIds }) => [code, sourceIds]), [
      ['baseline', ['BASELINE-012']], ['testResult', ['CASE-017-2', 'PLAN-017']],
      ['defects', ['DEFECT-017']], ['report', ['DOC-012-2', 'PLAN-017']],
    ]);
    assert.equal(initial.versionRelease.actions.find(item => item.id === 'version.review').reason, releaseTodo.actionReason);
    assert.ok(initial.versionRelease.issues.every(issue => issue.sourceIds.every(id => initial.references.some(item => item.id === id))));
    let sequence = 0;
    const action = async (id, actionId, input) => {
      const record = (await client(`/api/records/${id}`)).body.record;
      const actions = (await client(`/api/records/${id}/actions`)).body.actions;
      const available = actions.find(item => item.id === actionId);
      assert.equal(available?.enabled, true, `${actionId}：${available?.reason}`);
      const response = await client(`/api/records/${id}/actions/${actionId}`, 'POST', { version: record.version, requestId: `release-http-${++sequence}`, input });
      assert.equal(response.status, 200, `${actionId}：${JSON.stringify(response.body)}`);
      return response.body;
    };
    await action('BASELINE-012', 'baseline.freeze', { reason: '核对本次主需求与测试范围' });
    await action('CASE-017-1', 'test.execute', { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT', resultCode: 'Pass', evidence: '需求与证据检索验证通过' });
    const regression = await action('CASE-017-2', 'test.execute', { planId: 'PLAN-017', versionId: 'VER-012', environmentId: 'ENV-UAT', resultCode: 'Pass', evidence: '跨版本历史证据筛选回归通过' });
    await action('DEFECT-017', 'defect.close', { resultId: regression.details.resultId, evidence: '复核目标用例回归结果与原缺陷一致' });
    const testReport = await action('PLAN-017', 'test.report', { evidence: '冻结当前计划范围及全部有效测试结果' });
    await action('REQ-017', 'requirement.accept', { versionId: 'VER-012', reason: '需求验收条件逐项满足' });
    const ready = (await checkRelease()).versionRelease;
    assert.equal(ready.ready, true);
    assert.deepEqual(ready.issues, []);
    assert.equal(ready.baseline.id, 'BASELINE-012');
    assert.equal(ready.plan.id, 'PLAN-017');
    assert.ok(ready.revisions.some(item => item.id === 'REV-017-2'));
    assert.equal(ready.report.id, testReport.details.reportId);
    assert.equal(ready.report.status, '已冻结');
    assert.ok(ready.tests.every(item => item.passed && item.result && item.execution));
    assert.ok(ready.tests.every(item => item.result.status !== '草稿' && item.execution.status !== '草稿'));
    assert.equal(ready.tests.find(item => item.case.id === 'CASE-017-2').result.id, regression.details.resultId);
    await action('VER-012', 'version.review', { reason: '发布基线、测试报告与缺陷记录已复核' });
    const reviewed = (await checkRelease()).versionRelease;
    assert.equal(reviewed.review.applicable, true);
    assert.ok(reviewed.review.decision && reviewed.review.activity);
    assert.equal(reviewed.review.decision.status, '已冻结');
    assert.equal(reviewed.review.activity.status, '已冻结');
    assert.equal(reviewed.approval.applicable, false);
    assert.equal(reviewed.actions.find(item => item.id === 'version.approve').enabled, true);
    await action('VER-012', 'version.approve', { reason: '批准当前版本和确定证据范围' });
    const approved = (await checkRelease()).versionRelease;
    assert.equal(approved.approval.applicable, true);
    assert.ok(approved.approval.decision && approved.approval.activity);
    assert.equal(approved.actions.find(item => item.id === 'version.release').enabled, true);
    const pendingRelease = await action('VER-012', 'version.release', { outcome: '待核实', evidence: '发布已执行，等待验证回执' });
    assert.equal((await checkRelease()).versionRelease.actions.find(item => item.id === 'version.release.confirm').enabled, true);
    const finalRelease = await action('VER-012', 'version.release.confirm', { outcome: '成功', evidence: '核对办理回执和发布验证结果' });
    assert.equal(finalRelease.details.releaseId, pendingRelease.details.releaseId);
    const finalState = (await client('/api/state')).body;
    const version = finalState.records.find(record => record.id === 'VER-012');
    assert.equal(finalState.records.find(record => record.id === version.data.currentStatus).data.nameZh, '已发布');
    const release = finalState.records.find(record => record.id === finalRelease.details.releaseId);
    assert.equal(release.data.supportedBy.length, 2);
    assert.deepEqual(release.data.aboutEntity, [approved.approval.decision.id]);
    assert.ok(!finalState.notifications.some(item => item.id === version.id));
    const foreign = finalState.records.find(record => record.id === 'PRJ-C');
    assert.equal(foreign.canEdit, false);
    assert.equal((await client('/api/records/PRJ-C', 'PUT', { version: foreign.version, data: { ...foreign.data, description: '跨范围修改' } })).status, 403);
    const change = await action('REQ-017', 'requirement.change', { acceptanceCriteria: '跨版本检索在一秒内完成，并保留完整证据定位', reason: '增加可量化性能验收要求' });
    assert.ok(change.details.createdId);
    const updated = (await checkRelease()).versionRelease;
    assert.deepEqual(updated.changes.map(item => item.id), [change.details.createdId]);
    assert.ok(updated.issues.find(issue => issue.code === 'changes').sourceIds.includes(change.details.createdId));
  } finally { await running.app.close(); }
});

test('交付核对回查合同条款、选定签收原件和原流程的正式验收数量', async () => {
  const batchId = 'REC-DELIVERY-BATCH-001', deliverableId = 'REC-DELIVERABLE-001';
  const obligationId = 'REC-CONTRACT-OBLIGATION-001', contractId = 'REC-CONTRACT-001';
  const clauseText = '首批交付八项功能，按独立验收范围累计，以客户签收清单核对阶段资料。';
  const seed = () => [...seedRecords(), row('ContractObligation', 'OBLIGATION-OTHER', { obligationOf: contractId, quantity: 8, unitCode: '项' })];
  const running = await start(':memory:', seed);
  try {
    const manager = running.client(), viewer = running.client();
    await login(manager, 'manager'); await login(viewer, 'viewer');
    const candidatesPath = `/api/assistant/delivery-check/${batchId}`;
    const get = async id => (await manager(`/api/records/${id}`)).body.record;
    const act = async (id, action, input) => {
      const record = await get(id);
      const result = await manager(`/api/records/${id}/actions/${action}`, 'POST', { version: record.version, requestId: `delivery-check-${action}`, input });
      assert.equal(result.status, 200, JSON.stringify(result.body));
    };
    const create = async (type, id, data) => {
      const result = await manager('/api/records', 'POST', { type, data: { entityId: id, nameZh: id, ...data } });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      return result.body.record;
    };
    const attach = async (recordId, name, source) => {
      const result = await manager('/api/files', 'POST', { recordId, name, mediaType: 'text/plain', content: Buffer.from(source, 'utf8').toString('base64') });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      return result.body.file;
    };
    const request = { capabilityId: 'delivery.check', contextId: batchId, message: '核对交付验收' };
    const firstResponse = await manager('/api/assistant/chat', 'POST', request);
    assert.equal(firstResponse.status, 200, JSON.stringify(firstResponse.body));
    const threadId = firstResponse.body.thread.id;
    const first = firstResponse.body.thread.messages.at(-1);
    assert.equal(first.proposal, undefined);
    assert.deepEqual(first.deliveryCheck.issues.map(issue => issue.code), ['contractStatus', 'clause', 'receipt']);
    assert.equal(first.deliveryCheck.batch.status, '草稿');
    assert.equal(first.deliveryCheck.acceptedQuantity, 0);
    assert.equal(first.deliveryCheck.remainingQuantity, 8);
    assert.deepEqual(first.deliveryCheck.acceptances, []);
    assert.equal(first.deliveryCheck.actions.find(action => action.id === 'delivery.submit').enabled, true);

    const obligation = await get(obligationId);
    assert.equal((await manager(`/api/records/${obligationId}`, 'PUT', { version: obligation.version, data: { ...obligation.data, clauseText } })).status, 200);
    await act(contractId, 'contract.activate', { evidence: '已经核对合同双方及本批次的合同义务。' });
    const batchFile = await attach(batchId, '首批交付清单.txt', '本批提交的功能范围记录。');
    await act(batchId, 'delivery.submit', { evidence: '提交八项功能及附带验证结果。' });
    const submitted = await get(batchId);
    assert.equal(submitted.frozen, true);
    const inbox = async client => (await client('/api/state')).body.notifications.find(item => item.id === batchId);
    assert.equal((await inbox(manager))?.actionId, 'delivery.accept');
    assert.equal(await inbox(viewer), undefined);
    const locked = await manager('/api/files', 'POST', { recordId: batchId, name: '后补文件.txt', content: 'YWJj' });
    assert.equal(locked.status, 409);

    const document = await create('Document', 'RECEIPT-DOC', { aboutEntity: [batchId] });
    const receiptText = '客户确认已收到第一批交付材料。';
    const receipt = await attach(document.id, '客户签收原件.txt', receiptText);
    const version = await create('DocumentVersion', 'RECEIPT-VERSION', { documentVersionOf: document.id, aboutEntity: [batchId], versionLabel: '1.0' });
    const versionFile = await attach(version.id, '签收原件归档版本.txt', '客户签收归档文本。');
    const other = await create('Document', 'DELIVERY-OTHER', { aboutEntity: [deliverableId] });
    const otherFile = await attach(other.id, '另一个原件.txt', '此资料关联交付成果。');
    const restricted = await create('Document', 'DELIVERY-PRIVATE', { aboutEntity: [batchId], securityLevel: 'restricted' });
    const restrictedFile = await attach(restricted.id, '本人范围原件.txt', '暂未共享的原件。');
    const choices = await manager(candidatesPath);
    assert.equal(choices.status, 200);
    assert.deepEqual(choices.body.obligations.map(item => item.id), [obligationId]);
    assert.equal(choices.body.defaultObligationId, obligationId);
    assert.equal(choices.body.obligations[0].contract.id, contractId);
    assert.equal(choices.body.obligations[0].clauseText, clauseText);
    assert.deepEqual(new Set(choices.body.receiptOptions.map(file => file.id)), new Set([batchFile.id, receipt.id, versionFile.id, restrictedFile.id]));
    const readableChoices = (await viewer(candidatesPath)).body.receiptOptions;
    assert.ok(!readableChoices.some(file => file.id === restrictedFile.id));
    assert.equal((await viewer(`/api/files/${restrictedFile.id}`)).status, 404);
    assert.equal((await manager('/api/assistant/chat', 'POST', { ...request, threadId, fields: { receiptFileId: otherFile.id } })).status, 400);
    assert.equal((await manager('/api/assistant/chat', 'POST', { ...request, threadId, fields: { obligationId: 'OBLIGATION-OTHER' } })).status, 400);

    const receiptTextAfterSubmit = '客户确认收到第一批八项功能并完成签收。';
    const receiptContent = Buffer.from(receiptTextAfterSubmit, 'utf8').toString('base64');
    const uploaded = await manager(`${candidatesPath}/receipt`, 'POST', { name: '本批签收原件.txt', mediaType: 'text/plain', content: receiptContent });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    assert.equal(uploaded.body.candidates.canUploadReceipt, true);
    const uploadedOption = uploaded.body.candidates.receiptOptions.find(item => item.id === uploaded.body.receiptId);
    assert.ok(uploadedOption);
    assert.equal((await manager(uploadedOption.downloadUrl)).body.toString('utf8'), receiptTextAfterSubmit);
    const repeated = await manager(`${candidatesPath}/receipt`, 'POST', { name: '本批签收原件.txt', mediaType: 'text/plain', content: receiptContent });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.receiptId, uploaded.body.receiptId);
    assert.equal((await viewer(`${candidatesPath}/receipt`, 'POST', { name: '越权签收.txt', content: 'YWJj' })).status, 403);

    await act(batchId, 'delivery.accept', { quantity: 3, scopeKey: '首批独立验收-1', reason: '已经复核前三项交付功能。' });
    const partial = await get(batchId);
    assert.equal((await inbox(manager))?.actionId, 'delivery.accept');
    const result = await manager('/api/assistant/chat', 'POST', { ...request, threadId, fields: { receiptFileId: receipt.id } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { deliveryCheck: final, references } = result.body.thread.messages.at(-1);
    assert.equal(final.batch.status, '部分通过');
    assert.equal(final.obligation.clauseText, clauseText);
    assert.equal(final.acceptedQuantity, 3);
    assert.equal(final.remainingQuantity, 5);
    assert.deepEqual(final.acceptances.map(item => item.quantity), [3]);
    assert.deepEqual(final.issues, []);
    assert.equal(final.actions.find(action => action.id === 'delivery.accept').enabled, true);
    assert.ok(final.artifacts.some(item => item.id === 'DOC-012-2'));
    assert.ok(references.some(item => item.id === final.acceptances[0].decisionId));
    assert.deepEqual(final.receipt, choices.body.receiptOptions.find(item => item.id === receipt.id));
    assert.equal((await manager(final.receipt.downloadUrl)).body.toString('utf8'), receiptText);
    assert.deepEqual(await get(batchId), partial);
    const history = (await manager('/api/assistant')).body.threads.find(thread => thread.id === threadId);
    const checks = history.messages.filter(message => message.deliveryCheck).map(message => message.deliveryCheck);
    assert.equal(checks[0].receipt, null);
    assert.equal(checks[1].receipt.id, receipt.id);
    const complete = await manager(`/api/records/${batchId}/actions/delivery.accept`, 'POST', {
      version: partial.version, requestId: 'delivery-check-accept-remaining',
      input: { quantity: 5, scopeKey: '首批独立验收-2', reason: '核对剩余五项及补交资料。' },
    });
    assert.equal(complete.status, 200, JSON.stringify(complete.body));
    assert.equal(await inbox(manager), undefined);
  } finally { await running.app.close(); }
});

test('软删除和回收站恢复保留附件审计，拒绝冻结、引用、越权、过期版本及导入绕过', async () => {
  const running = await start(':memory:');
  try {
    const manager = running.client(), admin = running.client(), member = running.client(), viewer = running.client();
    await login(manager, 'manager'); await login(admin, 'admin'); await login(member, 'member'); await login(viewer, 'viewer');
    const managerState = (await manager('/api/state')).body;
    assert.ok(managerState.createTypes.includes('Task'));
    assert.ok(!managerState.createTypes.includes('Approval'));
    assert.ok(!managerState.createTypes.includes('PermissionPolicy'));
    assert.deepEqual((await viewer('/api/state')).body.createTypes, []);
    const make = async (type, id, data = {}) => {
      const response = await manager('/api/records', 'POST', { type, data: { entityId: id, nameZh: '可恢复的业务档案', ...data } });
      assert.equal(response.status, 201, JSON.stringify(response.body)); return response.body.record;
    };
    const item = await make('Task', 'TRASH-TASK', { taskInProject: 'PRJ-A', ownedBy: 'PERSON-MANAGER' });
    const attachment = await manager('/api/files', 'POST', { recordId: item.id, name: '原始凭据.txt', content: Buffer.from('保留原始内容', 'utf8').toString('base64') });
    assert.equal(attachment.status, 201);
    assert.equal((await viewer(`/api/records/${item.id}`, 'DELETE', { version: 1 })).status, 403);
    assert.equal((await manager('/api/records/FROZEN-001', 'DELETE', { version: 1 })).status, 403);
    const audit = running.app.store.records().find(r => r.type === 'AuditRecord');
    assert.equal((await admin(`/api/records/${audit.id}`, 'DELETE', { version: audit.version })).status, 403);
    const referenced = await manager('/api/records/PRJ-A', 'DELETE', { version: 1 });
    assert.equal(referenced.status, 409); assert.match(referenced.body.error, /编写验收报告/);
    const removed = await manager(`/api/records/${item.id}`, 'DELETE', { version: 1 });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.record.version, 2); assert.equal(removed.body.record.deleted, true);
    assert.equal(removed.body.record.deletedBy, 'manager'); assert.ok(Date.parse(removed.body.record.deletedAt));
    const tombstone = (await manager('/api/state')).body.records.find(r => r.id === item.id);
    assert.equal(tombstone.canEdit, false); assert.equal(tombstone.canDelete, false); assert.equal(tombstone.canRestore, true);
    assert.equal((await member(`/api/records/${item.id}/restore`, 'POST', { version: 2 })).status, 403);
    assert.equal((await manager(`/api/records/${item.id}`, 'PUT', { version: 2, data: item.data })).status, 409);
    assert.equal((await manager('/api/files', 'POST', { recordId: item.id, name: '追加.txt', content: 'YQ==' })).status, 409);
    assert.deepEqual((await manager(`/api/records/${item.id}/actions`)).body.actions, []);
    assert.equal((await manager(`/api/records/${item.id}/actions/task.start`, 'POST', { version: 2, requestId: 'deleted-task-action', input: {} })).status, 409);
    assert.equal((await viewer(`/api/files/${attachment.body.file.id}`)).body.toString('utf8'), '保留原始内容');
    assert.equal((await manager('/api/records', 'POST', { type: 'Entity', data: { entityId: 'REF-DELETED', nameZh: '非法引用', aboutEntity: [item.id] } })).status, 409);
    const imported = row('Entity', 'IMPORTED-REF', { aboutEntity: [item.id] });
    assert.equal((await admin('/api/import/preview', 'POST', { records: [imported] })).body.valid, false);
    assert.equal((await admin('/api/import', 'POST', { records: [imported] })).status, 422);
    assert.equal((await admin('/api/import/preview', 'POST', { records: [{ ...item, deleted: false }] })).body.valid, false);
    assert.equal((await manager(`/api/records/${item.id}/restore`, 'POST', { version: 1 })).status, 409);
    const restored = await manager(`/api/records/${item.id}/restore`, 'POST', { version: 2 });
    assert.equal(restored.status, 200); assert.equal(restored.body.record.version, 3); assert.equal(restored.body.record.deleted, false);
    const restoredState = (await manager('/api/state')).body;
    assert.equal(restoredState.records.find(r => r.id === item.id).canEdit, true);
    assert.ok(restoredState.audit.some(a => a.action === 'record.delete' && a.subject === item.id));
    assert.ok(restoredState.audit.some(a => a.action === 'record.restore' && a.subject === item.id));
    assert.equal((await manager(`/api/records/${item.id}/actions/task.start`, 'POST', { version: 3, requestId: 'restored-task-start', input: {} })).status, 200);
    const parent = await make('Entity', 'TRASH-PARENT');
    const child = await make('Entity', 'TRASH-CHILD', { aboutEntity: [parent.id] });
    assert.equal((await manager(`/api/records/${parent.id}`, 'DELETE', { version: 1 })).status, 409);
    assert.equal((await manager(`/api/records/${child.id}`, 'DELETE', { version: 1 })).status, 200);
    assert.equal((await manager(`/api/records/${parent.id}`, 'DELETE', { version: 1 })).status, 200);
    assert.equal((await manager(`/api/records/${child.id}/restore`, 'POST', { version: 2 })).status, 409);
    assert.equal((await manager(`/api/records/${parent.id}/restore`, 'POST', { version: 2 })).status, 200);
    assert.equal((await manager(`/api/records/${child.id}/restore`, 'POST', { version: 2 })).status, 200);
    const self = await make('Entity', 'TRASH-SELF', { aboutEntity: ['TRASH-SELF'] });
    assert.equal((await manager(`/api/records/${self.id}`, 'DELETE', { version: 1 })).status, 200);
    assert.equal((await manager(`/api/records/${self.id}/restore`, 'POST', { version: 2 })).status, 200);
    const archived = await make('Entity', 'TRASH-ARCHIVED');
    assert.equal((await manager(`/api/records/${archived.id}/archive`, 'POST', { version: 1 })).status, 200);
    assert.equal((await manager(`/api/records/${archived.id}`, 'DELETE', { version: 2 })).status, 200);
    const restoredArchive = await manager(`/api/records/${archived.id}/restore`, 'POST', { version: 3 });
    assert.equal(restoredArchive.status, 200); assert.equal(restoredArchive.body.record.archived, true);
    assert.ok(running.app.store.records().some(r => r.id === item.id));
  } finally { await running.app.close(); }
});

test('导入预检一次列出所有错行，并保留可导入记录', async () => {
  const running = await start(':memory:');
  try {
    const admin = running.client(); await login(admin, 'admin');
    const records = [
      { id: 'BAD-TASK-1', type: 'Task', data: { entityId: 'BAD-TASK-1', nameZh: '缺少项目一' } },
      { id: 'BAD-TASK-2', type: 'Task', data: { entityId: 'BAD-TASK-2', nameZh: '缺少项目二' } },
      { id: 'GOOD-ENTITY-1', type: 'Entity', data: { entityId: 'GOOD-ENTITY-1', nameZh: '可用记录' } },
    ];
    const preview = await admin('/api/import/preview', 'POST', { records, sourceName: '预检用例' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.valid, false);
    assert.deepEqual(new Set(preview.body.errors.map(item => item.id)), new Set(['BAD-TASK-1', 'BAD-TASK-2']));
    assert.deepEqual(preview.body.records.map(item => item.id), ['GOOD-ENTITY-1']);
  } finally { await running.app.close(); }
});


test('经办人更新档案关系仅修改当前可见成员，并保持原版本核对', async t => {
  const running = await start(':memory:', () => [
    ...fixture(),
    row('Document', 'EVIDENCE-RESTRICTED', { securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' }),
    row('Document', 'EVIDENCE-VISIBLE-A'),
    row('Document', 'EVIDENCE-VISIBLE-B'),
    row('Organization', 'CONTRACT-EDIT-PARTY'),
    row('Organization', 'CONTRACT-EDIT-COUNTERPART'),
    row('Contract', 'CONTRACT-EDIT', { hasParty: ['CONTRACT-EDIT-PARTY', 'CONTRACT-EDIT-COUNTERPART'], ownedBy: 'PERSON-CHEN', supportedBy: ['EVIDENCE-RESTRICTED', 'EVIDENCE-VISIBLE-A'] }),
  ]);
  t.after(() => running.app.close());
  const member = running.client(), admin = running.client();
  await Promise.all([login(member, 'member'), login(admin, 'admin')]);
  const path = '/api/records/CONTRACT-EDIT';
  const before = (await member(path)).body.record;
  assert.deepEqual(before.data.supportedBy, ['EVIDENCE-VISIBLE-A']);
  const edit = await member(path, 'PUT', { version: before.version, changes: { nameZh: '更新后的合同名称' } });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.deepEqual(edit.body.record.data.supportedBy, ['EVIDENCE-VISIBLE-A']);
  assert.equal(edit.body.record.data.nameZh, '更新后的合同名称');
  const adminRead = (await admin(path)).body.record;
  assert.deepEqual(adminRead.data.supportedBy, ['EVIDENCE-RESTRICTED', 'EVIDENCE-VISIBLE-A']);
  assert.equal((await member(path, 'PUT', { version: before.version, changes: { nameZh: '并发修改' } })).status, 409);
  const replace = await member(path, 'PUT', { version: adminRead.version, data: { ...edit.body.record.data, supportedBy: ['EVIDENCE-VISIBLE-B'] } });
  assert.equal(replace.status, 200, JSON.stringify(replace.body));
  assert.deepEqual(replace.body.record.data.supportedBy, ['EVIDENCE-VISIBLE-B']);
  assert.deepEqual((await admin(path)).body.record.data.supportedBy.sort(), ['EVIDENCE-RESTRICTED', 'EVIDENCE-VISIBLE-B']);
});

test('采购通用表单和采购助手使用父单的经办权限', async t => {
  const running = await start(':memory:', () => [
    ...fixture(),
    row('Product', 'PURCHASE-ITEM'),
    row('ProcurementOrder', 'ORDER-MEMBER', { ownedBy: 'PERSON-CHEN' }),
    row('ProcurementOrder', 'ORDER-ADMIN', { ownedBy: 'PERSON-ADMIN' }),
  ]);
  t.after(() => running.app.close());
  const member = running.client(), admin = running.client();
  await Promise.all([login(member, 'member'), login(admin, 'admin')]);
  const line = { type: 'ProcurementLine', data: { nameZh: '研发工装', purchasesItem: 'PURCHASE-ITEM', procurementLineOf: 'ORDER-MEMBER',
    amountFor: 'ORDER-MEMBER', quantity: 1, unitPrice: 10, amount: 10, unitCode: '套', currency: 'CNY', amountKind: '采购预算' } };
  assert.equal((await member('/api/procurement-preparation?orderId=ORDER-MEMBER')).status, 200);
  const created = await member('/api/records', 'POST', line);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const record = created.body.record;
  const detail = '/api/records/' + record.id;
  const edit = await member(detail, 'PUT', { version: record.version, changes: { nameZh: '已补充采购说明' } });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  const otherOrder = 'ORDER-ADMIN';
  assert.equal((await member('/api/procurement-preparation?orderId=' + otherOrder)).status, 404);
  const oldLine = await admin('/api/records', 'POST', { ...line, data: { ...line.data, ownedBy: 'PERSON-CHEN', procurementLineOf: otherOrder, amountFor: otherOrder } });
  assert.equal(oldLine.status, 201, JSON.stringify(oldLine.body));
  const readOnly = (await member('/api/records/' + oldLine.body.record.id)).body.record;
  assert.equal(readOnly.canEdit, false);
  const amend = await member(detail, 'PUT', { version: edit.body.record.version, changes: { procurementLineOf: otherOrder, amountFor: otherOrder } });
  assert.equal(amend.status, 403);
});

test('采购和报价的明细权限同时约束待办、办理入口和最终提交', async t => {
  const { app, client } = await listen(createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword }));
  t.after(() => app.close());
  const manager = client(), admin = client();
  await login(manager, 'manager');
  await login(admin, 'admin');
  const rows = app.store.records();
  for (const id of ['REC-PROCUREMENT-LINE-001', 'REC-QUOTE-LINE-001']) {
    const line = rows.find(item => item.id === id);
    const parent = line.data.procurementLineOf || line.data.quoteLineOf;
    const path = '/api/records/' + parent + '/actions';
    const action = async name => (await manager(path)).body.actions.find(item => item.id === name);
    const submit = (actor, name) => actor(path + '/' + name, 'POST', {
      version: app.store.records().find(item => item.id === parent).version,
      input: { evidence: '已核对明细', reason: '核对通过' }, requestId: randomUUID(),
    });
    const name = line.data.procurementLineOf ? 'procurement.submit' : 'quote.approve';
    assert.equal((await action(name)).enabled, true);
    app.store.save([{ ...line, data: { ...line.data, securityLevel: 'restricted', ownedBy: 'PERSON-CHEN' } }]);
    const blocked = async name => {
      const step = await action(name);
      assert.equal(step.enabled, false);
      const result = await submit(manager, name);
      assert.equal(result.status, 403);
      assert.equal(step.reason, result.body.error);
    };
    await blocked(name);
    if (name === 'procurement.submit') {
      assert.equal((await submit(admin, name)).status, 200);
      const pending = async () => (await manager('/api/state')).body.notifications.some(notice => notice.id === parent);
      assert.equal(await pending(), false);
      await blocked('procurement.approve');
      app.store.save([line]);
      assert.equal(await pending(), true);
      assert.equal((await submit(manager, 'procurement.approve')).status, 200);
    }
  }
});
