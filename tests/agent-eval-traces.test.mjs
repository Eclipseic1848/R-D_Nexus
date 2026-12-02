import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { evaluateTraces, replayTrace } from '../scripts/agent-eval/traces.mjs';

const event = message => ({ type: 'message', message });
const input = value => event({ role: 'user', content: typeof value === 'string' ? value : JSON.stringify(value) });
const calls = (...pairs) => event({ role: 'assistant', stopReason: 'toolUse',
  content: pairs.map(([id, name]) => ({ type: 'toolCall', id, name, arguments: {} })) });
const result = (id, name, body, isError = false) => event({ role: 'toolResult', toolCallId: id, toolName: name, isError,
  content: [{ type: 'text', text: JSON.stringify(body) }] });
const final = value => event({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });

test('按原轮次的工具编号和名称配对，纠正格式保留已读段落，失败工具结果不提供证据', async () => {
  const counts = await replayTrace([
    input({ question: '查依据' }), calls(['a','search_knowledge'], ['b','read_knowledge_source']),
    result('b','read_knowledge_source', { passages: [{ id: 'bad', excerpt: '失败内容' }] }, true),
    result('a','search_knowledge', { passages: [{ id: 'S7', excerpt: '已登记' }] }),
    final('{"缺少后半段":'), input('请按原格式重新输出。'),
    final({ status: 'answered', sourceIds: ['S7'], answer: ['已', '登记'] }),
    input({ question: '第二轮' }), calls(['a','read_knowledge_source']),
    result('a','search_knowledge', { passages: [{ id: 'S7', excerpt: '配对不符' }] }),
    final({ status: 'answered', sourceIds: ['S7'], answer: '该段未读' }),
    input({ question: '纠正引用', availablePassages: [{ id: 'S9', excerpt: '原文短句' }] }),
    final({ status: 'answered', sourceIds: ['S9'], answer: '已对照' }),
  ], 'knowledge-search');
  assert.equal(counts.requests, 3);
  assert.equal(counts.formatRetries, 1);
  assert.equal(counts.pairedToolResults, 2);
  assert.equal(counts.erroredToolResults, 1);
  assert.equal(counts.turnsWithToolErrorAndParsedFinal, 1);
  assert.equal(counts.callsWithoutResult, 1);
  assert.equal(counts.resultsWithoutCall, 1);
  assert.equal(counts.toolNameMismatch, 1);
  assert.equal(counts.knowledgeCitedPassagesVerified, 2);
  assert.equal(counts.knowledgeCitesUnseenPassage, 1);
  assert.equal(counts.knowledgeContractPassed, 2);
  assert.equal(counts.knowledgeContractFailed, 1);
});

test('变更追问按出处、答复和办理结果解析，并将缺终稿的报错工具单列', async () => {
  const message = '[出处]\n{"sourceIds":["R1"]}\n[答复]\n请确认修订。\n[办理结果]\n{"changes":{}}';
  const counts = await replayTrace([
    input({ history: [], facts: {}, sources: [{ id: 'R1' }] }), final(message),
    input({ history: [], facts: {} }), calls(['c','read_review_record']), result('c','read_review_record', {}, true),
  ], 'requirement-change-impact');
  assert.equal(counts.reviewShapePassed, 1);
  assert.equal(counts.invalidFinal, 1);
  assert.equal(counts.turnsWithToolErrorAndNoFinal, 1);
});

test('测试设计按原验收条件逐字核对，覆盖项必须对得上步骤和预期', async () => {
  const counts = await replayTrace([input({ revision: { acceptanceCriteria: '超时后可以重试' }, scenarios: [{ id: 1, quote: '超时' }] }),
    final({ cases: [
      { title: '超时处理', quote: '超时后可以重试', steps: ['触发超时'], expected: ['显示重试'], coverage: [
        { scenarioId: 1, step: '触发超时', expected: '重试' }, { scenarioId: 7, step: '错误', expected: '重试' }] },
      { title: '错误条件', quote: '从来没有断开', steps: '检查', expected: '通过' },
    ] })], 'test-design');
  assert.equal(counts.testCasesWithOriginalQuoteAndSteps, 1);
  assert.equal(counts.testCasesRejected, 1);
  assert.equal(counts.testCoverageVerified, 1);
  assert.equal(counts.testCoverageClaimed, 2);
  assert.equal(counts.testDesignContractPassed, 1);
});

test('项目计划逐条匹配本轮说明与成功的工具回执，缺少原文和引文不存在分别统计', async () => {
  const counts = await replayTrace([
    input({ turns: [{ id: 'u', role: 'user', content: '安排15人时' }] }), calls(['a', 'read_project_source']),
    result('a', 'read_project_source', { documents: [{ id: 'p', text: '提交正式回执' }] }),
    final({ plan: { milestones: [], tasks: [{ evidence: [
      { sourceId: 'u', quote: '15人时' }, { sourceId: 'p', quote: '正式回执' },
      { sourceId: 'p', quote: '旧版回执' }, { sourceId: 'missing', quote: '没有快照' },
    ] }] } }),
  ], 'project-planning');
  assert.equal(counts.planningQuotesVerified, 2);
  assert.equal(counts.planningQuotesNotInOriginal, 1);
  assert.equal(counts.planningQuotesWithoutOriginalInTurn, 1);
});

test('只打开现存业务回执所指向的原会话，已删除回执不进入缺日志统计', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-eval-traces-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE assistant_threads(json TEXT)');
  const save = (kind, sessionId) => db.prepare('INSERT INTO assistant_threads VALUES(?)').run(JSON.stringify({
    kind, runtime: { framework: 'CoreMind', sessionId } }));
  save('deleted-thread', 'a'.repeat(32));
  save('project-planning', 'b'.repeat(32));
  db.close();
  const { counts } = await evaluateTraces(file, dir);
  assert.equal(counts.sessions, 1);
  assert.equal(counts.missing, 1);
});
