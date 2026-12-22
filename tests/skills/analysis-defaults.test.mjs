import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentAssistantUsage, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';
import { modelParseAudit, runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { createSkillCenter } from '../../server/skills/skill-center.mjs';
import { createSkillScopes } from '../../server/skills/skill-scopes.mjs';
import { openStore } from '../../server/storage/store.mjs';

const user = { id: 'analysis.reader' };
const registry = 'https://methods.invalid';
const key = row => [row.id, row.namespace, row.slug].join('/');
const skip = () => assert.fail('本轮无需调用选用模型');

function fixture(t, model) {
  const store = openStore(':memory:', undefined, randomBytes(16).toString('hex'), { username: user.id, name: '经办人' });
  t.after(() => store.close());
  const row = (id, slug, displayName, namespace = 'main') => ({
    id, slug, namespace, displayName, status: 'ACTIVE', hidden: false, visibility: 'NAMESPACE_ONLY',
    publishedVersion: { id: id + 100, status: 'PUBLISHED', version: '1.0.0' },
  });
  const split = row(20, 'requirement-decomposition', '需求拆分');
  const match = row(30, 'capability-matching', '需求匹配');
  const custom = row(40, 'cost', '估算投入');
  const linked = row(50, split.slug, '来源同名方法', 'linked');
  const rows = [split, match, custom, linked];
  const scopes = createSkillScopes(store.db, registry);
  const register = store.db.prepare('INSERT INTO skill_review_sources(registry,namespace,slug,draftId,skillId) VALUES(?,?,?,?,?)');
  for (const item of rows) {
    register.run(registry, item.namespace, item.slug, item.id, item.id);
    scopes.prepare(item.id, item.publishedVersion.id, { assistantScopes: ['analysis', 'test-design'],
      assistantScenarios: { analysis: item.displayName } });
  }
  const source = { registry, namespace: linked.namespace, slug: linked.slug, skillHubId: String(linked.id), recordId: 'req' };
  const requests = [], reads = [];
  t.mock.method(globalThis, 'fetch', async (request, options) => {
    const url = new URL(request.url ?? request);
    if (url.origin === 'https://model.invalid') return model(await new Request(request, options).json());
    assert.equal(url.origin, registry);
    requests.push(url.pathname);
    if (url.pathname === '/api/web/skills') {
      const items = rows.filter(item => item.namespace === url.searchParams.get('namespace') && !item.hidden);
      return Response.json({ code: 0, data: { items, total: items.length } });
    }
    const item = rows.find(r => r.id === Number(url.searchParams.get('skillId')));
    if (!item || item.offline) return new Response(null, { status: 503 });
    if (url.pathname.endsWith('/file')) {
      reads.push(item.id);
      return new Response(item.displayName + '正文', { headers: { 'Content-Type': 'application/octet-stream' } });
    }
    return Response.json({ code: 0, data: item });
  });
  const center = createSkillCenter(store, { url: registry, namespace: 'main', readToken: 'read',
    sourceNamespace: 'linked', sourceToken: 'linked' }, {
    canReadSource: () => true, canImport: () => false, canReview: () => true,
  }, { bySkillHubId: id => id === source.skillHubId ? source : undefined, list: () => [source] });
  return { store, center, split, match, custom, linked, requests, reads };
}

test('零收藏时仅两项已经审核的需求分析方法可选，手选、不用和自动选择不改收藏', async t => {
  const { center, split, match, custom, linked, requests, reads } = fixture(t);
  const turn = options => center.selectForTurn(user, { choose: skip, ...options });
  assert.deepEqual(await turn({ skillMode: 'none' }), []);
  assert.deepEqual(await turn({ assistantKey: 'test-design' }), []);
  assert.equal(requests.length, 0);
  const [options, same] = await Promise.all([center.picker(user, 'analysis'), center.picker(user, 'analysis')]);
  assert.deepEqual(options, same);
  assert.deepEqual(options.skills.map(key), [key(split), key(match)]);
  assert.equal(requests.length, 2);
  assert.equal((await center.selected(user, key(match))).id, match.id);
  for (const item of [custom, linked]) await assert.rejects(turn({ skill: key(item) }), { status: 409 });
  await assert.rejects(turn({ assistantKey: 'test-design', skill: key(split) }), { status: 409 });
  const [manual] = await turn({ skill: key(match) });
  assert.equal(manual.analysisDefault, true);
  assert.deepEqual(await turn({ choose: () => [] }), []);
  assert.deepEqual(reads, []);
  assert.equal(await manual.loadBody(), '需求匹配正文');
  const first = await turn({ attachmentOnly: true, materials: [{ name: '业务说明.txt', excerpts: [{ text: '客户要求' }] }] });
  assert.deepEqual(first.map(s => s.slug), [split.slug]);
  assert.equal(await first[0].loadBody(), '需求拆分正文');
  assert.deepEqual(reads, [match.id, split.id]);
  const mine = await center.list(user, '', undefined, true);
  assert.deepEqual(mine.skills, []);
  assert.equal(mine.hasFavorites, false);
  assert.deepEqual((await center.list(user, '')).skills.filter(s => s.analysisDefault).map(key), [key(split), key(match)]);
  assert.ok((await center.selectable(user)).every(skill => !skill.starred));
});

test('默认方法与收藏按条目去重，来源同名不继承默认行为，其他助手仍要求收藏', async t => {
  const { center, split, match, custom, linked } = fixture(t);
  const choose = rows => rows.map(row => row.id);
  for (const item of [split, custom, linked]) await center.star(user, key(item), 'PUT');
  const selected = await center.selectForTurn(user, { choose });
  assert.equal(selected.length, 4);
  assert.deepEqual(selected.filter(s => s.analysisDefault).map(s => s.name), [split.displayName, match.displayName]);
  const [source] = await center.selectForTurn(user, { skill: key(linked) });
  assert.equal(source.analysisDefault, false);
  assert.equal(source.recordId, 'req');
  const first = await center.selectForTurn(user, { attachmentOnly: true, materials: [{}], choose: () => [custom.id] });
  assert.deepEqual(first.map(s => s.name).sort(), [split.displayName, custom.displayName].sort());
  await center.star(user, key(split), 'DELETE');
  assert.equal(await selected.find(s => s.name === split.displayName).loadBody(), '需求拆分正文');
  assert.deepEqual((await center.picker(user, 'test-design')).skills.map(key), [key(custom), key(linked)]);
  assert.deepEqual((await center.list(user, '', undefined, true)).skills.map(key), [key(custom), key(linked)]);
});

test('缺少审核绑定、适用范围或已发布版本时不开放默认方法，目录部分不可用时保留其他候选', async t => {
  const { store, center, split, match, requests } = fixture(t);
  const keys = async () => (await center.picker(user, 'analysis')).skills.map(key);
  match.offline = true;
  assert.deepEqual(await keys(), [key(split)]);
  split.hidden = true;
  assert.deepEqual(await keys(), []);
  split.hidden = false;
  split.publishedVersion.status = 'PENDING';
  assert.deepEqual(await keys(), []);
  split.publishedVersion.status = 'PUBLISHED';
  split.publishedVersion.id++;
  assert.deepEqual(await keys(), []);
  createSkillScopes(store.db, registry).prepare(split.id, split.publishedVersion.id,
    { assistantScopes: ['test-design'], assistantScenarios: { 'test-design': '拟订测试用例' } });
  assert.deepEqual(await keys(), []);
  split.publishedVersion.id--;
  match.offline = false;
  store.db.exec('DELETE FROM skill_review_sources');
  const count = requests.length;
  assert.deepEqual(await center.selectForTurn(user, { choose: skip }), []);
  assert.deepEqual(await keys(), []);
  assert.equal(requests.length, count);
  await assert.rejects(center.selected(user, key(split)), { status: 409 });
});

test('默认方法取正文前复核会话、发布版本、停用状态和来源身份', async t => {
  const { center, store, split, reads } = fixture(t);
  let actor = user;
  const select = () => center.selectForTurn(user, { currentUser: () => actor, skill: key(split) });
  const [method] = await select();
  const denied = () => assert.rejects(method.loadBody(), { status: 409 });
  actor = { id: 'other' };
  await denied();
  actor = user;
  split.publishedVersion.id++;
  await denied();
  split.publishedVersion.id--;
  split.slug = 'other-method';
  await denied();
  split.slug = 'requirement-decomposition';
  await center.star(user, key(split), 'PUT');
  store.db.prepare('DELETE FROM skill_version_scopes WHERE skillId=?').run(split.id);
  await denied();
  assert.equal((await select())[0].analysisDefault, false);
  await center.change(user, key(split), 'pause', '办理步骤待核对', () => user, split.publishedVersion.id);
  await denied();
  await assert.rejects(select(), { status: 404 });
  assert.deepEqual(reads, []);
});

test('首个分析请求已提供方法正文，连接重试和格式纠正不重复读取，回执、处理记录与审计准确', async t => {
  const calls = [];
  const { center, split, match, custom, reads } = fixture(t, request => {
    calls.push(request);
    if (calls.length === 1) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const content = calls.length === 2 ? '不完整' : '{"reply":"已核对"}';
    const frame = (delta, reason) => 'data: ' + JSON.stringify({ id: 'local', model: 'test-model',
      choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n';
    return new Response(frame({ role: 'assistant', content }, null) + frame({}, 'stop') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-default-methods-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const options = { baseUrl: 'https://model.invalid/v1', apiKey: '', dataRoot };
  await center.star(user, key(custom), 'PUT');
  const skills = await center.selectForTurn(user, { choose: () => [split.id, match.id, custom.id] });
  const request = { assistantId: 'requirement-analysis', skills, input: { question: '拆分并匹配' }, systemPrompt: '核对业务资料。' };
  const { runtime, trace } = await withAssistantUsage(async () => {
    const result = await runCoreMindJson(request, options);
    return { runtime: result.runtime, trace: currentAssistantUsage().trace };
  });
  assert.equal(calls.length, 3);
  assert.equal(runtime.transportRetries, 1);
  assert.deepEqual(reads, [split.id, match.id]);
  for (const call of calls) {
    const text = JSON.stringify(call.messages);
    assert.equal(text.split('需求拆分正文').length, 2);
    assert.equal(text.split('需求匹配正文').length, 2);
    assert.ok(!text.includes('估算投入正文'));
    const loader = call.tools.find(tool => tool.function.name === 'load_personal_skill');
    assert.deepEqual(loader.function.parameters.properties.id.enum, [skills[2].id]);
  }
  const receipts = skills.slice(0, 2).map(({ id, name, version }) => ({ id, name, version }));
  assert.deepEqual(runtime.skillLoads, receipts);
  assert.deepEqual(runtime.parseRounds.map(r => r.skillIds), [receipts.map(r => r.id), undefined]);
  assert.deepEqual(runtime.toolResults, []);
  const steps = trace.filter(step => step.message === '已读取适用的办理方法');
  assert.equal(steps.length, 2);
  assert.match(steps[0].details.source, /需求拆分.*1\.0\.0/u);
  const audit = modelParseAudit(runtime);
  assert.ok(receipts.every(r => audit.includes(r.id)));
  assert.doesNotMatch(JSON.stringify({ trace, runtime, audit }), /拆分正文|匹配正文/u);
  const [stale] = await center.selectForTurn(user, { skill: key(split) });
  split.publishedVersion.id++;
  await assert.rejects(runCoreMindJson({ ...request, skills: [stale] }, options), { status: 409 });
  assert.equal(calls.length, 3);
});

test('记录可选数量和真实选择原因，区分无匹配、澄清和无效推荐', async t => {
  const { center, match } = fixture(t);
  const decisions = [];
  const turn = opts => center.selectForTurn(user, { onDecision: decision => decisions.push(decision), ...opts });
  await turn({ choose: () => [] });
  await turn({ choose: () => ({ ids: [], question: '想核实哪项？' }) });
  await turn({ skill: key(match) });
  await turn({ attachmentOnly: true, materials: [{ name: '说明.txt', excerpts: [] }] });
  await turn({ runtimeOptions: { run: async () => ({ value: { selected: ['M99'] } }) } });
  assert.deepEqual(decisions.map(d => [d.count, d.reason]), [[2,'unmatched'],[2,'clarify'],[1,'manual'],[2,'upload'],[2,'invalid']]);
});
