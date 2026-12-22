import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { catalog as ontology } from '../../server/ontology/catalog.mjs';
import { projectModule, prepareModuleResponse } from '../../server/workspace/module-records.mjs';
import { readWorkspace } from '../../src/workspace/workspace-refresh.js';
import { pageTourContext } from '../../src/onboarding/page-context.js';
import { createApp, digest } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

test('治理只读日志保留列表与搜索字段，待办和可维护记录保留详情，退回摘要不重复传输', async t => {
  const data = { nameZh: '来源', sourceNamespace: '订单', description: '关键词', sourceKey: '来源标识', ownedBy: 'person' };
  const source = { id: 's', type: 'SourceRecord', data, updatedAt: '2026-01-01', archived: true };
  const records = [source, { ...source, id: 'edit', canEdit: true }, { ...source, id: 'pending' },
    { id: 'act', type: 'ActionExecution', data: { ...data, executionResult: '成功' } },
    { id: 'log', type: 'AuditRecord', data: { ...data, auditFor: 's' } },
    { id: 'flag', type: 'StateRecord', data: { ...data, stateOf: 's' } },
    { id: 'task', type: 'Task', data, canEdit: true }];
  const state = { user: { id: 'admin', role: 'admin' }, records, notifications: [{ id: 'pending' }] };
  const render = (module, params = new URLSearchParams(), input = state) => {
    const response = { ...input };
    prepareModuleResponse(response, module, params, digest, 'immutable');
    return JSON.parse(JSON.stringify(response));
  };
  const governance = render('D11');
  const [row, editable, pending, action, log, flag] = governance.records;
  assert.deepEqual(row, { ...source, data: { nameZh: '来源', sourceNamespace: '订单', description: '关键词', ownedBy: 'person' } });
  assert.deepEqual(editable, records[1]);
  assert.deepEqual(pending, records[2]);
  assert.equal(action.data.executionResult, '成功');
  assert.equal(log.data.auditFor, 's');
  assert.equal(flag.data.stateOf, 's');
  const known = new URLSearchParams({ from: 'D11', known: governance.recordVersion, referenceRows: '1' });
  const changes = render('work', known);
  assert.deepEqual(changes.referenceRows, [0, 1, 3, 4, 5]);
  assert.deepEqual(changes.recordChanges, [records[6]]);
  t.mock.method(globalThis, 'fetch', async path => {
    const params = new URL(path, 'http://localhost').searchParams;
    assert.equal(params.get('referenceRows'), '1');
    return Response.json(render(params.get('module'), params));
  });
  const work = (await readWorkspace({}, 'work', governance)).state;
  assert.deepEqual(work, render('work'));
  assert.deepEqual((await readWorkspace({}, 'D11', work)).state, governance);
  for (const newer of [{ notifications: [] }, { records: records.slice().reverse() },
    { records: records.map(r => ({ ...r, canEdit: false })) }, { user: { ...state.user, role: 'viewer' } }]) {
    const current = { ...state, ...newer };
    assert.deepEqual(render('work', known, current), render('work', undefined, current));
  }
});

test('跨模块只发送详情和摘要的变化，合并结果与独立读取一致，旧数据不再适用时返回完整投影', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialAdmin: { username: 'admin' } });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => app.close());
  const root = 'http://127.0.0.1:' + app.server.address().port + '/api/state?compactKnowledge=1&includeAudit=0&module=';
  const headers = { cookie: 'rd_session=' + app.store.createSession({ id: 'admin' }) };
  const read = async path => {
    const response = await fetch(root + path, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  let previous = await read('D02');
  for (const module of ['D04', 'work', 'navigation', 'D11', 'D02']) {
    const target = await read(module);
    const { recordChanges, ...state } = await read(module + '&from=' + previous.workspaceModule + '&known=' + previous.recordVersion);
    assert.equal(state.records, undefined, module);
    assert.ok(recordChanges.length < target.records.length);
    const changes = new Map(recordChanges.map(item => [item.id, item]));
    assert.deepEqual({ ...state, records: previous.records.map(item => changes.get(item.id) ?? item) }, target);
    previous = target;
  }
  const record = app.store.records().find(item => item.id === 'REQ-017');
  app.store.save([{ ...record, data: { ...record.data, nameZh: '重新核对需求' } }]);
  const refreshed = await read('D04&from=D02&known=' + previous.recordVersion);
  assert.deepEqual(refreshed, await read('D04'));
  assert.equal(refreshed.records.find(item => item.id === record.id).data.nameZh, '重新核对需求');
});

test('登录后一次读取压缩的工作区，个人数据不缓存，业务字典可单独校验版本', async t => {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', seed: () => [], initialPassword: password });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => { app.server.closeAllConnections(); return app.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const login = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'member', password }) });
  assert.equal(login.status, 200);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const read = (path, headers) => fetch(base + path, { headers: { Cookie, ...headers } });
  const boot = await read('/state?includeCatalog=1', { 'Accept-Encoding': 'gzip' });
  assert.equal(boot.status, 200);
  assert.equal(boot.headers.get('content-encoding'), 'gzip');
  assert.equal(boot.headers.get('cache-control'), 'no-store');
  const { catalog, ...state } = await boot.json();
  assert.equal(state.user.id, 'member');
  assert.equal(catalog.version, state.catalogVersion);
  assert.deepEqual(state, await (await read('/state', { 'Accept-Encoding': 'identity' })).json());
  const { audit, ...withoutAudit } = state;
  assert.ok(Array.isArray(audit));
  assert.deepEqual(withoutAudit, await (await read('/state?includeAudit=0')).json());
  const dictionary = await read('/catalog', { 'Accept-Encoding': 'identity' });
  assert.deepEqual(catalog, await dictionary.json());
  assert.equal(dictionary.headers.get('vary'), 'Accept-Encoding');
  assert.equal(dictionary.headers.get('cache-control'), 'private, no-cache');
  const condition = { 'If-None-Match': dictionary.headers.get('etag') };
  assert.equal((await read('/catalog', condition)).status, 304);
  assert.equal((await fetch(base + '/catalog', { headers: condition })).status, 401);
  assert.equal((await fetch(base + '/state?includeCatalog=1')).status, 401);
});

test('精简工作区快照不会随知识正文增长，详情仍按授权返回原文', async t => {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', initialPassword: password,
    initialAdmin: { username: 'compact.admin', name: '管理员' } });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => { app.server.closeAllConnections(); return app.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function login(username) {
    const response = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }) });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const cookie = await login('compact.admin');
  const read = (path, session = cookie) => fetch(base + path, { headers: { Cookie: session, 'Accept-Encoding': 'identity' } });
  async function post(path, data, status = 200) {
    const response = await fetch(base + path, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(data) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  const { record: center } = await post('/records', { type: 'OrganizationalUnit', data: { nameZh: '研发中心' } }, 201);
  const { record: person } = await post('/records', { type: 'Person', data: { nameZh: '知识阅读人', belongsToOrg: [center.id] } }, 201);
  await post('/accounts', { username: 'compact.member', name: '知识阅读人', role: 'member', personId: person.id, password }, 201);
  const drafts = [];
  for (let index = 0; index < 15; index++) {
    const { item } = await post('/knowledge-library', { action: 'save', scope: 'center', title: '知识草稿 ' + index, body: '测试' });
    drafts.push(item);
  }
  const compact = '/state?includeAudit=0&compactKnowledge=1';
  const moduleUrl = compact + '&module=D02';
  const pool = await (await read(moduleUrl)).json();
  const original = await (await read(compact)).json();
  assert.equal(pool.workspaceModule, 'D02');
  assert.deepEqual(pool.records.map(r => r.id), original.records.map(r => r.id));
  assert.deepEqual(pool.records.filter(r => r.type === 'Requirement'), original.records.filter(r => r.type === 'Requirement'));
  const reference = pool.records.find(r => r.id === drafts[0].id);
  assert.ok(reference.knowledgeBodyOmitted);
  assert.equal(reference.data.nameZh, original.records.find(r => r.id === reference.id).data.nameZh);
  assert.equal(reference.canEdit, undefined);
  const same = await (await read(moduleUrl + '&known=' + pool.recordVersion)).json();
  assert.equal(same.records, undefined);
  assert.equal(same.recordVersion, pool.recordVersion);
  assert.deepEqual(same.notifications, pool.notifications);
  assert.ok((await (await read(compact + '&module=D11&known=' + pool.recordVersion)).json()).records);
  const baseline = Buffer.byteLength(await (await read(compact)).text());
  const body = '知识'.repeat(2000);
  for (const draft of drafts) {
    await post('/knowledge-library', { action: 'save', id: draft.id, version: draft.version, title: draft.title, body });
  }
  const text = await (await read(compact)).text();
  const full = await (await read('/state?includeAudit=0')).text();
  t.diagnostic('工作区未压缩字节数，短正文 ' + baseline + '，长正文精简 ' + Buffer.byteLength(text) + '，长正文完整 ' + Buffer.byteLength(full));
  assert.equal(Buffer.byteLength(text), baseline);
  assert.ok(Buffer.byteLength(full) - Buffer.byteLength(text) > 170000);
  const item = JSON.parse(text).records.find(record => record.id === drafts[0].id);
  assert.equal(item.data.answerText, undefined);
  assert.equal(item.knowledgeBodyOmitted, true);
  const id = encodeURIComponent(item.id);
  assert.equal((await (await read('/records/' + id)).json()).record.data.answerText, body);
  assert.equal((await (await read('/knowledge-library?entry=' + id)).json()).item.body, body);
  const member = await login('compact.member');
  const differentUser = await (await read(moduleUrl + '&known=' + pool.recordVersion, member)).json();
  assert.notEqual(differentUser.recordVersion, pool.recordVersion);
  assert.ok(!differentUser.records.some(record => record.id === item.id));
  const switched = await (await read(compact + '&module=D07&from=D02&known=' + pool.recordVersion, member)).json();
  assert.deepEqual(switched, await (await read(compact + '&module=D07', member)).json());
  assert.ok(!switched.records.some(record => record.id === item.id));
  assert.equal((await read('/records/' + id, member)).status, 404);
  assert.ok(!(await (await read(compact, member)).json()).records.some(record => record.id === item.id));
});

test('项目计划的摘要保留教程需要的编辑与冻结状态，权限与完整记录一致', () => {
  for (const [role, canEdit, frozen, enabled] of [
    ['manager', true, false, true], ['manager', false, false, false],
    ['manager', true, true, false], ['viewer', false, false, false],
  ]) {
    const record = { id: 'p', type: 'Project', canEdit, frozen, data: { nameZh: '试点项目', description: '项目范围' } };
    const state = { user: { role }, records: [record], notifications: [] };
    const tour = project => pageTourContext({ route: 'project-planning/p', state, byId: { p: project }, catalog: ontology });
    assert.equal(Boolean(tour(record)), enabled);
    projectModule(state, 'D02');
    assert.deepEqual(tour(state.records[0]), tour(record));
    assert.deepEqual(state.records[0].data, { nameZh: '试点项目' });
  }
});
