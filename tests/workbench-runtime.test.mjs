import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { runCoreMindJson } from '../server/coremind-runtime.mjs';
import { createWorkbenchTools } from '../server/workbench-tools.ts';
import { answerWorkbench } from '../server/workbench.ts';

test('工作台按本轮工具读到的具名任务补全出处，区分嵌套标题、重名和历史', async () => {
  const short = '盘点周报原始回执', long = '跟进 盘点周报原始回执';
  const records = [
    ['short', short], ['long', long], ['same1', '核验周报'], ['same2', '核验周报'],
    ['old', '上周排期核对'], ['explicit', '整理月报（v2.0）'],
  ].map(([id, nameZh]) => ({ id, type: 'Task', data: { nameZh } }));
  const today = '2026-11-27';
  async function ask(message, itemIds = []) {
    const context = createWorkbenchTools({ desk: { today, items: [], reminders: [] }, records });
    const reply = await answerWorkbench({ message: '请给我上述任务的出处。', history: [
      { role: 'assistant', message: '上周排期核对', itemIds: ['old'] },
    ] }, { ...context, today, visibleIds: new Set(records.map(row => row.id)) }, { run: async ({ tools }) => {
      const read = tools.find(tool => tool.name === 'read_business_record');
      for (const { id } of records.filter(row => row.id !== 'old')) await read.execute({ id }, { callId: id });
      return { value: { message, itemIds } };
    } });
    assert.deepEqual(reply.items.map(item => item.id), reply.itemIds);
    return reply.itemIds;
  }
  assert.deepEqual(await ask('先看「' + long + '」。'), ['long']);
  assert.deepEqual(await ask('先核对「' + short + '」，再办「' + long + '」。'), ['short', 'long']);
  assert.deepEqual(await ask('核对「跟进盘点周报原始回执」。'), ['long']);
  assert.deepEqual(await ask('查看核验周报和上周排期核对。'), []);
  assert.deepEqual(await ask('查看核验周报及「' + long + '」。', ['explicit', 'same2', 'old']), ['explicit', 'same2', 'long']);
  assert.deepEqual(await ask('整理月报（v2.0）和「' + long + '」。', ['long']), ['long', 'explicit']);
});

test('问策跨模块查询能核对超过八条记录后，再给出业务答复', async t => {
  let turns = 0;
  let reads = 0;
  const provider = createServer(async (req, res) => {
    for await (const _chunk of req) { /* 等请求体接收完成。 */ }
    const count = ++turns;
    const tool = count <= 9;
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'record-call-' + count, type: 'function',
      function: { name: 'read_center_record', arguments: JSON.stringify({ id: count }) } }] }
      : { role: 'assistant', content: JSON.stringify({ message: '已对照九条记录。', referenceIds: [] }) };
    const frame = (part, reason) => 'data: ' + JSON.stringify({ id: 'wence-test', model: 'deepseek-flash',
      choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(ready => provider.listen(0, '127.0.0.1', ready));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-wence-budget-'));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const result = await runCoreMindJson({ assistantId: 'wence', sessionId: undefined,
    systemPrompt: '按要求调用工具，返回完整 JSON 对象。', input: { 问题: '请逐条核对九条记录' },
    tools: [{ name: 'read_center_record', description: '读取业务记录',
      parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
      effect: { operations: ['read'], reversible: true }, execute: ({ id }) => { reads++; return { id }; } }],
  }, { dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: '' });
  assert.equal(reads, 9);
  assert.equal(result.value.message, '已对照九条记录。');
});

test('工作台无待办时也通过 CoreMind 调用日报工具，再按前文改写草稿', async t => {
  const requests = [];
  const draft = '已复核两份巡检记录，工时待核对。';
  const revised = '复核两份巡检记录。';
  const reportRoute = 'work-report/workbench?date=2026-11-26';
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const first = requests.length === 1;
    const result = requests.length === 2 ? { message: draft, reportIntent: 'consult', linkIds: [reportRoute] }
      : { message: revised, reportIntent: 'draft', reportDraft: revised, reportDate: null, reportSupplement: null };
    const delta = first ? { role: 'assistant', tool_calls: [{ index: 0, id: 'report-call', type: 'function',
      function: { name: 'read_my_work_report', arguments: '{}' } }] } : { role: 'assistant', content: JSON.stringify(result) };
    const frame = (part, reason) => 'data: ' + JSON.stringify({ id: 'workbench-test', model: 'deepseek-flash',
      choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, first ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(ready => provider.listen(0, '127.0.0.1', ready));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-workbench-runtime-'));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    assert.equal(dirname(dataRoot), resolve(tmpdir()));
    assert.match(basename(dataRoot), /^rd-workbench-runtime-/u);
    await rm(dataRoot, { recursive: true, force: true });
  });
  const desk = { today: '2026-11-26', items: [], reminders: [] };
  const reads = [];
  function ask(input) {
    const context = createWorkbenchTools({ desk, records: [], personId: 'member', readReport: date => {
      reads.push(date);
      return { date, person: { id: 'member' }, candidates: [], submitted: [],
        draft: { sourceText: '今天我复核了两份巡检记录', rows: [] } };
    } });
    return answerWorkbench(input, { ...context, today: desk.today, visibleIds: new Set() }, {
      run: request => runCoreMindJson(request, { dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: '' }),
    });
  }
  const question = '我怎么写工作日报？';
  const first = await ask({ message: question });
  assert.deepEqual(reads, [desk.today]);
  assert.equal(first.message, draft);
  assert.deepEqual(first.links.map(link => link.route), [reportRoute]);
  const toolMessage = requests[1].messages.find(message => message.role === 'tool');
  assert.match(JSON.stringify(toolMessage.content), /今天我复核了两份巡检记录/u);
  const second = await ask({ message: '只保留已完成的事情，简短一点', history: [
    { role: 'user', message: question }, { role: 'assistant', message: first.message, linkIds: [reportRoute] },
  ] });
  assert.equal(second.message, revised);
  assert.deepEqual(reads, [desk.today, desk.today]);
  assert.deepEqual(second.links[0].reportDraft, { date: desk.today, text: revised });
  assert.match(JSON.stringify(requests[2].messages.at(-1).content), /已复核两份巡检记录，工时待核对/u);
  assert.equal(requests.length, 3);
});

test('修改日报从本人重新核对历史日期，改写到其他日期时重新查新日期，隐藏和无效入口不授权', async () => {
  const today = '2026-11-26', past = '2026-11-24';
  const text = '参加工作填报流程培训，完成一次实操填报，用时半小时。';
  const question = '把最后的结果写成「完成一次实操填报」，保留培训和半小时，不要增加工作内容。';
  const route = 'work-report/workbench?date=';
  const ask = async ({ historyDate = past, reportDate = null, person = 'me' } = {}) => {
    const reads = [];
    const tools = createWorkbenchTools({ desk: { today, items: [], reminders: [] }, records: [], personId: 'me', readReport: date => {
      reads.push(date);
      return { date, person: { id: person }, candidates: [], submitted: [], draft: { sourceText: '', rows: [] } };
    } });
    const reply = await answerWorkbench({ message: question, history: [
      { role: 'user', message: '参加了工作填报流程培训和实操，用了半小时。' },
      { role: 'assistant', message: '参加工作填报流程培训并实操半小时。', linkIds: [route + historyDate] },
    ] }, { ...tools, today, visibleIds: new Set() }, { run: async ({ input }) => ({ value: input.上次回答
      ? { reportIntent: 'consult', message: '请从本人工作填报查看可用日期。', linkIds: [] }
      : { reportIntent: 'draft', reportDate, reportDraft: text, reportSupplement: null, message: '成稿（30字）：' + text } }) });
    return { reads, reply };
  };
  const result = await ask();
  assert.deepEqual(result.reads, [past]);
  assert.equal(result.reply.message, text);
  assert.deepEqual(result.reply.links[0].reportDraft, { date: past, text });
  const changed = await ask({ reportDate: today });
  assert.deepEqual(changed.reads, [today]);
  assert.equal(changed.reply.links[0].reportDraft.date, today);
  const denied = await ask({ person: 'another' });
  assert.deepEqual(denied.reads, [past]);
  assert.equal(denied.reply.links.length, 0);
  const invalid = await ask({ historyDate: past + '&person=another' });
  assert.deepEqual(invalid.reads, []);
  assert.equal(invalid.reply.links.length, 0);
});

test('从本人实际工时修复漏字段的日报答复，只在已核对的成稿日期提供带入按钮', async () => {
  const today = '2026-11-26', earlier = '2026-11-25';
  const question = '我今天核对了两份巡检工单，用了半小时。只写这句事实，给我一份不超过 32 字、能直接带入的日报；怎么把它放进草稿？';
  const text = '核对两份巡检工单，用时半小时。';
  const desk = { today, items: [], reminders: [] };
  const context = createWorkbenchTools({ desk, records: [], personId: 'member', readReport: date => ({
    date, person: { id: 'member' }, candidates: [], submitted: [], draft: { sourceText: '', rows: [] },
  }) });
  let turns = 0;
  const reply = await answerWorkbench({ message: question }, { ...context, today, visibleIds: new Set() }, { run: async ({ input, tools }) => {
    turns++;
    assert.equal(input.问题, question);
    if (!input.上次回答) {
      const tool = tools.find(item => item.name === 'read_my_work_report');
      await tool.execute({ date: earlier });
      const result = await tool.execute({ date: today });
      assert.match(result.steps.join(' '), /成稿自动追加到所选日期的「工作原文」/);
      return { value: { message: text + '进入填报页后点击带入。', linkIds: result.linkIds } };
    }
    assert.equal(input.本轮已核对的日报入口.length, 2);
    return { value: { message: text + '请进入 work-report/workbench?date=' + today + '，在日报页点击「带入」。', reportIntent: 'draft', reportDate: today, reportDraft: text, reportSupplement: null,
      linkIds: ['work-report/workbench?date=' + earlier] } };
  } });
  assert.equal(turns, 2);
  assert.equal(reply.message, text);
  assert.deepEqual(reply.links.map(link => link.reportDraft), [undefined, { date: today, text }]);
  assert.equal(reply.links.at(-1).label, '带入 ' + today + ' 日报草稿');
  const consultation = await answerWorkbench({ message: '现有草稿怎样打开？' }, { ...context, today, visibleIds: new Set() }, {
    run: async () => ({ value: { message: '打开当天日报。', reportIntent: 'consult', linkIds: ['work-report/workbench?date=' + today] } }),
  });
  assert.equal(consultation.links[0].reportDraft, undefined);
  assert.equal(consultation.message, '打开当天日报。');
});

test('首次同时起草日报和核对培训工时时，漏答的统计按本人已提交记录补齐', async () => {
  const today = '2026-11-26';
  const message = '我今天参加了工作填报流程培训，完成一次实操，用了半小时。请写成不超过32字的一句日报，怎样带到今天草稿？另外，帮我查一下今天已提交了几笔培训工时、合计多少？';
  const text = '参加工作填报流程培训并完成一次实操，用时半小时。';
  const logs = [
    { id: 'training', name: '填报培训', description: '培训实操', hours: 0.5, owner: 'me' },
    { id: 'meeting', name: '项目周会', description: '项目周会', hours: 1, owner: 'me' },
    { id: 'other', name: '填报培训', description: '另一人参加培训', hours: 2, owner: 'colleague' },
  ];
  const records = logs.map(log => ({ id: log.id, type: 'WorkLog', data: { nameZh: log.name, workAssignee: log.owner } }));
  const tools = createWorkbenchTools({ desk: { today, items: [], reminders: [] }, records, personId: 'me',
    readReport: date => ({ date, person: { id: 'me' }, candidates: [], submitted: logs, draft: { sourceText: '', rows: [] } }) });
  let calls = 0;
  const reply = await answerWorkbench({ message }, { ...tools, today, visibleIds: new Set(records.map(record => record.id)) }, {
    run: async ({ input, tools }) => {
      calls++;
      assert.equal(input.问题, message);
      if (calls === 1) {
        const report = await tools.find(tool => tool.name === 'read_my_work_report').execute({});
        return { value: { reportIntent: 'draft', reportDate: today, reportDraft: text, itemIds: ['training'], linkIds: report.linkIds } };
      }
      assert.equal(input.已确定的日报成稿, text);
      assert.deepEqual(input.本人日报.submitted.map(row => row.id), ['training', 'meeting']);
      const training = input.本人日报.submitted.filter(row => row.name.includes('培训'));
      const hours = training.reduce((sum, row) => sum + row.hours, 0);
      return { value: { reportDraft: '另起草的一句话', message: '进入日报页后点击带入。',
        reportSupplement: '已提交' + training.length + '笔培训工时，合计' + hours + '人时。', itemIds: ['training', 'other'] } };
    },
  });
  assert.equal(calls, 2);
  assert.equal(reply.message, text);
  assert.equal(reply.reportSupplement, '已提交1笔培训工时，合计0.5人时。');
  assert.deepEqual(reply.links[0].reportDraft, { date: today, text });
  assert.deepEqual(reply.itemIds, ['training']);
});
