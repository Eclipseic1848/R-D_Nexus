import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { ChatSession, defineTool } from 'coremind-ai';
import manifest from '../../package.json' with { type: 'json' };
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';
import { createAnalysisWorkspace } from '../../server/requirements/analysis-workspace.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { currentAssistantUsage, serveAssistantStream, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';

function completion(requirements) {
  return { value: { reply: '请确认验收方式。', analysis: { summary: '已经核对一期范围。', requirements } } };
}

test('需求分析的实时正文示例按自然句分行，普通调用仍沿用字符串示例', async () => {
  const request = { messages: [{ role: 'user', id: 'first', content: '请核对凭证上传的验收要求。' }] };
  const run = streaming => ({ systemPrompt }) => {
    if (streaming) {
      assert.match(systemPrompt, /"reply":\[\r?\n"[^"\n]+",\r?\n"[^"\n]+"\r?\n\]/u);
      assert.doesNotMatch(systemPrompt, /"reply":"/u);
    } else assert.match(systemPrompt, /"reply":"/u);
    return completion([]);
  };
  const res = Object.assign(new EventEmitter(), { writeHead() {}, write() {} });
  await serveAssistantStream(res, '/api/requirement-analysis/chat', () => true, () => analyzeRequirement(request, { run: run(true) }));
  await analyzeRequirement(request, { run: run(false) });
});

test('真实模型请求携带多轮需求和本体，估算只保留逐字核对的适用来源', async () => {
  const messages = [
    { id: 'customer-input', role: 'user', content: '希望增加自动标注功能' },
    { id: 'question', role: 'assistant', content: '一期覆盖哪些图片？' },
    { id: 'follow-up', role: 'user', content: '一期只处理管线照片' },
  ];
  const materials = [{ id: 'historical-work', sourceName: '历史工时.xlsx', locator: '管线项目第 4 行', text: '单类管线照片的同范围历史开发工时为 24 小时。' }];
  const previousAnalysis = { requirements: [{ id: 'scope-id', title: '标注功能' }] };
  const run = async ({ input, systemPrompt, tools }) => {
    assert.match(systemPrompt, /sourcedFrom/);
    assert.equal(input.sources.length, 3);
    assert.equal(input.turns[1].content, '一期覆盖哪些图片？');
    assert.equal(input.previousAnalysis.requirements[0].id, 'scope-id');
    assert.equal(tools[0].name, 'read_requirement_sources');
    assert.equal((await tools[0].execute({ sourceId: 'historical-work' })).locator, '管线项目第 4 行');
    assert.deepEqual(await tools[0].execute({ sourceId: 'unknown-source' }), { found: false });
    return completion([{
      id: 'scope-id', title: '管线照片标注', scope: '一期只处理管线照片',
      people: '两名研发', hours: '参照同范围历史记录，预计 24 小时', cost: '2400 元',
      evidence: [
        { sourceId: 'follow-up', quote: '一期只处理管线照片', fields: ['scope'] },
        { sourceId: 'historical-work', quote: '历史开发工时为 24 小时', fields: ['hours'] },
        { sourceId: 'historical-work', quote: '每小时 100 元', fields: ['cost'] },
        { sourceId: 'question', quote: '一期覆盖哪些图片？', fields: ['scope'] },
      ],
    }]);
  };

  const result = await analyzeRequirement({ messages, materials, previousAnalysis }, { run });
  const [item] = result.analysis.requirements;
  assert.equal(item.id, 'scope-id');
  assert.equal(item.hours, '参照同范围历史记录，预计 24 小时');
  assert.equal(item.people, null);
  assert.equal(item.cost, null);
  assert.equal(item.evidence.length, 2);
  assert.equal(item.evidence[1].locator, '管线项目第 4 行');
});

test('缺少模型凭据时返回可公开的业务错误', async () => {
  await assert.rejects(() => runCoreMindJson({
    assistantId: 'requirement-test',
    systemPrompt: '只返回 JSON。',
    input: {},
  }, {
    apiKey: '',
  }), { status: 503, message: '助手服务暂不可用，请联系管理员。' });
});

test('判断依据只标记原文支持的投入字段', async () => {
  const request = '给每一项投入、范围和验收标记可逐字核对的附件原文。';
  const scope = '首期只覆盖仓库巡检。';
  const work = '本次合计 16 人时。';
  const { analysis } = await analyzeRequirement({
    messages: [{ id: 'request', role: 'user', content: request }],
    materials: [{ id: 'material', text: scope + work, sourceName: '交接资料', locator: '第 1 页' }],
  }, {
    run({ systemPrompt }) {
      assert.match(systemPrompt, /只摘录直接支持判断的连续业务事实/);
      return completion([{
        title: '巡检照片归档', hours: 16, cost: 3200,
        evidence: [
          { sourceId: 'request', quote: request, fields: ['people', 'hours', 'cost'] },
          { sourceId: 'material', quote: scope, fields: ['scope', 'hours'] },
          { sourceId: 'material', quote: work, fields: ['hours', 'cost'] },
        ],
      }]);
    },
  });
  const [item] = analysis.requirements;
  assert.deepEqual(item.evidence.map(entry => [entry.quote, entry.fields]), [[scope, ['scope']], [work, ['hours']]]);
  assert.equal(item.hours, '16 人时');
  assert.equal(item.cost, null);
});

test('模型返回数值时保留有依据的估算，并根据原文补充明确的单位', async () => {
  const text = '当前可安排 1 名研发工程师。每类预计 8 人时。内部费率 200 元/人时。外包费率为 50 USD/小时。另一份报价为 9 万元。';
  const input = { messages: [{ id: 'user-input', role: 'user', content: text }] };
  const results = await analyzeRequirement(input, {
    run: () => completion([
      {
        title: '内部研发', people: 1, hours: 8, cost: 1600,
        evidence: [
          { sourceId: 'user-input', quote: '1 名研发工程师', fields: ['people'] },
          { sourceId: 'user-input', quote: '8 人时', fields: ['hours'] },
          { sourceId: 'user-input', quote: '200 元/人时', fields: ['cost'] },
        ],
      },
      { title: '外包研发', cost: 400, evidence: [{ sourceId: 'user-input', quote: '50 USD/小时', fields: ['cost'] }] },
      { title: '单位不明确的数值', cost: 9, evidence: [{ sourceId: 'user-input', quote: '9 万元', fields: ['cost'] }] },
    ]),
  });
  const [internal, outsourced, ambiguous] = results.analysis.requirements;
  assert.deepEqual([internal.people, internal.hours, internal.cost], ['1 人', '8 人时', '1600 人民币元']);
  assert.equal(outsourced.cost, '400 美元');
  assert.equal(ambiguous.cost, null);
});

test('本轮明确排除的手选方法不会加载，续问重新适用时沿用原选择，分类只计用量', async t => {
  const user = { id: 'manager' };
  const store = openStore(':memory:', undefined, 'skill-selection-test', { username: user.id, name: '经办人' });
  t.after(() => store.close());
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-demand-skills-'));
  t.after(async () => {
    assert.equal(dirname(resolve(dataRoot)), resolve(tmpdir()));
    assert.match(basename(dataRoot), /^rd-demand-skills-/u);
    await rm(dataRoot, { recursive: true, force: true });
  });
  let decisions = [false, true];
  const provider = createServer((request, response) => {
    request.resume();
    const content = JSON.stringify({ uses: decisions, reply: '内部分类结果' });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ id: 'scope', model: 'deepseek-flash', choices: [
      { index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 } })
      + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { provider.closeAllConnections(); provider.close(resolve); }));
  const selected = '7/delivery/inspection';
  const catalog = [{ id: 7, name: '设备巡检关单', description: '核对巡检工单', selected: true },
    { id: 8, name: '工时填报', description: '核对月度工时', selected: false }];
  const center = async (actor, picked, native, query, choose) => {
    assert.equal(picked, selected);
    const allowed = await choose(catalog);
    return catalog.filter(item => allowed.includes(item.id)).reverse().map(item =>
      ({ id: 'skillhub-' + item.id + '-10', name: item.name, description: item.description, version: '1.0.0', body: item.description }));
  };
  const workspace = createAnalysisWorkspace(store, { retrieve: () => ({ skills: [], knowledge: [] }) }, undefined, undefined, center);
  const checks = [], replies = [];
  const run = async (request, options) => {
    if (request.assistantId === 'requirement-skill-selection') {
      checks.push(request);
      return runCoreMindJson(request, options);
    }
    replies.push(request);
    return { ...completion([]), runtime: { skillLoads: request.skills.map(({ id, name, version }) => ({ id, name, version })) } };
  };
  const options = { run, dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: '' };
  let output = '';
  const res = Object.assign(new EventEmitter(), { headersSent: true, write: frame => { output += frame; } });
  const question = '月度工时填报增加可选备注字段，不涉及设备巡检或工单关单。';
  const first = await serveAssistantStream(res, '/api/requirement-analysis/chat', () => true, async stream => {
    const thread = await workspace.chat(user, { skill: selected, message: question, materials: [
      { name: '备注说明.txt', content: Buffer.from('备注由填报人自行决定是否填写。', 'utf8').toString('base64') }] }, options);
    assert.equal(stream.measuredUsage()?.calls, 1);
    return thread;
  });
  assert.equal(checks[0].input.question, question);
  assert.match(checks[0].input.materials[0].text, /填报人/u);
  assert.deepEqual(checks[0].input.candidates, catalog.map(({ name, description }) => ({ name, description })));
  assert.doesNotMatch(output, /event: delta|内部分类结果/u);
  assert.equal(replies[0].preferredSkillId, undefined);
  assert.equal(first.selectedSkill, selected);
  assert.deepEqual(first.messages.at(-1).skillLoads.map(item => item.id), ['skillhub-8-10']);

  decisions = [true, true];
  const next = await workspace.chat(user, { threadId: first.id, message: '沿用上轮的工时要求，补查巡检工单尚未关单的原因。' }, options);
  assert.ok(checks[1].input.history.some(item => item.content === question));
  assert.deepEqual(replies[1].skills.map(item => item.id), ['skillhub-8-10', 'skillhub-7-10']);
  assert.equal(replies[1].preferredSkillId, 'skillhub-7-10');
  decisions = [];
  await assert.rejects(workspace.chat(user, { threadId: first.id, message: '继续核对' }, options), { status: 502 });
  assert.deepEqual(store.thread(user.id, first.id).messages, next.messages);
});

test('CoreMind 保留工具结果和会话，并在本轮恢复不完整的 JSON', async t => {
  const skill = { id: 'scope-skill', name: '确认需求范围', description: '核对照片类型', version: 'v1', body: '先核对照片类型。' };
  const correctionSkill = { ...skill, id: 'evidence-skill', name: '核对原件出处' };
  const skillKey = method => 'approved-' + createHash('sha256').update(JSON.stringify(method), 'utf8').digest('hex').slice(0, 24);
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-coremind-test-'));
  const requests = [];
  let reads = 0;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const block of request) chunks.push(block);
    const wire = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(wire);
    const step = requests.length;
    const call = step === 1 || step === 4 ? { name: 'load_skill', arguments: JSON.stringify({ id: skillKey(step === 1 ? skill : correctionSkill) }) }
      : step === 2 || step === 5 ? { name: 'read_fixture', arguments: '{}' } : null;
    const content = requests.length === 3 ? '{"reply":"继续分析","items":[{"id":"one"}}' : '{"reply":"继续分析"}';
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-' + call.name, type: 'function', function: call }] }
      : { role: 'assistant', content };
    const frame = (part, reason) => `data: ${JSON.stringify({ id: 'fixture', model: 'deepseek-flash', choices: [{ index: 0, delta: part, finish_reason: reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(frame(delta, null) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(close => server.close(close));
    assert.equal(dirname(resolve(dataRoot)), resolve(tmpdir()));
    assert.match(basename(dataRoot), /^rd-coremind-test-/u);
    await rm(dataRoot, { recursive: true, force: true });
  });
  const options = { dataRoot, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: '' };
  const tool = defineTool({
    name: 'read_fixture', description: '只读业务资料',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    effect: { operations: ['read'], reversible: true },
    execute: async () => { reads += 1; return { text: '测试需求原文' }; },
  });
  const request = {
    assistantId: 'coremind-fixture', sessionId: 'test-user:test-thread',
    systemPrompt: '调用指定工具，输出 JSON。', input: { message: '第一轮' }, skills: [skill, correctionSkill], tools: [tool],
  };
  const first = await withAssistantUsage(async () => {
    const value = await runCoreMindJson(request, options);
    const reads = currentAssistantUsage().trace.filter(step => step.message === '已读取适用的办理方法');
    assert.equal(reads.length, 2);
    assert.equal(reads[0].details.source, '已发布的办理方法「确认需求范围」（版本 v1）');
    assert.equal(reads[1].details.source, '已发布的办理方法「核对原件出处」（版本 v1）');
    return value;
  });
  const second = await runCoreMindJson({ ...request, input: { message: '第二轮' } }, options);
  assert.equal(first.value.reply, '继续分析');
  assert.equal(first.runtime.framework, 'CoreMind');
  assert.equal(first.runtime.version, manifest.dependencies['coremind-ai']);
  assert.deepEqual(first.runtime.skillLoads, [skill, correctionSkill].map(({ id, name, version }) => ({ id, name, version })));
  const [initial, corrected] = first.runtime.parseRounds;
  assert.ok(initial.runId && corrected.runId && initial.runId !== corrected.runId);
  assert.equal(corrected.runId, first.runtime.runId);
  assert.deepEqual([initial.skillIds, corrected.skillIds], [[skill.id], [correctionSkill.id]]);
  assert.deepEqual(first.runtime.toolResults, [initial, corrected].map(({ runId }) => ({ runId, name: 'read_fixture', callId: 'call-read_fixture' })));
  assert.equal(reads, 2);
  assert.equal(first.runtime.sessionId, second.runtime.sessionId);
  assert.equal(first.runtime.resumed, false);
  assert.equal(second.runtime.resumed, true);
  assert.equal(requests.length, 7);
  assert.match(JSON.stringify(requests[3].messages.at(-1)), /核对每个数组和对象都已闭合/);
  assert.ok(requests.at(-1).messages.some(message => JSON.stringify(message).includes('第一轮')));
});

test('模型请求失败能按真实运行编号回查，调用前失败不产生回执', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rd-coremind-failure-'));
  const apiKey = 'fixture-key-for-run-error';
  const provider = createServer((_req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'upstream HTTP 401 无可用模型权限 ' + apiKey + ' password="fixture-value with spaces' } }));
  });
  await new Promise(ready => provider.listen(0, '127.0.0.1', ready));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(root, { recursive: true, force: true });
  });
  const request = { assistantId: 'receipt-fixture', systemPrompt: '核对工作安排。', input: { question: '本周先做什么？' } };
  const options = { apiKey: '', dataRoot: root };
  await assert.rejects(runCoreMindJson(request, options), error => error.status === 503 && !error.runtime);
  await assert.rejects(runCoreMindJson(request, { ...options, apiKey, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' }), error => {
    assert.equal(error.status, 503, error.cause.message);
    assert.match(error.cause.message, /HTTP 503/u);
    assert.doesNotMatch(error.cause.message, /fixture-key-for-run-error|fixture-value|with spaces/u);
    assert.equal(error.runtime.framework, 'CoreMind');
    assert.equal(error.runtime.version, manifest.dependencies['coremind-ai']);
    assert.equal(error.runtime.model, 'deepseek-flash');
    assert.ok(error.runtime.runId);
    assert.doesNotMatch(JSON.stringify(error.runtime), /本周先做什么/u);
    return true;
  });
  t.mock.method(ChatSession.prototype, 'chat', async () => {
    throw new Error('timed out: SK-abc sk-ab Bearer test%tail ' + apiKey + ' password="fixture value');
  });
  await assert.rejects(runCoreMindJson(request, { ...options, apiKey, baseUrl: 'http://127.0.0.1' }), error => {
    assert.equal(error.status, 504);
    assert.match(error.cause.message, /timed out/u);
    assert.doesNotMatch(error.cause.message, /SK-abc|sk-ab|%tail|fixture/iu);
    return true;
  });
});
