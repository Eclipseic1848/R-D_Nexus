import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { chatWithKnowledge } from '../../server/knowledge/knowledge-agent.mjs';
import { currentAssistantUsage, serveAssistantStream, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';

const record = { id: 'manual', type: 'KnowledgeItem', version: 1, data: { nameZh: '部署手册' } };
const file = { id: 'linux', recordId: record.id, name: 'Linux 备份说明.md', excerpts: Array.from({ length: 14 }, (_, i) =>
  ({ location: '第 ' + (i + 1) + ' 行', text: i === 12 ? '正式站备份保存在 /srv/rd-nexus/backups。' : '上线核对事项 ' + (i + 1) })) };
const question = '正式站更新前想先留个可恢复的副本，应该去哪里找备份？';
const invalid = { status: 'answered', answer: '备份在 /srv/rd-nexus/backups。', sourceIds: ['S1', 'S6', 'S9', 'S11', 'S13', 'S15'] };

function setup(run, canRead = () => true, source = file) {
  const saved = [], reads = [];
  const attachments = new Map([[source.id, { recordId: record.id, sha256: 'fixture-sha256' }]]);
  return { saved, reads, attachments, ask: (message = question, extra) => chatWithKnowledge({ message, ...extra }, { currentUser: () => ({ id: 'operator' }),
    store: { records: () => [record], thread: (_, id) => saved.findLast(item => item.id === id), transaction: fn => fn(),
      db: { prepare: () => ({ get: id => attachments.get(id) }) },
      saveThread: (_, thread) => saved.push(structuredClone(thread)), audit() {} }, canRead,
    readAttachments: async ids => { reads.push(ids); return ids.includes(record.id) ? [source] : []; }, run }) };
}

test('两份资料只有单方依据时保留原文，单份资料仍可直接核对两个位置', async () => {
  let preview, answer = '两个目录完全一致。';
  const { ask } = setup(async ({ tools, previewText }) => {
    const { passages } = await tools[1].execute({ recordId: record.id, fileId: file.id, offset: 12 });
    const value = { status: 'answered', answer, sourceIds: passages.map(part => part.id) };
    preview = previewText(value);
    return { value };
  });
  for (const message of ['请比较部署手册与交接说明中的备份目录是否一致？', '这两份手册都要求把备份放在哪里？']) {
    const reply = (await ask(message)).thread.messages.at(-1);
    assert.match(reply.content, /无法判断条款是否一致/u);
    assert.ok(reply.content.includes(file.excerpts[12].text));
    assert.equal(preview, reply.content);
  }
  answer = '手册第 13 行写明了目录，第 14 行仅列出核对事项。';
  const single = (await ask('部署手册中的第 13 和 14 行有冲突吗？')).thread.messages.at(-1);
  assert.equal(single.content, answer);
  assert.equal(preview, answer);
  assert.deepEqual(single.knowledgeCitations.map(part => part.location), ['第 13 行', '第 14 行']);
});

test('资料助手重新读取 PDF 原件时保留可点击页码', async () => {
  const source = { ...file, name: '提测清单.pdf', excerpts: [{ location: '第 2 页', text: '提交测试用例清单。' }] };
  const { ask } = setup(async ({ tools }) => {
    const { passages } = await tools.find(tool => tool.name === 'read_knowledge_source').execute({ recordId: record.id, fileId: source.id });
    return { value: { status: 'answered', answer: passages[0].excerpt, sourceIds: [passages[0].id] } };
  }, () => true, source);
  const frames = [];
  const response = Object.assign(new EventEmitter(), { writeHead() {}, write: frame => frames.push(frame) });
  await serveAssistantStream(response, '/api/assistant/chat', check => !check || check(), async () => {
    const { thread } = await ask('送测前要提交什么？');
    assert.equal(thread.messages.at(-1).knowledgeCitations[0].page, 2);
    const trace = currentAssistantUsage().trace;
    const read = trace.find(step => step.message === '已打开原件核对相关段落');
    assert.equal(read.details.source, '《提测清单.pdf》');
    assert.match(read.details.result, /读到 1 个段落.*第 2 页/u);
    assert.equal(trace.at(-1).details.source, '《提测清单.pdf》第 2 页');
    assert.match(trace.at(-1).details.result, /1 份知识记录中的 1 个片段/u);
    assert.doesNotMatch(JSON.stringify(trace), /提交测试用例清单|read_knowledge_source|本体|关系图/u);
  });
  assert.match(frames.join(''), /已打开原件核对相关段落/u);
  assert.doesNotMatch(frames.join(''), /提测清单|第 2 页|部署手册/u);
});

test('知识办理记录说明空查询和未匹配原件，只列本次可见的出处', async () => {
  const { ask } = setup(async ({ tools }) => {
    assert.deepEqual(await tools[0].execute({ query: '' }), { passages: [] });
    assert.deepEqual(await tools[1].execute({ recordId: '未授权原件标题' }), { found: false });
    await tools[0].execute({ query: '完全无匹配的虚构关键词' });
    return { value: { status: 'not_found', answer: '没有找到相关原文。', sourceIds: [] } };
  }, () => false);
  await withAssistantUsage(async () => {
    await ask();
    const trace = currentAssistantUsage().trace;
    const results = trace.map(step => step.details?.result);
    assert.ok(results.includes('检索词为空，本次未查询原文'));
    assert.ok(results.includes('在本次可查范围内没有找到对应原件'));
    assert.ok(results.includes('本次没有找到匹配的原文片段'));
    assert.ok(results.includes('本次未找到足以回答问题的原文'));
    assert.doesNotMatch(JSON.stringify(trace), /未授权原件标题|部署手册|Linux 备份说明/u);
  });
});

test('知识原件在办理中被换下时，请经办人重新查询', async () => {
  const { ask, saved, attachments } = setup(async ({ tools }) => {
    const { passages } = await tools.find(tool => tool.name === 'read_knowledge_source').execute({ recordId: record.id, fileId: file.id, offset: 8 });
    attachments.delete(file.id);
    return { value: { status: 'answered', answer: file.excerpts[12].text, sourceIds: [passages[4].id] } };
  });
  await assert.rejects(ask(), { status: 409 });
  assert.equal(saved.length, 0);
});

async function withKnowledgeProvider(t, respond) {
  const requests = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const delta = respond(requests.length);
    const frame = (part, reason) => 'data: ' + JSON.stringify({ id: 'kb', model: 'deepseek-flash', choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const root = await mkdtemp(join(tmpdir(), 'rd-knowledge-citations-'));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const { saved, ask } = setup(request => runCoreMindJson(request, { apiKey: '', dataRoot: root, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' }));
  return { requests, saved, ask };
}

function readSource(turn, index = 0) {
  return { index, id: 'read-' + turn + '-' + index, type: 'function', function: { name: 'read_knowledge_source',
    arguments: JSON.stringify({ recordId: record.id, fileId: file.id, offset: ((turn + index - 1) % 2) * 8 }) } };
}

test('知识检索连续并行读取达到工具调用上限后只按本轮原文收尾，保留引用和办理记录', async t => {
  const { requests, saved, ask } = await withKnowledgeProvider(t, i => i <= 5
    ? { role: 'assistant', tool_calls: [readSource(i), readSource(i, 1)] }
    : { role: 'assistant', content: JSON.stringify({ ...invalid, sourceIds: ['S13'] }) });
  const result = await ask();
  assert.equal(requests.length, 6);
  assert.ok(!requests.at(-1).tools?.some(tool => ['search_knowledge', 'read_knowledge_source'].includes(tool.function.name)));
  assert.match(JSON.stringify(requests.at(-1).messages), /availablePassages/u);
  const answer = result.thread.messages.at(-1);
  assert.equal(answer.knowledgeCitations[0].excerpt, file.excerpts[12].text);
  assert.ok(answer.runtime.toolResults.length >= 8);
  assert.equal(saved.length, 1);
});

test('未检索、中断或费用超限时不继续生成，收尾前复核原件权限', async () => {
  for (const reason of ['未查询', '中止', '费用', '撤权', '附件变更']) {
    const failure = Object.assign(new Error(reason), { code: reason === '中止' ? 'aborted' : 'budget_exceeded',
      runtime: { budgetExceeded: { dimension: reason === '费用' ? 'costUsd' : 'toolCalls' } } });
    let readable = true, calls = 0;
    const { ask, saved, attachments } = setup(async ({ tools }) => {
      calls++;
      if (reason !== '未查询') await tools[1].execute({ recordId: record.id, fileId: file.id });
      if (reason === '撤权') readable = false;
      if (reason === '附件变更') attachments.delete(file.id);
      throw failure;
    }, () => readable);
    await assert.rejects(ask(), error => ['撤权', '附件变更'].includes(reason) ? error.status === 409 : error === failure);
    assert.equal(calls, 1);
    assert.equal(saved.length, 0);
  }
});

test('知识助手通过真实 CoreMind 处理格式修正后的虚构引用，再由模型按已读原文校准', async t => {
  const { requests, saved, ask } = await withKnowledgeProvider(t, i => i <= 2 ? { role: 'assistant', tool_calls: [readSource(i)] }
    : { role: 'assistant', content: i === 3 ? '{"status":' : JSON.stringify(i === 4 ? invalid : { ...invalid, sourceIds: ['S13'] }) });
  const result = await ask();
  assert.equal(requests.length, 5);
  const content = requests.at(-1).messages.at(-1).content;
  const repair = JSON.parse(typeof content === 'string' ? content : content.find(part => part.type === 'text').text);
  assert.deepEqual(repair.previousSourceIds, invalid.sourceIds);
  assert.deepEqual(repair.availablePassages.map(item => item.id), Array.from({ length: 14 }, (_, i) => 'S' + (i + 1)));
  assert.equal(repair.availablePassages[12].excerpt, file.excerpts[12].text);
  const answer = result.thread.messages.at(-1);
  assert.deepEqual(answer.knowledgeCitations.map(({ fileId, location, excerpt }) => ({ fileId, location, excerpt })),
    [{ fileId: file.id, location: file.excerpts[12].location, excerpt: file.excerpts[12].text }]);
  assert.equal(answer.runtime.toolResults.length, 2);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].messages.length, 2);
});

test('知识助手再次引用未读段落时不保存该轮答复', async () => {
  let calls = 0;
  const { saved, ask } = setup(async ({ tools }) => {
    calls++;
    await tools.find(tool => tool.name === 'read_knowledge_source').execute({ recordId: record.id, fileId: file.id });
    return { value: invalid };
  });
  await assert.rejects(ask(), error => error.status === 502);
  assert.equal(calls, 2);
  assert.deepEqual(saved, []);
});

test('上轮已查无权原件，本轮模型直接回复未找到时重新查询当前范围', async () => {
  let calls = 0;
  const missing = { status: 'not_found', answer: '当前可查看的资料中没有对应的 Linux 原件。', sourceIds: [] };
  const { ask, reads } = setup(async ({ tools, input }) => {
    calls++;
    if (calls === 1) await tools[0].execute({ query: 'Linux 备份' });
    if (calls === 3) {
      assert.deepEqual(input.availablePassages, []);
      assert.equal(input.history.at(-1).content, missing.answer);
      assert.doesNotMatch(JSON.stringify(input), /Linux 备份说明\.md|\/srv\/rd-nexus/u);
    }
    return { value: missing };
  }, () => false);
  const first = await ask();
  const second = await ask('那就按刚才说的 Linux 目录给我能下载的那一份原件。', {
    threadId: first.thread.id, previousMessageId: first.thread.messages.at(-1).id,
  });
  assert.equal(calls, 3);
  assert.deepEqual(reads, [[], []]);
  assert.deepEqual(second.thread.messages.at(-1).knowledgeCitations, []);
  assert.equal(second.thread.messages.at(-1).content, missing.answer);
});

test('模型未查询便答未找到，当前账号有命中时重新交由模型按实际段落回答', async () => {
  const { ask, reads } = setup(async ({ input }) => {
    if (!input.availablePassages) return { value: { status: 'not_found', answer: '没有查到。', sourceIds: [] } };
    const hit = input.availablePassages.find(item => item.excerpt.includes('/srv/rd-nexus/backups'));
    assert.ok(hit);
    return { value: { status: 'answered', answer: hit.excerpt, sourceIds: [hit.id] } };
  });
  const result = await ask('正式站备份存放目录在哪里？');
  assert.deepEqual(reads, [[record.id]]);
  assert.equal(result.thread.messages.at(-1).knowledgeCitations[0].fileId, file.id);
});

test('代词续问第一次引用不完整时，修复轮重读上轮可见原件的确切段落', async () => {
  let calls = 0;
  const { ask } = setup(async ({ tools, input }) => {
    calls++;
    const basis = file.excerpts[12];
    if (calls === 1) {
      const { passages } = await tools[1].execute({ recordId: record.id, fileId: file.id, location: basis.location });
      return { value: { status: 'answered', answer: basis.text, sourceIds: [passages[0].id] } };
    }
    if (!input.availablePassages) return { value: { status: 'answered', answer: basis.text, sourceIds: [] } };
    const verified = input.availablePassages.find(item => item.location === basis.location && item.excerpt === basis.text);
    assert.ok(verified);
    return { value: { status: 'answered', answer: basis.text, sourceIds: [verified.id] } };
  });
  const { thread } = await ask();
  const followed = await ask('刚才那份，具体是哪个？', { threadId: thread.id, previousMessageId: thread.messages.at(-1).id });
  assert.equal(calls, 3);
  assert.deepEqual(followed.thread.messages.at(-1).knowledgeCitations.map(item => item.location), [file.excerpts[12].location]);
});
