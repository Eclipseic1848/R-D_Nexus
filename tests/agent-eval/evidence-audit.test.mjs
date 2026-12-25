import assert from 'node:assert/strict';
import test from 'node:test';
import { recordReviewChecks } from '../../server/assistants/workflow-progress.mjs';
import { compareTurnOutcomes } from '../../scripts/agent-eval/draft-outcomes.mjs';

function audit(type, candidate, stored) {
  const counts = {};
  compareTurnOutcomes(type, [candidate], stored, counts);
  return counts;
}

test('纯追问按同轮答复、实际出处和读取范围核验，不借用旧草稿', () => {
  const facts = { baseline: { id: 'old' }, candidate: { id: 'new' } };
  const value = { sourceIds: ['new'], answer: '保留验收字段', changes: {} };
  const input = { facts, sources: [{ id: 'new' }], history: [] };
  const candidate = { turn: { input, outputs: [] }, value, review: true, business: 'passed' };
  const stored = { review: true, sourceIds: ['old', 'new'], referenceIds: ['new'], answer: value.answer };
  const check = (changes, model = value) => audit('requirement-change-impact', { ...candidate, value: model }, { ...stored, ...changes });
  assert.equal(check({}).finalContractPassed, 1);
  assert.equal(check({ sourceIds: ['old'] }).finalEvidenceUnverifiable, 1);
  assert.equal(check({ referenceIds: ['old'] }).finalEvidenceUnverifiable, 1);
  assert.equal(check({ answer: '另一次答复' }).finalEvidenceUnverifiable, 1);
  assert.equal(check({ referenceIds: [] }, { ...value, sourceIds: [] }).finalEvidenceUnverifiable, 1);
  assert.equal(check({}, { ...value, changes: { summary: {} } }).finalEvidenceUnverifiable, 1);
});

test('项目计划只用已核对版本的原件补缺，不能覆盖当轮工具取回的不同原文', () => {
  const quote = '本月交付报告';
  const stored = { userTurnId: 'u', plan: { tasks: [{ evidence: [{ sourceId: 'doc', quote }] }], milestones: [] } };
  const input = { turns: [{ role: 'user', id: 'u', content: '排期' }] };
  const check = (verifiedDocuments, outputs = []) => audit('project-planning', { turn: { input, outputs } }, { ...stored, verifiedDocuments });
  const documents = [{ id: 'doc', text: quote }];
  assert.equal(check(documents).finalContractPassed, 1);
  assert.equal(check(documents).planQuotesRecovered, 1);
  assert.equal(check([]).finalEvidenceUnverifiable, 1);
  assert.equal(check(documents, [{ name: 'read_project_source', body: { documents: [{ id: 'doc', text: '新版' }] } }]).finalEvidenceUnverifiable, 1);
});

test('测试设计保留未证实情形，不将只有标题或原文的用例算作覆盖', () => {
  const revision = { id: 'v', acceptanceCriteria: '禁用后不能提交；启用后可以提交' };
  const scenarios = [{ id: 1, quote: '禁用后不能提交' }, { id: 2, quote: '启用后可以提交' }];
  const item = { quote: scenarios[0].quote, title: '提交检查', steps: '禁用后提交', expected: '拒绝提交',
    coverage: [{ scenarioId: 1, step: '禁用后提交', expected: '拒绝提交' }] };
  const input = { revision, scenarios };
  const result = audit('test-design', { turn: { input }, value: { cases: [item] }, review: false }, { design: { ...input, cases: [item] } });
  assert.equal(result.finalEvidenceUnverifiable, 1);
  assert.equal(result.testScenariosWithoutAnchor, 1);
  assert.equal(result.testScenariosWithoutClaim, 1);
  const results = [];
  const wrong = { ...item, coverage: [{ scenarioId: 2, step: '未曾执行', expected: '拒绝提交' }] };
  recordReviewChecks({ recordStep: (_, details) => results.push(details.result) }, {
    testDesign: { revision, scenarios, cases: [item, wrong] },
  });
  assert.match(results[0], /1 个已对应到用例，另有 1 个待补充/u);
});
