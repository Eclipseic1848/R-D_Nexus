import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { currentAssistantUsage, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { createSkillCenter } from '../../server/skills/skill-center.mjs';
import { createSkillScopes } from '../../server/skills/skill-scopes.mjs';
import { openStore } from '../../server/storage/store.mjs';

const body = '逐项核对需求和适用产品版本。';
const key = '7/restricted/capability-matching';
const decomposition = '8/restricted/requirement-decomposition';
const registry = 'https://skills.invalid';
const user = { id: 'skill.reader' };

async function fixture(t, model) {
  const store = openStore(':memory:', undefined, 'test-skill-loads-only', { username: user.id, name: '需求经办人' });
  t.after(() => store.close());
  const item = { id: 7, namespace: 'restricted', slug: 'capability-matching', displayName: '需求匹配',
    hidden: false, status: 'ACTIVE', visibility: 'NAMESPACE_ONLY', publishedVersion: { id: 12, version: '1.0.0', status: 'PUBLISHED' } };
  const other = { ...item, id: 8, slug: 'requirement-decomposition', displayName: '需求拆分',
    publishedVersion: { id: 13, version: '2.0.0', status: 'PUBLISHED' } };
  const sources = [item, other].map(({ id, namespace, slug }) => ({
    skillHubId: String(id), namespace, slug, registry, recordId: 'REQ-' + id,
  }));
  const state = { actor: user, permitted: true, reads: 0, checks: 0, item };
  t.mock.method(globalThis, 'fetch', async (request, options) => {
    const url = new URL(request.url ?? request);
    if (url.origin === 'https://model.invalid') return model(await new Request(request, options).json());
    assert.equal(url.origin, registry);
    if (url.pathname === '/api/web/skills') return Response.json({ code: 0, data: { items: [], total: 0 } });
    if (url.pathname.includes(other.slug)) return url.pathname.endsWith('/file')
      ? new Response('按职责归集需求。', { headers: { 'Content-Type': 'application/octet-stream' } })
      : Response.json({ code: 0, data: other });
    if (url.pathname.endsWith('/file')) {
      state.reads++;
      if (state.failRead) return new Response(null, { status: 503 });
      return new Response(body, { headers: { 'Content-Type': 'application/octet-stream' } });
    }
    assert.equal(url.pathname, '/api/v1/skills/restricted/capability-matching');
    state.checks++;
    return Response.json({ code: 0, data: item });
  });
  createSkillScopes(store.db, registry).prepare(item.id, item.publishedVersion.id, { assistantScopes: ['analysis', 'project-planning'] });
  const center = createSkillCenter(store, { url: registry, namespace: 'public', readToken: 'mock-reader',
    sourceNamespace: item.namespace, sourceToken: 'mock-source' }, {
    canReadSource: () => state.permitted, canReview: () => true,
  }, { bySkillHubId: id => sources.find(row => row.skillHubId === id), list: () => sources });
  const currentUser = () => state.actor;
  await center.star(user, key, 'PUT');
  const select = (assistantKey = 'analysis') => center.selectForTurn(user, { assistantKey, skill: key, currentUser });
  return { center, state, select, currentUser };
}

test('需求分析同一轮并发、后续及格式纠正重复选读只取一次正文，下一轮重新读取', async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-skill-loads-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const requests = [];
  const match = 'skillhub-7-12', split = 'skillhub-8-13';
  const { state, select, center, currentUser } = await fixture(t, request => {
    requests.push(request);
    const step = requests.length;
    const calls = { 1: [match, match], 2: [match], 4: [match, split] }[step];
    // 格式纠正时供应商可以复用首次调用编号。
    const delta = calls ? { role: 'assistant', tool_calls: calls.map((id, index) => ({
      index, type: 'function', id: 'read-' + (step === 2 ? 2 : index),
      function: { name: 'load_personal_skill', arguments: JSON.stringify({ id }) },
    })) } : { role: 'assistant', content: step === 3 ? '未完成的 JSON' : '{"reply":"已核对。"}' };
    const frame = (part, reason) => 'data: ' + JSON.stringify({ id: 'fixture', model: 'deepseek-flash',
      choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n';
    return new Response(frame(delta, null) + frame({}, calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await center.star(user, decomposition, 'PUT');
  const skills = await center.selectForTurn(user, { assistantKey: 'analysis', currentUser, choose: rows => rows.map(row => row.id) });
  assert.deepEqual(skills.map(skill => skill.slug), ['capability-matching', 'requirement-decomposition']);
  const baseline = state.checks;
  const { runtime, trace } = await withAssistantUsage(async () => {
    const result = await runCoreMindJson({ assistantId: 'requirement-analysis', skills, input: {}, systemPrompt: '按方法核对需求。' },
      { apiKey: '', baseUrl: 'https://model.invalid/v1', dataRoot });
    return { runtime: result.runtime, trace: currentAssistantUsage().trace };
  });
  assert.equal(requests.length, 5);
  assert.equal(state.reads, 1);
  assert.equal(state.checks - baseline, 4);
  assert.equal(requests.at(-1).messages.filter(row => row.role === 'tool' && row.content === body).length, 1);
  assert.deepEqual(runtime.skillLoads, [{ id: match, name: '需求匹配', version: '1.0.0' }, { id: split, name: '需求拆分', version: '2.0.0' }]);
  assert.deepEqual(runtime.parseRounds.map(round => round.skillIds), [[match], [split]]);
  const steps = trace.filter(step => step.message.includes('办理方法'));
  assert.deepEqual(steps.map(step => step.message), ['已读取适用的办理方法', '已读取适用的办理方法']);
  assert.match(steps[0].details.source, /需求匹配.*1\.0\.0/u);
  assert.match(steps[1].details.source, /需求拆分.*2\.0\.0/u);
  assert.equal(await (await select())[0].loadBody(), body);
  assert.equal(state.reads, 2);
});

test('重复调用仍按实时权限与发布版本校验，失败可重试，其他助手逐次读取', async t => {
  const { state, center, select, currentUser } = await fixture(t);
  const [skill] = await select();
  state.failRead = true;
  await assert.rejects(skill.loadBody(), { status: 502 });
  state.failRead = false;
  assert.equal(await skill.loadBody(), body);
  const denied = () => assert.rejects(skill.loadBody(), { status: 409 });
  state.permitted = false;
  await denied();
  state.permitted = true;
  state.actor = { id: 'other' };
  await denied();
  state.actor = user;
  state.item.publishedVersion.id++;
  await denied();
  state.item.publishedVersion.id--;
  state.item.hidden = true;
  await denied();
  state.item.hidden = false;
  await center.change(user, key, 'pause', '核对新版本', currentUser, 12);
  await denied();
  await center.change(user, key, 'resume', '', currentUser, 12);
  const [planning] = await select('project-planning');
  assert.deepEqual(await Promise.all([planning.loadBody(), planning.loadBody()]), [body, body]);
  await center.star(user, key, 'DELETE');
  await denied();
  assert.equal(state.reads, 4);
});
