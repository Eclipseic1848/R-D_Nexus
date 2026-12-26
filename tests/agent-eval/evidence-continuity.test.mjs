import assert from 'node:assert/strict';
import test from 'node:test';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { digest } from '../../server/index.mjs';
import { createProjectPlanningWorkspace } from '../../server/projects/project-planning-workspace.mjs';
import { draftReader } from '../../scripts/agent-eval/draft-scope.mjs';
import { compareTurnOutcomes } from '../../scripts/agent-eval/draft-outcomes.mjs';

test('计划有同号异文时不根据顺序选原件，也不用当前材料替代', () => {
  const plan = { tasks: [{ evidence: [{ sourceId: 'd', quote: '完成留痕核查' }] }], milestones: [] };
  const results = ['归档其他内容', '完成留痕核查'].map(text => ({ name: 'read_project_source', body: { documents: [{ id: 'd', text }] } }));
  for (const outputs of [results, [...results].reverse()]) {
    const counts = {};
    const turn = { input: { turns: [{ role: 'user', id: 'u', content: '安排后续工作' }] }, outputs };
    compareTurnOutcomes('project-planning', [{ turn, value: { plan } }], {
      userTurnId: 'u', plan, verifiedDocuments: results[1].body.documents,
    }, counts);
    assert.equal(counts.planFinalQuoteAmbiguous, 1);
    assert.equal(counts.finalEvidenceUnverifiable, 1);
    assert.ok(!counts.planQuotesRecovered);
  }
});

test('项目其他信息变化只复核引用原件，正文换版、原经办人不可用时均不能补证', async t => {
  const store = openStore(':memory:', seedRecords);
  t.after(() => store.close());
  const actor = { id: 'admin', role: 'admin' };
  const id = 'PRJ-A', sessionId = 'e'.repeat(32);
  const project = store.records().find(r => r.id === id);
  const plan = { tasks: [{ title: '复核', evidence: [{ sourceId: id, quote: project.data.nameZh }] }], milestones: [] };
  const api = createProjectPlanningWorkspace({ store, canRead: () => true, canWrite: () => true, digest,
    generate: async () => ({ plan, reply: '已核对', runtime: { sessionId } }) });
  const thread = await api.chat(actor, id, { message: '请拟订计划' });
  const read = (name = actor.id) => draftReader(store.db)({ ...thread, sourceFingerprint: '其他资料已变' }, name, {}).get(sessionId);
  assert.equal(read()?.verifiedDocuments?.find(doc => doc.id === id)?.sourceName, project.data.nameZh);
  assert.equal(read('no-user'), undefined);
  project.data.description = '另行安排值班';
  store.db.prepare('UPDATE records SET json=? WHERE id=?').run(JSON.stringify(project), id);
  assert.ok(!read()?.verifiedDocuments?.some(doc => doc.id === id));
});

test('仅凭同轮唯一且正文未变的明确操作和预期复核，可见稿与原稿分列', () => {
  const revision = { id: 'r', acceptanceCriteria: '离线生成凭证' };
  const scenarios = [{ id: 1, quote: revision.acceptanceCriteria }];
  const item = { title: '离线处理', steps: '断网后点击保存', expected: '生成凭证', quote: revision.acceptanceCriteria };
  const raw = { ...item, coverage: [{ scenarioId: 1, step: item.steps, expected: item.expected }] };
  function check(cases, patch = {}) {
    const counts = {};
    const turn = { input: { revision, scenarios }, outputs: [] };
    compareTurnOutcomes('test-design', [{ review: false, turn, value: { cases } }], {
      review: false, design: { revision, scenarios, cases: [{ ...item, ...patch }] },
    }, counts);
    assert.equal(counts.testScenariosWithoutAnchor, 1);
    assert.equal(counts.finalEvidenceUnverifiable, 1);
    return counts.testScenariosAnchoredOnlyInOriginal;
  }
  assert.equal(check([raw]), 1);
  assert.ok(!check([raw, raw]));
  assert.ok(!check([raw], { steps: '联网后点击保存' }));
  assert.ok(!check([{ ...raw, coverage: [{ ...raw.coverage[0], expected: '自动同步' }] }]));
  assert.ok(!check([item]));
});
