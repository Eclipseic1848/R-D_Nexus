import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';

test('普通项目汇报保留正文并忽略无关的日报入口', async () => {
  const id = 'work-report/workbench?date=2026-12-04';
  const reply = await answerWorkbench({ message: '按我惯用的格式汇总项目' }, {
    today: '2026-12-04', tools: [], visibleIds: new Set(), items: new Map(),
    links: new Map([[id, { id, route: id, label: '填写日报' }]]),
  }, { run: async () => ({ value: { reportIntent: 'none', message: '需求评审已完成。', linkIds: [id] } }) });
  assert.equal(reply.message, '需求评审已完成。');
  assert.deepEqual(reply.links, []);
});
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { createWorkbenchTools } from '../../server/workbench/workbench-tools.ts';
import { answerWorkbench as runWorkbench } from '../../server/workbench/workbench.ts';
import { memoryIntentFixture } from '../fixtures/memory-backend.mjs';

function answerWorkbench(input, context, options) {
  return runWorkbench(input, context, { ...options, intentRun: memoryIntentFixture });
}
import { composeWorkbenchDocument } from '../../server/workbench/workbench-document.mjs';

test('文稿规划只使用召回且适用的偏好，补齐生成器遗漏的栏目与条目', async () => {
  const preferences = ['演练稿第一节标题用「推演纪要」，每段分条列出。', '报价单使用「结算范围」作为标题。'];
  const input = { 问题: '主标题用「本次演练」，请按演练完成、复核待办两项事实成稿。', 对话: [] };
  const result = await composeWorkbenchDocument(input, { preferences, documentTitle: '本次演练', run: async request => {
    if (request.assistantId === 'workbench-document-layout') {
      assert.deepEqual(request.input.本人偏好, preferences);
      return { value: { uses: [true, false], title: null, headings: ['推演纪要'], list: 'bullets', listQuote: '每段分条' } };
    }
    assert.ok(!JSON.stringify(request.input).includes('结算范围'));
    const value = { title: '默认文稿', answer: '演练已完成。2.5 小时完成复核。' };
    assert.equal(request.previewText(value), '本次演练\n\n## 推演纪要\n\n- 演练已完成。\n- 2.5 小时完成复核。');
    return { value };
  } });
  assert.equal(result.message, '本次演练\n\n## 推演纪要\n\n- 演练已完成。\n- 2.5 小时完成复核。');
});

test('不相关的文稿偏好不会进入正文，规划不能自拟约定的栏目名', async () => {
  let plans = 0;
  const input = { 问题: '用已完成回归的事实写一句简报。', 对话: [] };
  const result = await composeWorkbenchDocument(input, { preferences: ['报销报告按凭证号排序。'], run: async request => {
    if (request.assistantId === 'workbench-document-layout') {
      plans++;
      return { value: { uses: [false], title: null, headings: plans === 1 ? ['无出处的名字'] : [], list: 'none' } };
    }
    assert.equal(JSON.stringify(request.input).includes('凭证号'), false);
    return { value: { answer: '已完成回归。' } };
  } });
  assert.equal(plans, 2);
  assert.equal(result.message, '已完成回归。');
});

test('交班材料同栏改名时合并两部分事实，下一份仍可沿用原栏目', async () => {
  const preferences = ['交班材料用「设备点验」作栏目名，正文分条。'];
  const value = { title: '班组交接', sections: [
    { heading: '交接核实', body: '上午更换量具。' },
    { heading: '设备点验', body: '下午复核量程。原表的设备点验字段保留。' },
    { heading: '交班人员', body: '晚班由周工签收。' },
  ] };
  const message = '这份交班材料的同一个栏目暂用「交接核实」，量具已更换，下午复核量程，晚班由周工签收。';
  const result = await composeWorkbenchDocument({ 问题: message }, { preferences, run: async request => {
    if (request.assistantId === 'workbench-document-layout') return { value: { uses: [true], title: null,
      headings: ['交接核实', '设备点验'], replacements: [{ from: '设备点验', to: '交接核实' }], list: 'bullets', listQuote: '分条' } };
    const preview = request.previewText(value);
    assert.ok(!preview.includes('## 设备点验'));
    return { value };
  } });
  assert.equal(result.message, '班组交接\n\n## 交接核实\n\n- 上午更换量具。\n- 下午复核量程。\n- 原表的设备点验字段保留。\n\n## 交班人员\n\n- 晚班由周工签收。');
  const next = await composeWorkbenchDocument({ 问题: '另写一份交班材料，仪表已校准。' }, { preferences, run: async request =>
    request.assistantId === 'workbench-document-layout' ? { value: { uses: [true], headings: ['设备点验'], list: 'bullets', listQuote: '分条' } }
      : { value: { answer: '仪表已校准。' } } });
  assert.equal(next.message, '## 设备点验\n\n- 仪表已校准。');
});

test('栏目改名须分别有个人偏好与当前指示作为依据', async () => {
  for (const wrong of [{ from: '其他记忆', to: '复核结论' }, { from: '检查结果', to: '模型自拟名称' }]) {
    let plans = 0;
    const result = await composeWorkbenchDocument({ 问题: '这一栏用「复核结论」，本次已复查。' }, {
      preferences: ['月检记录以「检查结果」为栏目名。'], run: async request => {
        if (request.assistantId === 'workbench-document-layout') return { value: { uses: [true], headings: ['复核结论'],
          replacements: [++plans === 1 ? wrong : { from: '检查结果', to: '复核结论' }], list: 'none' } };
        return { value: { answer: '本次已复查。' } };
      },
    });
    assert.equal(plans, 2);
    assert.equal(result.message, '## 复核结论\n\n本次已复查。');
  }
});

test('不同文种的栏目不能作为本轮改名依据', async () => {
  let plans = 0;
  const result = await composeWorkbenchDocument({ 问题: '写班组交班，这次同栏改叫「现场确认」。机房已封闭。' }, {
    preferences: ['班组交班用「当班交接」作为栏目。', '月度检定用「检定结论」作为栏目。'],
    run: async request => {
      if (request.assistantId === 'workbench-document-layout') return { value: { uses: [true, false], headings: ['现场确认'], list: 'none',
        replacements: [{ from: ++plans === 1 ? '检定结论' : '当班交接', to: '现场确认' }] } };
      assert.deepEqual(request.input.适用的个人偏好, ['班组交班用「当班交接」作为栏目。']);
      return { value: { answer: '机房已封闭。' } };
    },
  });
  assert.equal(plans, 2);
  assert.equal(result.message, '## 现场确认\n\n机房已封闭。');
});

test('工作台周报将每次规划的栏目标题与整篇主标题分别呈现', async () => {
  for (const heading of ['交付观察', '本期复核']) {
    const value = { title: '项目周报', answer: '本周围绕联调开展。', sections: [
      { heading, body: ['已完成接口', '联调。', '\n\n'] }, { heading: '下周工作', body: '安排回归测试。' },
    ] };
    const result = await composeWorkbenchDocument({ 问题: '根据已知进展撰写周报。', 对话: [] }, {
      run: async request => {
        assert.equal(request.previewText({ ...value, sections: [value.sections[0], { heading: '下周工作' }] }),
          '项目周报\n\n本周围绕联调开展。\n\n## ' + heading + '\n\n已完成接口联调。');
        return { value };
      },
    });
    assert.equal(result.message, '项目周报\n\n本周围绕联调开展。\n\n## ' + heading +
      '\n\n已完成接口联调。\n\n## 下周工作\n\n安排回归测试。');
  }
});

test('本轮指定主标题后，起草模型带回旧默认值时仍呈现当前标题', async () => {
  const value = { title: '旧主标题', sections: [{ heading: '当前进展', body: '接口联调完成。' }] };
  const result = await composeWorkbenchDocument({ 问题: '这份叫现场交接。' }, { documentTitle: '现场交接',
    run: async request => {
      assert.equal(request.input.本轮指定的主标题, '现场交接');
      assert.ok(request.previewText(value).startsWith('现场交接'));
      return { value };
    } });
  assert.equal(result.message, '现场交接\n\n## 当前进展\n\n接口联调完成。');
});

test('排版规划收到单独核对的主标题，仍沿用该文种的栏目', async () => {
  for (const [documentType, mainTitle, heading, answer] of [
    ['库房交班', '第三班交接', '缺件复核', '三件物料已重新点验。'],
    ['检定简报', '本批计量复核', '现场读数', '已登记两组现场读数。'],
  ]) {
    for (const documentTitle of [mainTitle, undefined]) {
      const input = { 问题: `写一份${documentType}。${documentTitle ? `整篇题目是「${documentTitle}」。` : ''}${answer}`, 对话: [] };
      const preferences = [`${documentType}用「${heading}」作为栏目名称。`];
      const result = await composeWorkbenchDocument(input, { documentTitle, preferences, run: async request => {
        if (request.assistantId === 'workbench-document-layout') {
          assert.equal(request.input.本轮指定的主标题, documentTitle);
          assert.equal(Object.hasOwn(request.input, '本轮指定的主标题'), Boolean(documentTitle));
          assert.equal(request.systemPrompt.includes('此主标题只命名整篇文稿'), Boolean(documentTitle));
          return { value: { uses: [true], headings: [heading], title: null, list: 'none' } };
        }
        assert.deepEqual(request.input.本轮写作排版.栏目顺序, [heading]);
        assert.equal(request.previewText({ answer }), [documentTitle, '## ' + heading, answer].filter(Boolean).join('\n\n'));
        return { value: { answer } };
      } });
      assert.equal(result.message, [documentTitle, '## ' + heading, answer].filter(Boolean).join('\n\n'));
    }
  }
});

test('工作台成稿的开篇标题和正文在预览与最终回复中保持分段', async () => {
  const input = { 问题: '请以按期交接为参考写份简报。', 对话: [] };
  const value = { title: '交接进度', answer: '设备今天按期交接。' };
  const result = await composeWorkbenchDocument(input, { run: async request => {
    assert.deepEqual(request.input, input);
    assert.equal(request.tools, undefined);
    assert.equal(request.previewText({ title: value.title }), undefined);
    assert.equal(request.previewText(value), '交接进度\n\n设备今天按期交接。');
    return { value };
  } });
  assert.equal(result.message, '交接进度\n\n设备今天按期交接。');
  assert.deepEqual(result.links, []);
});


test('真实 CoreMind 工具往返能区分两个任务并打开原件，风险编号、凭据脱敏和权限保持正确', async t => {
  const ids = ['Task-00000000-0000-4000-8000-000000000001', 'Task-00000000-0000-4000-8000-000000000002'];
  const riskId = 'Risk-f2ad235a-1973-4a4b-bdac-b7496319df32';
  const hiddenId = 'Task-e71151a3-6e62-40d3-911a-aa5096631486';
  const fakeKey = 'sk-' + 'x'.repeat(24);
  const records = [
    { id: ids[0], type: 'Task', data: { nameZh: '跟进 盘点周报原始回执', description: '确认补件时间。' } },
    { id: ids[1], type: 'Task', data: { nameZh: '盘点周报原始回执', description: '核对回执原文。' } },
    { id: riskId, type: 'Risk', data: { nameZh: '回执缺件', description: '凭据 ' + fakeKey } },
  ];
  const captured = [];
  let found = [], details = [], instructions;
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    instructions = messages.find(row => row.role === 'system').content;
    const content = messages.find(row => row.role === 'user').content;
    const input = JSON.parse(typeof content === 'string' ? content : content.map(part => part.text).join(''));
    captured.push(input);
    const call = (name, args, index) => ({ index, id: 'call-' + captured.length + '-' + index, type: 'function',
      function: { name, arguments: JSON.stringify(args) } });
    let calls = [];
    if (captured.length === 1) {
      calls = [call('search_business_records', { query: '回执' }, 0)];
    } else if (captured.length === 2) {
      found = JSON.parse(messages.filter(row => row.role === 'tool').at(-1).content).itemIds;
      calls = [...found, input.待查记录].map((id, i) => call('read_business_record', { id }, i));
    } else {
      details = messages.filter(row => row.role === 'tool').slice(1).map(row => JSON.parse(row.content));
    }
    const delta = calls.length ? { role: 'assistant', tool_calls: calls } : { role: 'assistant',
      content: JSON.stringify({ message: '已核对。', itemIds: found, linkIds: ['staffing-match/task/' + found[0]] }) };
    const frame = (part, reason) => 'data: ' + JSON.stringify({ id: 'workbench-ids', model: 'deepseek-flash',
      choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, calls.length ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(ready => provider.listen(0, '127.0.0.1', ready));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-workbench-ref-'));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const { tools } = createWorkbenchTools({ desk: { today: '2026-11-27', items: [], reminders: [] }, records });
  const { value } = await runCoreMindJson({ assistantId: 'workbench', systemPrompt: '查询回执相关记录后按编号读取出处。关注 ' + ids[0] + '。',
    input: { 上轮记录: ids[0], 待查记录: hiddenId, 治理出处: 'identity:import:' + ids[0],
      上轮原文: 'Task receipt\n' + ids[0] + '，核对回执。', 业务编码: 'CheckTask-' + ids[0].slice(5) }, tools },
  { dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: '' });
  assert.equal(captured.length, 3);
  assert.equal(new Set(found).size, 3);
  assert.equal(captured[0].上轮记录, found[0]);
  assert.ok(instructions.includes('关注 ' + found[0] + '。'));
  assert.equal(captured[0].治理出处, 'identity:import:' + found[0]);
  assert.equal(captured[0].上轮原文, 'Task receipt\n' + found[0] + '，核对回执。');
  assert.equal(captured[0].业务编码, 'CheckTask-' + ids[0].slice(5));
  assert.deepEqual(details.slice(0, 2).map(row => [row.record?.title, row.fields?.说明]),
    records.slice(0, 2).map(row => [row.data.nameZh, row.data.description]));
  assert.ok(details.slice(0, 2).every(row => row.record.actionLabel === '查看详情' && row.record.actionEnabled));
  assert.equal(details[2].record?.title, '回执缺件');
  assert.equal(details[2].fields?.说明, '凭据 [REDACTED]');
  assert.deepEqual(details[3], { found: false });
  assert.deepEqual(value.itemIds, [...ids, riskId]);
  assert.deepEqual(value.linkIds, ['staffing-match/task/' + ids[0]]);
});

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

test('日报办理步骤按当天可关联工作判断能否提交', async () => {
  const today = '2026-11-28', meetingDay = '2026-11-27';
  const meeting = { id: 'review-meeting', type: 'Activity', name: '缺陷复盘' };
  const { tools } = createWorkbenchTools({
    desk: { today, items: [], reminders: [] }, personId: 'tester',
    records: [{ id: meeting.id, type: meeting.type, data: { nameZh: meeting.name, participatedBy: ['tester'] } }],
    readReport: date => ({ date, person: { id: 'tester' }, candidates: date === meetingDay ? [meeting] : [],
      submitted: [], draft: { sourceText: '', rows: [] } }),
  });
  const report = tools.find(item => item.name === 'read_my_work_report');
  const empty = await report.execute({});
  assert.match(empty.steps.join(' '), /保存草稿/);
  assert.doesNotMatch(empty.steps.join(' '), /提交齐备条目/);
  assert.match(empty.arrangement, /主管.*工作安排.*再提交/);
  const available = await report.execute({ date: meetingDay });
  assert.equal(available.candidateCount, 1);
  assert.match(available.steps.join(' '), /提交齐备条目/);
  assert.equal(available.arrangement, undefined);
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
  const reply = await answerWorkbench({ message: question }, { ...context, today, visibleIds: new Set() }, { run: async ({ input, tools, systemPrompt }) => {
    turns++;
    assert.equal(input.问题, question);
    if (!input.上次回答) {
      const tool = tools.find(item => item.name === 'read_my_work_report');
      await tool.execute({ date: earlier });
      const result = await tool.execute({ date: today });
      assert.doesNotMatch(result.steps.join(' '), /带入/);
      assert.match(systemPrompt, /拟稿[^\n]*成稿自动追加到所选日期的「工作原文」/);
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
  assert.equal(consultation.links[0].label, '填写 ' + today + ' 日报');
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
