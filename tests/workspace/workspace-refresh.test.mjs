import assert from 'node:assert/strict';
import test from 'node:test';
import { readWorkspace, workspaceModule } from '../../src/workspace/workspace-refresh.js';

test('模块刷新只复用服务器确认未变的记录，切页、岗位变化与待办各自更新', async t => {
  const previous = { workspaceModule: 'D02', recordVersion: 'v1', records: [{ id: 'REQ-1' }] };
  const catalog = { version: '1' };
  assert.equal(workspaceModule('analysis', 'D03'), 'D03');
  assert.equal(workspaceModule('wence'), 'navigation');
  assert.equal(workspaceModule('record', 'D02'), '');
  const answers = [
    { workspaceModule: 'D02', recordVersion: 'v1', notifications: [{ id: 'TASK-1' }] },
    { workspaceModule: 'D02', recordVersion: 'v2', records: [], user: { id: 'viewer' } },
    { workspaceModule: 'D04', recordVersion: 'v3', records: [{ id: 'PROJECT-1' }] },
  ];
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json(answers.shift()));
  const { state } = await readWorkspace(catalog, 'D02', previous);
  assert.equal(state.records, previous.records);
  assert.deepEqual(state.notifications, [{ id: 'TASK-1' }]);
  assert.deepEqual((await readWorkspace(catalog, 'D02', previous)).state.records, []);
  assert.deepEqual((await readWorkspace(catalog, 'D04', previous)).state.records, [{ id: 'PROJECT-1' }]);
  assert.match(mock.mock.calls[0].arguments[0], /module=D02&known=v1$/);
  assert.match(mock.mock.calls[2].arguments[0], /module=D04&known=v1&from=D02$/);
});

test('切换模块只替换服务器确认的记录，退出的详情恢复为摘要，原快照不被改写', async t => {
  const previous = { workspaceModule: 'D02', recordVersion: 'a', records: [
    { id: 'req', data: { nameZh: '需求', detail: '原始说明' } }, { id: 'org' }, { id: 'prj' },
  ] };
  const recordChanges = [{ id: 'req', data: { nameZh: '需求' } }, { id: 'prj', canEdit: true }];
  const next = { workspaceModule: 'D04', recordVersion: 'b', notifications: [{ id: 'prj' }] };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...next, recordChanges }));
  const { state } = await readWorkspace({}, 'D04', previous);
  assert.deepEqual(state, { ...next, records: [recordChanges[0], { id: 'org' }, recordChanges[1]] });
  assert.equal(state.records[1], previous.records[1]);
  assert.equal(previous.records[0].data.detail, '原始说明');
});

test('工作区首次加载业务字典，后续聚焦只读取状态，字典版本变化时重新加载', async t => {
  const user = { id: 'viewer', role: 'viewer' };
  let catalog = { version: '1' };
  let state = { user, catalogVersion: '1', createTypes: [] };
  const responses = {
    '/api/state?includeCatalog=1&includeAudit=0&compactKnowledge=1': () => ({ ...state, catalog }),
    '/api/catalog': () => catalog,
    '/api/state?includeAudit=0&compactKnowledge=1': () => state,
  };
  const mock = t.mock.method(globalThis, 'fetch', async path => Response.json(responses[path]()));
  const requests = () => mock.mock.calls.map(call => call.arguments[0]);

  const first = await readWorkspace(null);
  assert.deepEqual(first, { state, catalog });
  assert.deepEqual(requests(), ['/api/state?includeCatalog=1&includeAudit=0&compactKnowledge=1']);

  mock.mock.resetCalls();
  state = { ...state, notifications: [{ id: 'TASK-1' }] };
  const refreshed = await readWorkspace(first.catalog);
  assert.deepEqual(requests(), ['/api/state?includeAudit=0&compactKnowledge=1']);
  assert.strictEqual(refreshed.catalog, first.catalog);
  assert.deepEqual(refreshed.state, state);

  mock.mock.resetCalls();
  state = { ...state, catalogVersion: '2' };
  catalog = { version: '2' };
  assert.deepEqual(await readWorkspace(first.catalog), { state, catalog });
  assert.deepEqual(requests(), ['/api/state?includeAudit=0&compactKnowledge=1', '/api/catalog']);
});

test('未登录时显示登录，状态读取的 401 让已登录页面返回登录，其他请求失败仍报错', async t => {
  const catalog = { version: '1' };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: '请先登录' }, { status: 401 }));
  assert.deepEqual(await readWorkspace(null), { state: null, catalog: null });
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), ['/api/state?includeCatalog=1&includeAudit=0&compactKnowledge=1']);

  fetch.mock.resetCalls();
  fetch.mock.mockImplementation(async () => Response.json({ error: '请先登录' }, { status: 401 }));
  assert.deepEqual(await readWorkspace(catalog), { state: null, catalog });
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), ['/api/state?includeAudit=0&compactKnowledge=1']);

  fetch.mock.mockImplementation(async () => Response.json({ error: '服务暂不可用' }, { status: 503 }));
  await assert.rejects(readWorkspace(catalog), { status: 503, message: '服务暂不可用' });
});
