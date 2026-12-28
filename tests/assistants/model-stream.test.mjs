import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { currentAssistantStream, currentAssistantUsage, serveAssistantStream, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';
import { replyMetadata } from '../../server/assistants/assistant-feedback.mjs';
import { restoreModelText, subscribeModelStream } from '../../server/assistants/model-stream.mjs';

test('工作台保留流式标题与条目的换行，句内切片连续显示', () => {
  const value = { message: ['本周', '进展如下。', '**一、需求评审**', '• 确认范围。', '• 输出纪要。', '\n\n**二、测试**', '\n- 完成回归。'] };
  assert.equal(restoreModelText(value, ['message'], 'workbench').message,
    '本周进展如下。\n**一、需求评审**\n• 确认范围。\n• 输出纪要。\n\n**二、测试**\n- 完成回归。');
});
import { discussBusiness } from '../../server/assistants/business-discussion.mjs';

test('普通追问和结构化草稿在模型输出结束前显示已核对的业务正文', () => {
  const samples = [
    ['analysis-learning-review', { sources: [] }, { answer: ['按要求保留原文。'] }, '按要求保留原文。'],
    ['project-weekly-review', { question: '保留哪些内容？', facts: [] }, { answer: ['已保留本周交付。'] }, '已保留本周交付。'],
    ['employee-work-report', { sourceText: '今天联调用了2小时。' }, { rows: [
      { sourceQuote: '联调用了2小时。', description: '完成 XJ-010 联调，共计 2 小时。' },
      { description: '编造了测试。', sourceQuote: '不存在的句子。' },
      { description: '花费999小时。', sourceQuote: '联调用了2小时。' },
    ] }, '完成 XJ-010 联调，共计 2 小时。'],
    ['project-weekly-review', { facts: [{ index: 0, text: '完成了联调。' }] }, { rows: [
      { index: 0, text: '完成了联调。' }, { index: 999, text: '未登记的周报。' },
    ] }, '完成了联调。'],
    ['test-design', { revision: { acceptanceCriteria: '不得为空。' } }, { cases: [
      { title: '必填检查', quote: '不得为空', steps: '提交空值。', expected: '显示必填提示。', coverage: [{ scenarioId: '内部编号' }] },
      { title: '不可用的用例。', quote: '不存在的条件', steps: '提交。', expected: '显示失败。' },
    ] }, '显示必填提示。'],
    ['test-design', { revision: { acceptanceCriteria: '不得为空。' } }, { cases: [
      { quote: '不得为空', title: '必填检查', steps: ['1. 清空输入框。', '额外需要999小时。'] },
      { quote: '不存在的条件', steps: ['未核对的原文。'] },
    ] }, '1. 清空输入框。'],
    ['inspection-rectification', { finding: { id: 'finding-internal', description: '巡检发现流程遗漏。' } },
      { title: '补齐流程', requirements: '请复核流程。', verification: '补充999人时。' }, '请复核流程。'],
    ['analysis-learning', { sources: [{ id: 'customer', text: '受理前务必核实需求。' }] },
      { knowledge: { title: '受理须知', body: '受理前务必核实需求。', evidence: [{ sourceId: 'customer', quote: '务必核实需求。' }] },
        skill: { name: '受理复核', body: '询问适用范围。' } }, '务必核实需求。'],
  ];
  for (const [id, input, value, expected] of samples) {
    let handle;
    const deltas = [];
    const session = { onEvent: listener => { handle = listener; return () => {}; }, abort() {} };
    const stream = { signal: new AbortController().signal, reset() { deltas.length = 0; }, status() {}, delta: text => deltas.push(text) };
    const sub = subscribeModelStream(session, stream, { assistantId: id, input });
    try {
      sub.start();
      handle({ type: 'text_delta', delta: JSON.stringify(value).slice(0, -1) + ',' });
      const answer = deltas.join('');
      assert.ok(answer.includes(expected), id + ' 在收到最后一个字段前显示已核对的文字');
    assert.doesNotMatch(answer, /内部编号|编造了测试|未登记的周报|不可用的用例|未核对的原文|999|sourceId|finding-internal/);
    } finally { sub.close(); }
  }
});

test('真实模型事件先展示正文，按供应商回执分别计入工具轮次与格式修正', { timeout: 120000 }, async t => {
  const proceed = Promise.withResolvers();
  const preview = Promise.withResolvers();
  const generating = Promise.withResolvers();
  const firstRow = Promise.withResolvers(), remainingRows = Promise.withResolvers();
  const businessPreview = Promise.withResolvers(), remainingAnswer = Promise.withResolvers();
  const calls = [], usage = [], frames = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const write = (delta, finish_reason = null, billed) => res.write('data: ' + JSON.stringify({
      id: 'probe', model: 'deepseek-flash', choices: [{ index: 0, delta, finish_reason }], ...(billed && { usage: billed }),
    }) + '\n\n');
    if (calls.length === 1) {
      write({ tool_calls: [{ index: 0, id: 'r', type: 'function', function: { name: 'read_center_record', arguments: '{"id":"内部编号"}' } }] });
      write({}, 'tool_calls', { prompt_tokens: 120, completion_tokens: 10, prompt_cache_hit_tokens: 80 });
    } else if (calls.length === 2) {
      write({ content: '{"message":' });
      write({}, 'stop');
    } else if (calls.length === 3) {
      generating.resolve();
      write({ content: '{"referenceIds":["内部编号"],"message":[\n"周三",\n"上午，",\n"先核对",\n"版本。",\n' });
      await proceed.promise;
      write({ content: '"下午交付。"]}' });
      write({}, 'stop', { prompt_tokens: 90, completion_tokens: 15 });
    } else if (calls.length === 5) {
      write({ content: '{\n"rows": [\n{\n"description": "完成联调。",\n"sourceQuote": "完成联调。",\n"duration": ""\n},\n{\n"description": "安排复验。",\n' });
      await remainingRows.promise;
      write({ content: '"sourceQuote": "安排复验。",\n"duration": ""\n}\n]\n}' });
      write({}, 'stop', { prompt_tokens: 90, completion_tokens: 30 });
    } else if (calls.length === 6 || calls.length === 7) {
      write({ content: calls.length === 6 ? '{"knowledge":{"evidence":[{"sourceId":"customer","quote":"拒绝空值。"}],"title":"填写要求","body":"请填写完整。"}}'
        : '{"cases":[{"quote":"拒绝空值","title":"必填检查","steps":"提交空值。","expected":"显示提示。"}]}' });
      write({}, 'stop');
    } else if (calls.length === 8) {
      write({ content: '{\n"sourceIds":[],\n"answer":[\n"已核对本期台账。",\n"计算范围按本期，",\n"只看已确认的记录，",\n"并按同一币种核对。",\n' });
      await remainingAnswer.promise;
      write({ content: '"当前期间没有已确认的费用。"]}' });
      write({}, 'stop');
    } else {
      write({ content: '{"message":"普通 JSON 回答。","composerPrediction":"这个结论的依据是什么？"}' });
      write({}, 'stop', { prompt_tokens: 20, completion_tokens: 4 });
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-model-stream-'));
  t.after(async () => {
    proceed.resolve();
    remainingRows.resolve();
    remainingAnswer.resolve();
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const res = Object.assign(new EventEmitter(), { writeHead() {}, write(frame) {
    frames.push(frame);
    if (frame.includes('周三')) preview.resolve();
    if (frame.includes('event: delta') && frame.includes('完成联调。')) firstRow.resolve();
    if (frame.includes('event: delta') && frame.includes('已核对本期台账。')) businessPreview.resolve();
  } });
  const run = serveAssistantStream(res, '/api/wence/chat', () => true, stream => {
    stream.usage = value => usage.push(value);
    return runCoreMindJson({ assistantId: 'wence', sessionId: undefined, systemPrompt: '核对记录后返回答案。', input: {},
      tools: [{ name: 'read_center_record', description: '读取项目', effect: { operations: ['read'], reversible: true },
        parameters: { type: 'object', properties: { id: { type: 'string' } } }, execute: () => ({ id: '内部编号' }) }],
    }, { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' });
  });
  let deadline;
  try {
    await Promise.race([generating.promise, run.then(() => assert.fail('供应商未收到修正请求'))]);
    await Promise.race([preview.promise, run.then(() => assert.fail('未取得实时增量')), new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('未收到供应商的首段正文；请求数 ' + calls.length + '；已收到 ' + frames.join(''))), 12000);
    })]);
  } finally {
    clearTimeout(deadline);
    proceed.resolve();
  }
  assert.equal((await run).value.message, '周三上午，先核对版本。下午交付。');
  assert.ok(calls.every(call => call.stream));
  const text = frames.join('');
  assert.doesNotMatch(text, /内部编号|referenceIds|read_center_record/);
  const stages = frames.filter(frame => frame.startsWith('event: status')).map(frame => JSON.parse(frame.split('data: ')[1]).message);
  assert.deepEqual(stages, ['正在梳理要核对的业务问题', '正在查看业务详情和上下游记录', '正在补全本轮答复', '正在结合查询结果整理答复']);
  assert.match(text, /周三/);
  assert.match(text, /交付。/);
  assert.deepEqual(usage.map(({ inputTokens, outputTokens }) => [inputTokens, outputTokens]), [[120, 10], [null, null], [90, 15]]);
  await withAssistantUsage(async () => {
    assert.equal(currentAssistantStream(), undefined);
    const result = await runCoreMindJson({ assistantId: 'wence', sessionId: undefined, systemPrompt: '返回原有 JSON。', input: {} },
      { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' });
    assert.equal(result.value.message, '普通 JSON 回答。');
    assert.equal(Object.hasOwn(result.value, 'composerPrediction'), false);
    assert.match(calls[3].messages[0].content, /composerPrediction/u);
    assert.doesNotMatch(calls[3].messages[0].content, /流式 JSON/);
    const thread = { id: 'thread', kind: 'wence', messages: [{ id: 'turn', role: 'assistant', message: result.value.message }] };
    const measured = currentAssistantUsage().measuredUsage();
    assert.equal(measured.inputTokens, 20);
    assert.equal(measured.outputTokens, 4);
    assert.equal(measured.totalTokens, 24);
    assert.equal(measured.calls, 1);
    assert.deepEqual(replyMetadata(thread, true).messages[0].replyMeta.usage, measured);
    assert.equal(thread.messages[0].replyMeta.prediction, '这个结论的依据是什么？');
    assert.deepEqual(thread.messages[0].replyMeta.trace.map(step => step.message), ['正在梳理要核对的业务问题', '正在核对本轮办理结果']);
  });
  const organized = serveAssistantStream(res, '/api/work-reports/organize', () => true, async stream => {
    const result = await runCoreMindJson({ assistantId: 'employee-work-report', systemPrompt: '整理工作原文', input: { sourceText: '完成联调。安排复验。' } },
      { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' });
    assert.equal(stream.measuredUsage().totalTokens, 120);
    return result.value;
  });
  try {
    await Promise.race([firstRow.promise, organized.then(() => assert.fail('首条工作未及时显示')), new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('供应商未发送第二条原文前，没有收到第一条正文')), 15000);
    })]);
  } finally { clearTimeout(deadline); remainingRows.resolve(); }
  assert.deepEqual((await organized).rows.map(item => item.description), ['完成联调。', '安排复验。']);
  assert.match(calls[4].messages[0].content, /先.*sourceQuote.*description/u);
  for (const [assistantId, expected] of [['analysis-learning', /先.*evidence.*title/u], ['test-design', /先.*quote.*title/u]]) {
    await serveAssistantStream(res, '/api/assistant/chat', () => true, () => runCoreMindJson({
      assistantId, systemPrompt: '根据依据生成草稿。', input: { sources: [{ id: 'customer', text: '拒绝空值。' }], revision: { acceptanceCriteria: '拒绝空值。' } },
    }, { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' }));
    assert.match(calls.at(-1).messages[0].content, expected);
  }
  const discussion = serveAssistantStream(res, '/api/assistant/chat', () => true, () => discussBusiness({
    capabilityId: 'cost.period', message: '本期有费用吗？',
  }, {
    currentUser: () => ({ id: 'u' }), canRead: () => true,
    store: { records: () => [], transaction: fn => fn(), saveThread() {}, audit() {} },
    read: () => ({ references: [] }), digest: JSON.stringify,
    run: request => runCoreMindJson(request, { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' }),
  }));
  try {
    await Promise.race([businessPreview.promise, discussion.then(() => assert.fail('未在生成时显示已核对的首句')), new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('本期台账首句未随模型流送达；请求数 ' + calls.length + '；收到 ' + frames.slice(-4).join(''))), 12000);
    })]);
    assert.match(calls.at(-1).messages[0].content, /"answer":\[\r?\n(?:"[^"\n]+",\r?\n){3}"[^"\n]+"\r?\n\]/u);
  } finally { clearTimeout(deadline); remainingAnswer.resolve(); }
  assert.equal((await discussion).thread.messages.at(-1).content, '已核对本期台账。计算范围按本期，只看已确认的记录，并按同一币种核对。当前期间没有已确认的费用。');
});

test('出处编号尚未闭合、嵌套字段及未通过校验的正文不会发送', () => {
  let event;
  const values = [], usage = [];
  const subscription = subscribeModelStream({ onEvent: fn => { event = fn; return () => {}; }, abort() {} },
    { signal: new AbortController().signal, reset() {}, status() {}, delta: s => values.push(s), usage: entry => usage.push(entry) },
    { assistantId: 'knowledge-search', previewText: v => Array.isArray(v.sourceIds) && v.sourceIds[0] === 'S1' ? v.answer : undefined });
  const push = delta => event({ type: 'text_delta', delta });
  const flush = () => event({ type: 'turn_end' });
  subscription.start();
  push('{"nested":{"answer":"内部草稿"},"answer":"未核对","sourceIds":["S1');
  flush();
  push('3"]}');
  flush();
  assert.deepEqual(values, []);
  subscription.start();
  push('{"sourceIds":["S1"],"answer":"经核对\\n周三');
  flush();
  push('交付。"}');
  flush();
  assert.deepEqual(values, ['经核对\n周三', '交付。']);
  event({ type: 'provider_request', modelId: 'deepseek-flash' });
  event({ type: 'turn_end', inputTokens: 0, outputTokens: 7 });
  assert.deepEqual(usage, [{ model: 'deepseek-flash', inputTokens: null, outputTokens: 7 }]);
  subscription.close();
});

test('长步骤与知识正文在同一字段生成期间分两次到达，最终还原为原业务字符串', { timeout: 30000 }, async t => {
  const first = ['先打开原记录。', '核实当前状态。', '查看关联条目。', '确认适用范围。', '保留原始编号。'];
  const next = ['再核对办理依据。', '打开适用版本。', '比对原件。', '复核原文。', '更新办理进度。'];
  const last = '最后登记结果。';
  const quote = '核对办理依据';
  const sample = {
    'test-design': { cases: [{ quote, title: '有效原件', steps: [...first, ...next, last], expected: ['能够打开。', '\n可见原文。'] }] },
    'analysis-learning': { knowledge: { evidence: [{ sourceId: 'customer', quote }], title: '原件办理', body: [...first, ...next, last] },
      skill: { body: ['打开来源。', '\n核对原文。'] } },
  };
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-draft-deltas-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  for (const [assistantId, value] of Object.entries(sample)) await t.test(assistantId, async t => {
    const seen = [Promise.withResolvers(), Promise.withResolvers()];
    const release = [Promise.withResolvers(), Promise.withResolvers()];
    const wire = JSON.stringify(value, null, 2);
    const split = [wire.indexOf(JSON.stringify(next[0])), wire.indexOf(JSON.stringify(last))];
    const provider = createServer(async (req, res) => {
      await req.toArray();
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      function send(content, finish_reason = null) {
        res.write('data: ' + JSON.stringify({ id: 'draft', model: 'deepseek-flash',
          choices: [{ index: 0, delta: { content }, finish_reason }] }) + '\n\n');
      }
      send(wire.slice(0, split[0]));
      await release[0].promise;
      send(wire.slice(split[0], split[1]));
      await release[1].promise;
      send(wire.slice(split[1]), 'stop');
      res.end('data: [DONE]\n\n');
    });
    await new Promise(done => provider.listen(0, '127.0.0.1', done));
    t.after(async () => {
      provider.closeAllConnections();
      await new Promise(done => provider.close(done));
    });
    const shown = [];
    const response = Object.assign(new EventEmitter(), { writeHead() {}, write(frame) {
      if (!frame.startsWith('event: delta\n')) return;
      shown.push(JSON.parse(frame.split('\n')[1].slice(6)).text);
      if (shown.join('').includes(first[0])) seen[0].resolve();
      if (shown.join('').includes(next[0])) seen[1].resolve();
    } });
    const run = serveAssistantStream(response, '/api/assistant/chat', () => true, () => runCoreMindJson({
      assistantId, systemPrompt: '按依据整理。', input: { revision: { acceptanceCriteria: quote }, sources: [{ id: 'customer', text: quote }] },
    }, { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' }));
    let completed;
    try {
      for (const [index, arrived] of seen.entries()) {
        let timer;
        try {
          await Promise.race([arrived.promise, run.then(() => assert.fail('正文到达前已结束')), new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('下一批模型输出前未收到第 ' + (index + 1) + ' 段业务正文')), 4000);
          })]);
        } finally { clearTimeout(timer); }
        assert.ok(!shown.join('').includes(index === 0 ? next[0] : last));
        release[index].resolve();
      }
    } finally {
      for (const gate of release) gate.resolve();
      completed = (await run).value;
    }
    assert.ok(shown.length >= 2);
    const body = first.join('') + next.join('') + last;
    if (assistantId === 'test-design') {
      assert.equal(completed.cases[0].steps, body);
      assert.equal(completed.cases[0].expected, '能够打开。\n可见原文。');
    } else {
      assert.equal(completed.knowledge.body, body);
      assert.equal(completed.skill.body, '打开来源。\n核对原文。');
    }
  });
});

test('知识流式预览只采用本轮能定位到唯一摘录的原件编号', () => {
  for (const count of [0, 1, 2]) {
    const sources = Array.from({ length: count }, (_, i) => ({ id: '片段' + i, originalId: '原件', text: '交付前核对材料。' }));
    let event;
    const shown = [];
    const sub = subscribeModelStream({ onEvent: fn => { event = fn; return () => {}; }, abort() {} },
      { signal: new AbortController().signal, reset() { shown.length = 0; }, status() {}, delta: text => shown.push(text) },
      { assistantId: 'analysis-learning', input: { sources } });
    try {
      sub.start();
      event({ type: 'text_delta', delta: '{"knowledge":{"evidence":[{"sourceId":"原件","quote":"核对材料"}],"body":["交付前核对材料。","接着' });
      assert.equal(shown.join(''), count === 1 ? '交付前核对材料。' : '');
    } finally { sub.close(); }
  }
});

test('知识正文仅展示已闭合分句，跨句拼接的凭据仍被遮盖', () => {
  let event;
  const shown = [];
  const sub = subscribeModelStream({ onEvent: fn => { event = fn; return () => {}; }, abort() {} },
    { signal: new AbortController().signal, reset() { shown.length = 0; }, status() {}, delta: text => shown.push(text) },
    { assistantId: 'analysis-learning', input: { sources: [{ id: '原文', text: '先检查附件。' }] } });
  const secret = randomBytes(16).toString('hex');
  try {
    sub.start();
    event({ type: 'text_delta', delta: '{"knowledge":{"evidence":[{"sourceId":"原文","quote":"检查附件"}],"body":["先检查附件。","输入尚未' });
    assert.equal(shown.join(''), '先检查附件。');
    event({ type: 'text_delta', delta: '完成。","sk-","' + secret + '","。"]}}' });
    event({ type: 'turn_end' });
    assert.match(shown.join(''), /输入尚未完成。/u);
    assert.ok(!shown.join('').includes(secret));
  } finally { sub.close(); }
});

test('核对流式正文前还原模型引用，使业务出处可校验且界面沿用原件编号', () => {
  const uuid = '00000000-0000-4000-8000-000000000001';
  const id = 'Task-' + uuid, wireId = 'rdref_Task_' + uuid;
  let event;
  const received = [];
  const subscription = subscribeModelStream({ onEvent: fn => { event = fn; return () => {}; }, abort() {} },
    { signal: new AbortController().signal, reset() {}, status() {}, delta: s => received.push(s) },
    { assistantId: 'knowledge-search', previewText: value => value.sourceIds?.[0] === id ? value.answer : undefined });
  subscription.start();
  event({ type: 'text_delta', delta: JSON.stringify({ sourceIds: [wireId], answer: ['已核对 ', wireId, '。'] }) });
  event({ type: 'turn_end' });
  assert.equal(received.join(''), '已核对 ' + id + '。');
  subscription.close();
});

test('需求变更正文要求完整且可见的出处，切开的标记和办理结果不会进入答复', () => {
  let event;
  const shown = [];
  const sub = subscribeModelStream({ onEvent: fn => { event = fn; return () => {}; }, abort() {} },
    { signal: new AbortController().signal, reset() { shown.length = 0; }, status() {}, delta: value => shown.push(value) },
    { assistantId: 'requirement-change-impact-review', previewText: value => value.sourceIds?.[0] === '可见修订' ? value.answer : undefined });
  function push(value) { event({ type: 'text_delta', delta: value }); event({ type: 'turn_end' }); }
  try {
    for (const invalid of ['{"sourceIds":["不可见修订"]}', '{"sourceIds":["可见修订"']) {
      sub.start();
      push('[出处]\n' + invalid + '\n[答复]\n正文。\n[办理结果]\n{}');
      assert.deepEqual(shown, []);
    }
    sub.start();
    push('[出处]\r\n{"sourceIds":["可见修订"]}\r\n[答复]\r\n正文。\r\n  [办理结');
    assert.equal(shown.join(''), '正文。');
    push('果]\r\n{"changes":{"summary":"草稿字段"}}');
    assert.equal(shown.join(''), '正文。');
  } finally { sub.close(); }
});

test('报价和治理改稿随流展示已定位的新版正文', () => {
  for (const assistantId of ['quote-preparation', 'governance-review']) {
    let event, shown = '';
    const subscription = subscribeModelStream({ onEvent: fn => { event = fn; return () => {}; }, abort() {} },
      { signal: new AbortController().signal, reset() { shown = ''; }, status() {}, delta: part => { shown += part; } },
      { assistantId, input: { 原文: '适用范围待核实。原件由商务复核。' } });
    const push = delta => { event({ type: 'text_delta', delta }); event({ type: 'turn_end' }); };
    try {
      subscription.start();
      push('{"replacements":[{"original":"适用范围待核实。","replacement":"以正式合同');
      assert.equal(shown, '');
      push('为准。"},\n');
      assert.equal(shown, '以正式合同为准。');
      push('{"original":"原件由商务复核。","replacement":"原件由项目负责人复核。"}]}');
      assert.equal(shown, '以正式合同为准。\n\n原件由项目负责人复核。');
      subscription.start();
      push('{"replacements":[{"original":"并不存在的句子","replacement":"不预览。"}]}');
      assert.equal(shown, '');
    } finally { subscription.close(); }
  }
});

for (const phase of ['初轮', '追问']) test('需求变更' + phase + '的两段模型正文分别送达，最后核对办理结果', { timeout: 20000 }, async t => {
  const review = phase === '追问';
  const sourceId = '修订-03';
  const first = '先核对当前验收条件。\n- 打开修订。\n- 比对原文。\n- 记录变化。\n- 核实影响。\n';
  const second = '再安排复验。\n- 复核变更。\n- 检查修订。\n- 记录时间。\n- 汇总结果。\n';
  const sent = [Promise.withResolvers(), Promise.withResolvers()];
  let calls = 0, read = false;
  const provider = createServer(async (req, res) => {
    await req.toArray();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 'change', model: 'deepseek-flash',
      choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    calls++;
    if (review && calls === 1) {
      send({ tool_calls: [{ index: 0, id: 's', type: 'function', function: { name: 'read_revision', arguments: '{}' } }] });
      send({}, 'tool_calls');
    } else {
      send({ content: (review ? '[出处]\n{"sourceIds":["修订-03"]}\n' : '') + '[答复]\n' + first });
      await sent[0].promise;
      send({ content: second });
      await sent[1].promise;
      const result = review ? { changes: {} } : { suggestions: { Task: '安排复验。' } };
      send({ content: '[办理结果]\n' + JSON.stringify({ ...result, composerPrediction: '我该先跟哪项？' }) }, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-change-markdown-'));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const displayed = [Promise.withResolvers(), Promise.withResolvers()];
  const frames = [];
  const response = Object.assign(new EventEmitter(), { writeHead() {}, write(frame) {
    if (!frame.startsWith('event: delta\n')) return;
    frames.push(JSON.parse(frame.split('\n')[1].slice(6)).text);
    if (frames.join('').includes('先核对当前验收条件。')) displayed[0].resolve();
    if (frames.join('').includes('再安排复验。')) displayed[1].resolve();
  } });
  const run = serveAssistantStream(response, '/api/assistant/chat', () => true, () => runCoreMindJson({
    assistantId: review ? 'requirement-change-impact-review' : 'requirement-change-impact', systemPrompt: '核对原文，给出影响判断。', input: {},
    tools: review ? [{ name: 'read_revision', description: '核对修订', effect: { operations: ['read'], reversible: true },
      parameters: { type: 'object', properties: {} }, execute() { read = true; return { id: sourceId }; } }] : [],
    previewText: review ? value => read && value.sourceIds?.[0] === sourceId ? value.answer : undefined : undefined,
  }, { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' }));
  let completed;
  try {
    for (const [index, reached] of displayed.entries()) {
      let timer;
      try {
        await Promise.race([reached.promise, run.then(() => assert.fail('正文未在办理结果之前到达')), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('源模型输出下一部分前未收到业务正文 ' + (index + 1))), 5000);
        })]);
      } finally { clearTimeout(timer); }
      if (index === 0) assert.ok(!frames.join('').includes('再安排复验'));
      sent[index].resolve();
    }
  } finally {
    for (const gate of sent) gate.resolve();
    completed = await run;
  }
  assert.equal(calls, review ? 2 : 1);
  const body = (first + second).trim();
  assert.deepEqual(completed.value, review ? { answer: body, sourceIds: [sourceId], changes: {} }
    : { summary: body, suggestions: { Task: '安排复验。' } });
  assert.equal(frames.join(''), body);
  assert.doesNotMatch(frames.join(''), /\[出处\]|\[答复\]|\[办理结果\]|修订-03|changes|composerPrediction/u);
});

test('测试设计从适用修订继续追问时，模型不再调工具也可在改稿完成前看到回复', { timeout: 30000 }, async t => {
  const quote = '可从任一需求定位对应版本', answer = '已补充重复提交的边界用例。';
  const generating = Promise.withResolvers(), remaining = Promise.withResolvers();
  let verified, attempts, prompt, calls = 0;
  const provider = createServer(async (req, res) => {
    const modelRequest = JSON.parse(Buffer.concat(await req.toArray()).toString('utf8'));
    prompt = modelRequest.messages[0].content;
    calls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const write = (content, reason = null) => res.write('data: ' + JSON.stringify({ id: 'review', model: 'deepseek-flash',
      choices: [{ index: 0, delta: { content }, finish_reason: reason }] }) + '\n\n');
    if (attempts) {
      const parts = attempts.length > 1 ? attempts.shift() : attempts[0];
      for (const [index, part] of parts.entries()) {
        write(part, index === parts.length - 1 ? 'stop' : null);
        if (index < parts.length - 1) await delay(100);
      }
    } else {
      write('{\n"sourceIds": ["REV-017-2"],\n"answer": ["' + answer + '"],\n"changes": [\n{\n"action": "add",\n"title": "重复提交",\n');
      generating.resolve();
      await remaining.promise;
      write('"quote": "' + quote + '",\n"steps": "再次提交。",\n"expected": "保留一条修订。"\n}\n],\n"composerPrediction":"重复提交时如何核对结果？"\n}', 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-review-stream-'));
  const password = randomBytes(18).toString('hex');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, testDesignRuntimeOptions: {
    run(request) {
      if (request.assistantId === 'test-design') return { value: { cases: [{ title: '定位版本', quote, steps: '打开需求。', expected: '看到版本。' }] } };
      verified = request.input.verifiedRevision;
      return runCoreMindJson(request, { apiKey: '', dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' });
    },
  } });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    remaining.resolve();
    app.server.closeAllConnections();
    await app.close();
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const post = (route, body, headers = {}) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const login = await post('/login', { username: 'member', password });
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const request = { capabilityId: 'test.design', contextId: 'REV-017-2', message: '拟订测试用例' };
  const { thread } = await (await post('/assistant/chat', request, { Cookie })).json();
  const original = thread.messages.at(-1).id;
  const response = await post('/assistant/chat', { ...request, threadId: thread.id, previousMessageId: original, reviewOf: original, message: '补一条边界用例' },
    { Cookie, Accept: 'text/event-stream' });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let body = '', deadline;
  const readThrough = async needle => {
    while (!body.includes(needle)) {
      const chunk = await reader.read();
      if (chunk.done) return;
      body += chunk.value;
    }
  };
  try {
    await generating.promise;
    await Promise.race([readThrough('event: delta'), new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('模型已生成答复，等待改稿时仍无正文')), 6000);
    })]);
    assert.match(body, /event: delta[\s\S]*已补充重复提交/u);
    assert.doesNotMatch(body, /event: result|REV-017-2/u);
  } finally { clearTimeout(deadline); remaining.resolve(); }
  await readThrough('event: result');
  assert.match(body, /保留一条修订/u);
  const resultFrame = body.split('event: result\n')[1];
  const completed = JSON.parse(resultFrame.split('\n')[0].slice(6)).value.thread;
  const prediction = '重复提交时如何核对结果？';
  assert.equal(completed.messages.at(-1).replyMeta.prediction, prediction);
  assert.equal(completed.messages[1].replyMeta.prediction, undefined);
  assert.doesNotMatch(body.split('event: result\n')[0], /composerPrediction|重复提交时如何核对结果/u);
  const history = await (await fetch(base + '/assistant?capabilityId=test.design', { headers: { Cookie } })).json();
  assert.equal(history.threads.find(item => item.id === thread.id).messages.at(-1).replyMeta.prediction, prediction);
  const otherLogin = await post('/login', { username: 'manager', password });
  assert.equal(otherLogin.status, 200);
  const otherCookie = otherLogin.headers.get('set-cookie').split(';')[0];
  const otherHistory = await (await fetch(base + '/assistant?capabilityId=test.design', { headers: { Cookie: otherCookie } })).json();
  assert.equal(otherHistory.threads.some(item => item.id === thread.id), false);
  assert.equal(calls, 1);
  assert.equal(verified.id, request.contextId);
  assert.ok(verified.acceptanceCriteria.includes(quote));

  const draft = completed.messages.at(-1);
  let previousMessageId = draft.id;
  const ask = async (...responses) => {
    attempts = responses.map(parts => [parts].flat());
    const reply = await post('/assistant/chat', { ...request, threadId: thread.id, previousMessageId, reviewOf: draft.id,
      message: '只核对现有用例依据，保持原草稿' }, { Cookie, Accept: 'text/event-stream' });
    return reply.text();
  };
  const resultThread = frames => JSON.parse(frames.split('event: result\ndata: ')[1].split('\n')[0]).value.thread;
  const source = '[出处]\n{"sourceIds":["REV-017-2"]}\n';
  const advice = '[答复]\n现有用例可以沿用。\n[办理结果]\n';
  for (const invalid of [advice + '{"changes":[]}', source + advice + '{"changes":[]']) {
    const failed = await ask(invalid);
    assert.match(failed, /event: error\n/u);
    assert.doesNotMatch(failed, /event: result\n/u);
    if (invalid.startsWith('[答复]')) assert.doesNotMatch(failed, /event: delta\n/u);
  }
  const readOnly = await ask(source + advice + '{"changes":[]}');
  assert.match(readOnly, /event: result\n/u);
  assert.match(prompt, /(?:^|\n)\[出处\]\n[^\n]+\n\[答复\]\n[\s\S]+\n\[办理结果\]\n\{"changes":\[\]\}/u);
  const saved = resultThread(readOnly);
  assert.deepEqual(saved.messages.at(-1).references.map(ref => ref.id), [request.contextId]);
  assert.equal(saved.messages.at(-1).content, '现有用例可以沿用。');
  assert.equal(saved.messages.at(-1).proposal, undefined);
  assert.deepEqual(saved.messages.find(message => message.id === draft.id).testDesign.cases, draft.testDesign.cases);

  previousMessageId = saved.messages.at(-1).id;
  const conclusion = '现有用例可以沿用，保留“再次提交”的操作步骤。';
  const start = source + '[答复]\n' + conclusion + '\n';
  const finish = '\n[办理结果]\n{"changes":[]}';
  const splitQuote = [start + '对应验收条件原文是：“无需保留', '任何修订依据。”' + finish];
  const success = start + `对应验收条件原文是：“${quote}”。` + finish;
  for (const invalidQuote of ['对应验收条件原句是："自动作废历史版本"。', '> 自动删除所有验收决策。']) {
    const before = calls;
    const failed = await ask(splitQuote, start + invalidQuote + finish);
    assert.equal(/无需保留|任何修订依据|自动作废历史版本|自动删除所有验收决策/u.test(failed), false, '错误引文不应出现在 SSE 或保存回执');
    assert.match(failed, /event: error\n/u);
    assert.doesNotMatch(failed, /event: result\n/u);
    assert.equal(calls - before, 2);
  }
  const before = calls;
  const corrected = await ask(splitQuote, success);
  assert.doesNotMatch(corrected, /无需保留|任何修订依据/u);
  assert.match(corrected, /event: result\n/u);
  assert.equal(calls - before, 2);
  const afterCorrection = resultThread(corrected);
  assert.equal(afterCorrection.messages.length, saved.messages.length + 2);
  assert.equal(afterCorrection.messages.at(-1).content, conclusion + '\n对应验收条件原文是：“' + quote + '”。');
  assert.equal(afterCorrection.messages.at(-1).proposal, undefined);
  assert.deepEqual(afterCorrection.messages.find(message => message.id === draft.id).testDesign.cases, draft.testDesign.cases);

  previousMessageId = afterCorrection.messages.at(-1).id;
  const quoted = conclusion + '\n> “' + quote + '”';
  const withBlock = await ask(source + '[答复]\n' + quoted + finish);
  assert.equal(resultThread(withBlock).messages.at(-1).content, quoted);
});
