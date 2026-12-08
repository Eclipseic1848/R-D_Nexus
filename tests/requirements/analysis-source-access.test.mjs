import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analysisSourceAccess } from '../../server/requirements/analysis-source-access.mjs';
import { createAnalysisWorkspace } from '../../server/requirements/analysis-workspace.mjs';

test('以前实际加载的办理方法后来认领来源时，原会话直达入口按当前来源权限回看', () => {
  const user = { id: 'member' }, recordId = 'REQ-source';
  const history = { id: 'thread', kind: 'requirement-analysis', materials: [],
    messages: [{ role: 'assistant', skillLoads: [{ id: 'skillhub-45-71' }, { id: 'skillhub-45-72' }] }] };
  const store = {
    thread: (username, id) => username === user.id && id === history.id ? history : null,
    availableAnalysisMaterials: () => [], analysisOrigin: () => undefined,
  };
  const claims = new Map(), readable = new Set();
  const access = analysisSourceAccess(store, (_actor, id) => readable.has(id), id => claims.get(id));
  const workspace = createAnalysisWorkspace(store, {}, access.canRead, access.dependencies);
  assert.equal(workspace.thread(user, 'thread').id, history.id);
  claims.set('45', recordId);
  readable.add(recordId);
  assert.equal(workspace.thread(user, 'thread').id, history.id);
  assert.deepEqual(access.dependencies({ ...history, knowledgeDependencies: [recordId] }), [recordId]);
  readable.delete(recordId);
  assert.throws(() => workspace.thread(user, 'thread'), { status: 404 });
  assert.deepEqual(access.dependencies(history), [recordId]);
});

test('旧会话沿用已加载的复用记录，选用、普通文本及原生技能不补写来源', () => {
  const resolved = [];
  const access = analysisSourceAccess({ analysisOrigin: () => undefined }, () => false, id => {
    resolved.push(id);
    return 'REQ-source';
  });
  const old = { selectedSkill: '45/team/method', messages: [
    { role: 'user', content: 'skillhub-45-70', skillLoads: [{ id: 'skillhub-45-70' }] },
    { role: 'assistant', content: '已选用办理方法', skillLoads: [{ id: 'demand-a-v3' }, { id: 'skillhub-45' }] },
  ] };
  assert.deepEqual(access.dependencies(old), []);
  assert.equal(access.canRead({}, old, []), true);
  assert.deepEqual(resolved, []);
  const legacyLoad = { reuse: { skills: [{ id: 'skillhub-9007199254740993-70' }] } };
  assert.equal(access.canRead({}, legacyLoad, []), false);
  assert.deepEqual(resolved, ['9007199254740993']);
});
