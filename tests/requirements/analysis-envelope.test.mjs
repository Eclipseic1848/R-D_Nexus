import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseModelContent } from '../../server/assistants/coremind-runtime.mjs';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';
import { restoreModelText } from '../../server/assistants/model-stream.mjs';

const expected = { reply: ['已核对“月报”。', '请确认导出范围。'], analysis: { summary: '合并汇总。', requirements: [
  { title: '导出月报', evidence: [
    { sourceId: 'item', quote: '汇总本月记录', fields: ['scope'] },
    { sourceId: 'item', quote: '这句未出现在原文中', fields: ['acceptanceCriteria'] },
  ] },
] } };
const valid = JSON.stringify(expected);
const badReply = valid.replace('],"analysis"', '}\n],"analysis"');
const badEvidence = valid.replace('记录","fields"', '记录""" , "fields"');
const both = badReply.replace('记录","fields"', '记录""","fields"');
const parse = text => parseModelContent(text, undefined, 'requirement-analysis');

test('多条评估之间和下一句建议前允许一个多余闭合符，字段值、嵌套结构和截断不能借此改写', () => {
  const item = { ...expected.analysis.requirements[0], acceptanceCriteria: ['先登记', '后归档'] };
  const model = { reply: '已整理凭据', analysis: { requirements: [item, { ...item, title: '查验凭据' }] },
    composerPrediction: '再列出版本。' };
  const normal = JSON.stringify(model);
  for (const bracket of [']', '}']) {
    const malformed = normal.replace(']},{"title"', ']}},{"title"')
      .replace(',"composerPrediction"', bracket + ',"composerPrediction"');
    assert.deepEqual(parse(malformed), model);
    assert.equal(parse(malformed.slice(0, -2)), null);
    assert.equal(parseModelContent(malformed, undefined, 'workbench'), null);
    assert.equal(parse(malformed.replace('"evidence"', '"part"')), null);
    assert.equal(parse(normal.slice(0, -1) + ',"other":' + malformed + '}'), null);
  }
});

test('需求分析终稿严格解析失败后只修复多余分隔符，仍逐条回查原文', async () => {
  for (const broken of [badReply, badEvidence, both]) {
    assert.throws(() => JSON.parse(broken));
    assert.equal(parseModelContent(broken), null);
    assert.equal(parseModelContent(broken, undefined, 'project-planning'), null);
    assert.deepEqual(parse(broken), expected);
  }
  const value = restoreModelText(parse(both), ['reply'], 'requirement-analysis');
  const result = await analyzeRequirement({ messages: [{ id: 'item', role: 'user', content: '请汇总本月记录' }] },
    { run: async () => ({ value }) });
  assert.equal(result.reply, expected.reply.join(''));
  assert.deepEqual(result.analysis.requirements[0].evidence.map(x => x.quote), ['汇总本月记录']);
});

test('原有合法引号和分隔符逐字保留，不接受截断、正文拼接、缺失字段或错误层级', () => {
  const text = '客户要求保留 "原始字段" 和 "}]，每月一次。';
  const quoted = { ...expected, reply: [text] };
  assert.deepEqual(parse(JSON.stringify(quoted)), quoted);
  assert.deepEqual(parse(badEvidence.replace(JSON.stringify(expected.reply), JSON.stringify([text]))), quoted);
  for (const broken of [both.slice(0, -1), both + '{}', both + '补充说明', '说明' + both,
    badReply.replace('"requirements"', '"items"'), badReply.replace('"title"', '"other"'),
    badReply.replace('已核对', '已"核对'), both.replace('"fields"', '"other"'),
    both.replace(JSON.stringify(expected.reply[0]), '{}'), '{"reply":["完成"}],"analysis":null}']) {
    assert.equal(parse(broken), null);
  }
});

test('额外字段、空正文及缺少来源的畸形引用均不能进入恢复结果', () => {
  const nested = extra => valid.slice(0, -1) + ',"extra":' + extra + '}';
  for (const input of [nested('{"reply":["意外"}],"analysis":{}}'), nested('{"quote":"意外""","fields":["scope"]}'),
    badEvidence.replace('"sourceId"', '"itemId"'), badEvidence.replace('["scope"]', '[false]'),
    badReply.replace(JSON.stringify(expected.reply).slice(0, -1), '[""')]) assert.equal(parse(input), null);
  const ref = '说明书内的"原文引用"及反斜线\\';
  assert.equal(parse(badReply.replace('"汇总本月记录"', JSON.stringify(ref))).analysis.requirements[0].evidence[0].quote, ref);
});

test('需求分析首稿可以完整恢复时不再发第二次模型请求', async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'analysis-format-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const model = t.mock.method(globalThis, 'fetch', async request => {
    assert.equal(new URL(request.url ?? request).origin, 'https://model.invalid');
    const frame = (delta, reason) => 'data: ' + JSON.stringify({ id: 'local', model: 'test-model',
      choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n';
    return new Response(frame({ role: 'assistant', content: both }, null) + frame({}, 'stop') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const result = await analyzeRequirement({ messages: [{ id: 'item', role: 'user', content: '请汇总本月记录' }] },
    { dataRoot, baseUrl: 'https://model.invalid/v1', apiKey: '' });
  assert.equal(result.reply, expected.reply.join(''));
  assert.equal(result.analysis.requirements[0].evidence.length, 1);
  assert.equal(model.mock.callCount(), 1);
});
