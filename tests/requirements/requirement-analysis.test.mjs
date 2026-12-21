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
import { modelParseAudit, runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { restoreModelText, subscribeModelStream } from '../../server/assistants/model-stream.mjs';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';
import { createAnalysisWorkspace } from '../../server/requirements/analysis-workspace.mjs';
import { chooseTurnSkills } from '../../server/skills/skill-selection.mjs';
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
  const materials = [
    { id: 'historical-work', materialId: 'workbook-a', sourceName: '历史工时.xlsx', locator: '工作表「管线项目」第 4 行', text: '单类管线照片的同范围历史开发工时为 24 小时。' },
    { id: 'acceptance-row', materialId: 'workbook-a', sourceName: '历史工时.xlsx', locator: '工作表「管线项目」第 5 行', text: '验收时检查导出结果。' },
    { id: 'separate-sheet', materialId: 'workbook-a', sourceName: '历史工时.xlsx', locator: '工作表「成本」第 4 行', text: '成本核算另走报批。' },
    { id: 'another-file', materialId: 'workbook-b', sourceName: '历史工时.xlsx', locator: '工作表「管线项目」第 4 行', text: '同名文件采用不同的范围。' },
  ];
  const previousAnalysis = { requirements: [{ id: 'scope-id', title: '标注功能' }] };
  const run = async ({ input, systemPrompt, tools }) => {
    assert.match(systemPrompt, /sourcedFrom/);
    assert.equal(input.sources.length, 6);
    assert.equal(input.turns[1].content, '一期覆盖哪些图片？');
    assert.equal(input.previousAnalysis.requirements[0].id, 'scope-id');
    assert.equal(tools[0].name, 'read_requirement_sources');
    assert.equal((await tools[0].execute({ sourceId: 'historical-work' })).locator, '工作表「管线项目」第 4 行');
    assert.deepEqual(await tools[0].execute({ sourceId: 'unknown-source' }), { found: false });
    assert.deepEqual((await tools[0].execute({})).find(source => source.id === 'historical-work'), {
      id: 'historical-work', materialId: 'workbook-a', sourceName: '历史工时.xlsx', locator: '工作表「管线项目」第 4 行',
    });
    assert.deepEqual(await tools[0].execute({ materialId: 'workbook-a', locatorPrefix: '工作表「管线项目」' }), {
      passages: materials.slice(0, 2),
    });
    assert.deepEqual(await tools[0].execute({ materialId: 'unknown-file' }), { found: false });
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
  assert.equal(item.evidence[1].locator, '工作表「管线项目」第 4 行');
});

test('评估卡片按附件物理行定位，换行、长行、空白及重开不改变引文', async t => {
  const user = { id: 'reader' };
  const store = openStore(':memory:', undefined, 'requirement-fixture-password', { username: user.id, name: '经办人' });
  t.after(() => store.close());
  const workspace = createAnalysisWorkspace(store, { retrieve: () => ({ skills: [], knowledge: [] }) });
  const text = ['同'.repeat(1810), '采购目录', '分批交付', '', '须提交  质检报告', '附录', ''].join('\r\n');
  const quotes = ['须提交 质检报告', '分批交付 须提交 质检报告'];
  const row = await workspace.chat(user, { message: '核对数据交付条件', materials: [
    { name: '验收说明.txt', content: Buffer.from(text, 'utf8').toString('base64') },
  ] }, { run: async ({ input }) => {
    const source = input.sources.find(s => s.sourceName === '验收说明.txt');
    return completion([{ title: '数据交付', evidence: quotes.map(quote => ({
      sourceId: source.id, quote, fields: ['scope'],
    })) }]);
  } });
  const refs = thread => thread.analysis.requirements[0].evidence;
  const expected = ['第 5 行', '第 3–5 行'];
  assert.deepEqual(refs(row).map(r => r.locator), expected);
  assert.deepEqual(refs(row).map(r => r.quote), quotes);
  assert.match(row.messages.at(-1).copyText, /验收说明.txt · 第 5 行/u);
  const stored = store.thread(user.id, row.id);
  assert.deepEqual(refs(stored), refs(row));
  // 旧会话仅存片段区间，展示时校准，不回写当时的记录。
  for (const ref of refs(stored)) ref.locator = stored.materials[0].excerpts[0].location;
  store.saveThread(user.id, stored);
  assert.deepEqual(refs(workspace.thread(user, row.id)), refs(row));
  assert.deepEqual(refs(store.thread(user.id, row.id)), refs(stored));

  // 旧解析在长行中插入换行，又裁掉了文件末尾的空行，行数相等也不能精确定位。
  const [material] = stored.materials;
  const [part] = material.excerpts;
  stored.materials = [{ id: material.id, name: material.name, excerpts: [{
    id: part.id, location: '第 1–3 行', text: '甲'.repeat(1800) + '\n甲甲\n须提交 质检报告',
  }] }];
  stored.analysis.requirements[0].evidence = [{ ...refs(stored)[0], locator: '第 1–3 行' }];
  store.saveThread(user.id, stored);
  assert.equal(refs(workspace.thread(user, row.id))[0].locator, '第 1–3 行');
});

test('重复引文、非文本位置和不完整片段保留来源位置，不猜行号', async () => {
  const quote = '出具合格证';
  const materials = ['第 9–11 行', '第 2 页', '第 12–17 行'].map((locator, i) => ({
    id: 'part' + i, sourceName: '材料' + i, materialId: 'file' + i, locator,
    text: i ? '目录\n出具合格证' : '出具合格证\n复核\n出具合格证',
  }));
  const evidence = materials.map(({ id }) => ({ sourceId: id, quote, fields: ['scope'] }));
  const result = await analyzeRequirement({ messages: [{ role: 'user', id: 'u', content: '核对证件' }], materials },
    { run: async () => completion([{ title: '合格证', evidence }]) });
  assert.deepEqual(result.analysis.requirements[0].evidence.map(r => r.locator), materials.map(m => m.locator));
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

test('附件核对可以只保存答复，沿用含人工字段的原评估', async t => {
  const user = { id: 'reader' };
  const store = openStore(':memory:', undefined, 'requirement-fixture-password', { username: user.id, name: '经办人' });
  t.after(() => store.close());
  const policy = { id: 'policy', recordId: 'published-policy', sourceName: '验收记录规则', version: 1, locator: '第一条', text: '保留原件出处。' };
  let knowledge = [policy];
  const workspace = createAnalysisWorkspace(store, { retrieve: () => ({ skills: [], knowledge }) }, undefined,
    thread => thread.knowledgeDependencies || []);
  const reply = '工作表第 5 行的计划和实际为同一天。';
  const readOnly = { value: { reply, analysis: null } };
  await assert.rejects(workspace.chat(user, { message: '分析一期范围。' }, { run: async () => readOnly }), { status: 502 });
  const first = await workspace.chat(user, { message: '第一期只做凭证核对。' }, {
    run: async () => completion([{ title: '凭证核对', acceptanceCriteria: policy.text,
      evidence: [{ sourceId: policy.id, quote: policy.text, fields: ['acceptanceCriteria'] }] }]),
  });
  assert.equal(first.reuse.knowledge[0].id, policy.id);
  knowledge = [];
  const original = store.thread(user.id, first.id);
  const draft = { ...original.analysis, requirements: original.analysis.requirements.map(item => ({
    ...item, estimateBasis: '经办人按原件确认的口径', editedFields: ['estimateBasis'],
  })) };
  store.saveThread(user.id, { ...original, analysis: draft });
  const input = { threadId: first.id, message: '沿用原评估，只核对附件日期。', materials: [
    { name: '核对原件.txt', content: Buffer.from('计划和实际均为11月21日。', 'utf8').toString('base64') },
  ] };
  const row = await workspace.chat(user, input, { run: async request => {
    assert.match(request.systemPrompt, /"analysis":null/u);
    const uploaded = request.input.sources.find(source => source.sourceName === '核对原件.txt');
    assert.equal((await request.tools[0].execute({ materialId: uploaded.materialId })).passages[0].text, '计划和实际均为11月21日。');
    return readOnly;
  } });
  assert.deepEqual(row.analysis, draft);
  assert.deepEqual(row.reuse.knowledge, []);
  assert.ok(row.knowledgeDependencies.includes(policy.recordId));
  assert.equal(row.messages.at(-1).copyText, reply);
  assert.equal(row.materials.length, 1);
  assert.equal(Buffer.from(workspace.material(user, first.id, row.materials[0].id).content).toString('utf8'), '计划和实际均为11月21日。');
  const workAdvice = { threadId: first.id, message: '沿用原评估。请只根据本次需求分析里的原始需求和台账，把 XJ-007 的办理拆成可独立交付的实施任务建议。每项写前置、实际业务岗位、交付物、验法和原文位置。本轮只出工作建议。' };
  const taskParts = ['前置为已派单。', '处理人交付风道清理记录，复核人按台账第 11 行核对。'];
  const omitted = async () => ({ value: restoreModelText({ reply: taskParts, composerPrediction: '换一张工单呢？' }, ['reply'], 'requirement-analysis') });
  const advised = await workspace.chat(user, workAdvice, { run: omitted });
  assert.deepEqual(advised.analysis, draft);
  assert.equal(advised.messages.at(-1).copyText, taskParts.join(''));
  assert.equal(store.thread(user.id, first.id).messages.at(-1).copyText, taskParts.join(''));
  await assert.rejects(workspace.chat(user, { ...workAdvice,
    message: '沿用原评估。把验收条件改为登记复核人，本轮只出工作建议。',
  }, { run: omitted }), { status: 502 });
  await assert.rejects(workspace.chat(user, workAdvice, {
    run: async () => ({ value: { reply, analysis: {} } }),
  }), { status: 502 });
  await assert.rejects(workspace.chat(user, { message: workAdvice.message }, { run: omitted }), { status: 502 });
  const amended = await workspace.chat(user, { threadId: first.id, message: '验收再补一项：记录复核人。' }, {
    run: async () => completion([{ id: draft.requirements[0].id, title: '凭证核对', acceptanceCriteria: '保留原件出处并记录复核人。' }]),
  });
  assert.equal(amended.analysis.requirements[0].id, draft.requirements[0].id);
  assert.equal(amended.analysis.requirements[0].acceptanceCriteria, '保留原件出处并记录复核人。');
});

test('关单分组的标题和总数来自同一份原件明细', async () => {
  const materials = [
    'A: 工单号 ｜ C: 计划关单日 ｜ D: 实际关单日',
    'A: XJ-001 ｜ C: 2026-11-21 ｜ D: 2026-11-20',
    'A: XJ-002 ｜ C: 2026-11-21 ｜ D: 2026-11-21',
    'A: XJ-003 ｜ C: 2026-11-21 ｜ D: 2026-11-23',
    'A: XJ-004 ｜ C: 2026-11-21',
  ].map((text, index) => ({ id: String(index), materialId: 'workbook', sourceName: '关单台账.xlsx',
    locator: `工作表「工单明细」第 ${index + (index > 1 ? 5 : 4)} 行`, text }));
  materials.push({ ...materials[0], id: 'totals-heading', locator: '工作表「工单明细」第 10 行',
    text: 'A: 到期总数 ｜ B: 按时关单数 ｜ C: 按时关单率 ｜ D: 统计起始' });
  materials.push({ ...materials[0], id: 'totals', locator: '工作表「工单明细」第 11 行', text: 'A: 4 ｜ C: 0.5 ｜ D: 2026-11-21' });
  materials.push(...materials.slice(0, 5).map(row => ({ ...row, id: `other-${row.id}`, locator: row.locator.replace('工单明细', '对照表') })));
  const previousAnalysis = { requirements: [{ id: 'original', title: '巡检关单', evidence: [] }] };
  const input = { messages: [{ id: 'question', role: 'user', content: '沿用原评估。按工单明细的计划和实际日期列出提前、当天、逾期各组的工单号和数量，再给总数和按时数。' }], materials, previousAnalysis };
  const incorrect = { reply: '提前关单（9 张）', analysis: null };
  let verified;
  const run = async request => {
    const reading = await request.tools[0].execute({ materialId: 'workbook', locatorPrefix: '工作表「工单明细」', closeoutSummary: true });
    assert.equal(reading.passages.length, 7);
    verified = reading.closeoutSummary;
    const events = new EventEmitter();
    const deltas = [];
    const stream = { signal: new AbortController().signal, reset() {}, delta: text => deltas.push(text) };
    const preview = subscribeModelStream({ onEvent: listener => {
      events.on('model', listener);
      return () => events.off('model', listener);
    } }, stream, request);
    try {
      preview.start();
      events.emit('model', { type: 'text_delta', delta: '{"reply":["提前关单（9 张）"],' });
      assert.deepEqual(deltas, []);
      events.emit('model', { type: 'text_delta', delta: '"analysis":null}' });
      events.emit('model', { type: 'turn_end' });
      assert.equal(deltas.join(''), verified);
    } finally { preview.close(); }
    return { value: incorrect };
  };
  const first = await analyzeRequirement(input, { run });
  assert.equal(first.reply, verified);
  assert.equal(first.analysis, previousAnalysis);
  assert.match(first.reply, /提前关单（1 张）[^\n]*XJ-001[^\n]*第 5 行/u);
  assert.match(first.reply, /当天关单（1 张）[^\n]*XJ-002/u);
  assert.match(first.reply, /逾期关单（1 张）[^\n]*XJ-003/u);
  assert.match(first.reply, /待核对日期（1 张）[^\n]*XJ-004/u);
  assert.match(first.reply, /共 4 张，按时关单 2 张/u);
  materials[3] = { ...materials[3], text: 'A: XJ-003 ｜ C: 2026-11-21 ｜ D: 2026-11-20' };
  const second = await analyzeRequirement(input, { run });
  assert.match(second.reply, /提前关单（2 张）[^\n]*XJ-001[^\n]*XJ-003/u);
  assert.match(second.reply, /共 4 张，按时关单 3 张/u);
  const taskReply = '前置为派单记录。处理人提交凭证，交付设备编号和记录，复核人从工单明细核验。';
  for (const [content, includeSummary] of [
    ['沿用原评估。请只根据本次需求分析里的原始需求和台账，把 XJ-007 的办理拆成可独立交付的实施任务建议。每项写前置、实际业务岗位、交付物、验法和原文位置。本轮只出工作建议。', false],
    ['先汇总工单明细中提前、当天、逾期各组数量，再把 XJ-003 的办理拆成实施任务。', true],
    ['不用汇总提前、当天、逾期的总数，请回查 XJ-003 的日期。', false],
  ]) {
    let expectedReply;
    const result = await analyzeRequirement({ ...input, messages: [...input.messages, { id: 'follow-up', role: 'user', content }] }, { run: async request => {
      const reading = await request.tools[0].execute({ materialId: 'workbook', locatorPrefix: '工作表「工单明细」', closeoutSummary: true });
      assert.equal(reading.passages.length, 7);
      if (includeSummary) assert.match(reading.closeoutSummary, /共 4 张，按时关单 3 张/u);
      else assert.equal(reading.closeoutSummary, undefined);
      expectedReply = includeSummary ? `${reading.closeoutSummary}\n\n${taskReply}` : taskReply;
      const value = { reply: expectedReply, analysis: null };
      assert.equal(request.previewText(value), expectedReply);
      return { value };
    } });
    assert.equal(result.reply, expectedReply);
    assert.equal(result.analysis, previousAnalysis);
  }
  await analyzeRequirement(input, { run: async request => {
    const reading = await request.tools[0].execute({ materialId: 'workbook', locatorPrefix: '工作表「工单明细」第 ', closeoutSummary: true });
    assert.equal(reading.closeoutSummary, undefined);
    const otherSheet = await request.tools[0].execute({ materialId: 'workbook', locatorPrefix: '工作表「对照表」', closeoutSummary: true });
    assert.equal(otherSheet.closeoutSummary, undefined);
    return { value: incorrect };
  } });
  materials[0] = { ...materials[0], materialTruncated: true };
  const incomplete = await analyzeRequirement(input, { run: async request => {
    const actual = await request.tools[0].execute({ materialId: 'workbook', locatorPrefix: '工作表「工单明细」', closeoutSummary: true });
    assert.match(actual.closeoutSummary, /只读到部分原文，无法核对全表总数/u);
    return { value: { reply: '共 100 张，按时关单 100 张。', analysis: null } };
  } });
  assert.match(incomplete.reply, /只读到部分原文，无法核对全表总数/u);
  assert.doesNotMatch(incomplete.reply, /100/u);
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

test('自动选用排除无关方法，旧会话重新判断，分类只计用量', async t => {
  const user = { id: 'manager' };
  const store = openStore(':memory:', undefined, 'skill-selection-test', { username: user.id, name: '经办人' });
  t.after(() => store.close());
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-demand-skills-'));
  t.after(async () => {
    assert.equal(dirname(resolve(dataRoot)), resolve(tmpdir()));
    assert.match(basename(dataRoot), /^rd-demand-skills-/u);
    await rm(dataRoot, { recursive: true, force: true });
  });
  let decisions = { selected: ['M2'] }, questionToAsk = '';
  const provider = createServer((request, response) => {
    request.resume();
    const content = JSON.stringify({ ...decisions, question: questionToAsk, reply: '内部分类结果' });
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
  const center = async (actor, { assistantKey, skill, skillMode, query, history, materials, runtimeOptions, onQuestion }) => {
    assert.equal(assistantKey, 'analysis');
    if (skillMode === 'none') return [];
    const candidates = skillMode === 'manual' ? catalog.filter(row => row.id === Number(skill.split('/')[0])) : catalog;
    const decision = skillMode === 'manual' ? { ids: candidates.map(item => item.id) }
      : await chooseTurnSkills(candidates, { message: query, history, materials }, runtimeOptions);
    if (decision.question) onQuestion(decision.question, decision.runtime);
    return candidates.filter(item => decision.ids.includes(item.id)).reverse().map(item =>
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
    const thread = await workspace.chat(user, { message: question, materials: [
      { name: '备注说明.txt', content: Buffer.from('备注由填报人自行决定是否填写。', 'utf8').toString('base64') }] }, options);
    assert.equal(stream.measuredUsage()?.calls, 1);
    return thread;
  });
  assert.equal(checks[0].input.question, question);
  assert.match(checks[0].input.materials[0].text, /填报人/u);
  const uploaded = replies[0].input.sources.find(source => source.sourceName === '备注说明.txt');
  assert.equal(uploaded.materialId, first.materials[0].id);
  assert.deepEqual(checks[0].input.candidates, catalog.map(({ name, description }, i) => ({ ref: 'M' + (i + 1), name, description })));
  assert.doesNotMatch(output, /event: delta|内部分类结果/u);
  assert.equal(replies[0].preferredSkillId, undefined);
  assert.equal(first.selectedSkill, '');
  assert.deepEqual(first.messages.at(-1).skillLoads.map(skill => skill.id), ['skillhub-8-10']);
  store.saveThread(user.id, { ...store.thread(user.id, first.id), selectedSkill: selected });

  decisions = { uses: [true, true] };
  await workspace.chat(user, { threadId: first.id, message: '沿用上轮的工时要求，补查巡检工单尚未关单的原因。' }, options);
  assert.ok(checks[1].input.history.some(item => item.content === question));
  assert.deepEqual(replies[1].skills.map(item => item.id), ['skillhub-8-10', 'skillhub-7-10']);
  assert.equal(replies[1].preferredSkillId, undefined);
  decisions = { selected: [] };
  questionToAsk = '本轮要核对工单关单，还是编制工时填报规则？';
  const clarification = await workspace.chat(user, { threadId: first.id, message: '整理一下这两种业务' }, options);
  assert.equal(clarification.messages.at(-1).content, questionToAsk);
  assert.deepEqual(clarification.reuse.skills, []);
  assert.equal(replies.length, 2);
  decisions = { uses: [] };
  await withAssistantUsage(async () => {
    const continued = await workspace.chat(user, { threadId: first.id, message: '继续核对' }, options);
    assert.equal(currentAssistantUsage().measuredUsage().calls, 1);
    assert.ok(currentAssistantUsage().trace.some(step => step.details?.result?.includes('未选用办理方法')));
    assert.deepEqual(replies[2].skills, []);
    assert.deepEqual(continued.reuse.skills, []);
    assert.equal(continued.messages.at(-1).content, completion([]).value.reply);
    assert.deepEqual(store.thread(user.id, first.id).messages.slice(0, -2), clarification.messages);
  });
});

test('复盘知识保留原权限，尚未上架收藏的复盘方法不进入需求分析', async t => {
  const user = { id: 'manager' };
  const store = openStore(':memory:', undefined, 'native-method-policy', { username: user.id, name: '经办人' });
  t.after(() => store.close());
  const knowledge = { id: 'knowledge-1', sourceName: '已确认口径', text: '核对凭证后关单。', recordId: 'req-1' };
  const native = { id: 'native-method', name: '旧复盘方法', body: '不应自动注入的方法正文', recordId: 'req-2' };
  const workspace = createAnalysisWorkspace(store, { retrieve: () => ({ knowledge: [knowledge], skills: [native] }) });
  const result = await workspace.chat(user, { message: '核对工单的验收口径' }, { run: async request => {
    assert.deepEqual(request.skills, []);
    assert.ok(request.input.sources.some(source => source.id === knowledge.id));
    assert.ok(!JSON.stringify(request.input).includes(native.body));
    return { ...completion([]), runtime: { skillLoads: [] } };
  } });
  assert.deepEqual(result.knowledgeDependencies, ['req-1']);
  assert.deepEqual(result.reuse.skills, []);
});

test('CoreMind 保留工具结果和会话，并在本轮恢复不完整的 JSON', async t => {
  const skill = { id: 'scope-skill', name: '确认需求范围', description: '核对照片类型', version: 'v1', body: '先核对照片类型。' };
  const correctionSkill = { ...skill, id: 'evidence-skill', name: '核对原件出处' };
  const skillKey = method => 'approved-' + createHash('sha256').update(JSON.stringify(method), 'utf8').digest('hex').slice(0, 24);
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-coremind-test-'));
  const requests = [];
  let reads = 0;
  let exhaustBudget = false;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const block of request) chunks.push(block);
    const wire = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(wire);
    const step = requests.length;
    const call = exhaustBudget ? { name: 'read_fixture', arguments: '{}' }
      : step === 1 || step === 4 ? { name: 'load_skill', arguments: JSON.stringify({ id: skillKey(step === 1 ? skill : correctionSkill) }) }
      : step === 2 || step === 5 ? { name: 'read_fixture', arguments: '{}' } : null;
    const content = requests.length === 3 ? '{"reply":"继续分析","items":[{"id":"one"}}' : '{"reply":"继续分析"}';
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: exhaustBudget ? 'budget-' + step : 'call-' + call.name, type: 'function', function: call }] }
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
  exhaustBudget = true;
  await assert.rejects(runCoreMindJson({ ...request, sessionId: 'budget-test' }, options), error => {
    assert.equal(error.code, 'budget_exceeded');
    assert.deepEqual(error.runtime.budgetExceeded, { dimension: 'turns', limit: 6, actual: 7 });
    assert.match(modelParseAudit(error.runtime), /超过模型轮数预算（实际 7，上限 6）/u);
    return true;
  });
});

test('CoreMind 只在实际调用时读取收藏正文，撤销后的调用无正文、无成功回执', async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-personal-skill-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  let permitted = true, reads = 0, step = 0;
  const body = '内部方法正文：逐项核对设备凭证。';
  const skills = [{ id: 'skillhub-4-14', name: '凭证核对', version: '1.0.0', description: '核对凭证',
    async loadBody() {
      if (!permitted) throw Object.assign(new Error('这项方法的收藏已取消。'), { status: 409 });
      reads++;
      return body;
    } }];
  const wire = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    wire.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const load = step++ === 0;
    const delta = load ? { role: 'assistant', tool_calls: [{ index: 0, id: 'read', type: 'function',
      function: { name: 'load_personal_skill', arguments: JSON.stringify({ id: skills[0].id }) } }] }
      : { role: 'assistant', content: '{"reply":"已核对。"}' };
    const frame = (part, reason) => 'data: ' + JSON.stringify({ id: 'fixture', model: 'deepseek-flash',
      choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n';
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(frame(delta, null) + frame({}, load ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(listen => server.listen(0, '127.0.0.1', listen));
  t.after(() => new Promise(close => { server.closeAllConnections(); server.close(close); }));
  const options = { dataRoot, apiKey: '', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1' };
  const request = { assistantId: 'personal-method', systemPrompt: '如适用，核对凭证后返回 JSON。', input: {}, skills };
  const first = await runCoreMindJson(request, options);
  const receipt = { id: skills[0].id, name: skills[0].name, version: skills[0].version };
  assert.deepEqual(first.runtime.skillLoads, [receipt]);
  assert.equal(reads, 1);
  assert.ok(!JSON.stringify(wire[0]).includes(body));
  assert.ok(JSON.stringify(wire[1]).includes(body));
  permitted = false;
  step = 0;
  wire.length = 0;
  const next = await runCoreMindJson(request, options);
  assert.deepEqual(next.runtime.skillLoads, []);
  assert.equal(reads, 1);
  assert.ok(!JSON.stringify(wire).includes(body));
  assert.deepEqual(first.runtime.skillLoads, [receipt]);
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
