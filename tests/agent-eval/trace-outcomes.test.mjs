import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { makeBusinessReplay, noteBusinessReplayEdit } from '../../server/assistants/business-replay.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { digest } from '../../server/index.mjs';
import { createProductVersionPlanningWorkspace } from '../../server/products/product-version-planning.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { scoreVersionSemantics } from '../../scripts/agent-eval/business-trace.mjs';
import { draftReader } from '../../scripts/agent-eval/draft-scope.mjs';
import { replayTrace } from '../../scripts/agent-eval/traces.mjs';

const event = (role, content, fields = {}) => ({ type: 'message', message: { role, content, ...fields } });
const ask = value => event('user', JSON.stringify(value));
const answer = value => event('assistant', JSON.stringify(value), { stopReason: 'stop' });
const outcome = async (type, entries, stored) => {
  const counts = {};
  const legacy = await replayTrace(entries, type, stored, counts);
  return { counts, legacy };
};

test('原有拒绝分母不变，另核对当轮已登记的可见依赖、正文分段和缺失的原输入', async () => {
  const revisions = { baseline: { id: 'before' }, candidate: { id: 'after' } };
  const change = { ...revisions, summary: '按批次交接', suggestions: { Task: '分批复核' } };
  const review = [ask({ history: [], facts: change, sources: [{ id: 'before' }] }),
    answer({ answer: '复核同批任务', sourceIds: ['task'], changes: {} })];
  const type = 'requirement-change-impact';
  const matched = await outcome(type, review, { review: true, sourceIds: ['before', 'task'], change });
  assert.equal(matched.legacy.businessCandidateRejected, 1);
  assert.equal(matched.counts.candidateSupportedByRecordedSources, 1);
  assert.equal(matched.counts.candidateRejectedFinalContractPassed, 1);
  const unbound = await outcome(type, [...review, ...review], { review: true, sourceIds: ['task'], change });
  assert.equal(unbound.counts.candidateRejectedWithoutComparableFinal, 2);
  assert.ok(!unbound.counts.comparableFinal);
  const raw = { summary: change.summary, suggestions: { Task: ['分批', '复核'] } };
  const first = await outcome(type, [ask({ ...revisions, impactTypes: ['Task'] }), answer(raw)], { change });
  assert.equal(first.counts.candidateSuggestionsReassembled, 1);
  const missing = await outcome(type, [ask({}), answer(raw)]);
  assert.equal(missing.counts.candidateInputIncomplete, 1);
  assert.ok(!missing.counts.candidateRejected);
});

test('项目风险首问和续问都登记读取范围，按项目与任务配对，不能拿另一项风险作证', async t => {
  const store = openStore(':memory:', seedRecords, randomBytes(16).toString('hex'));
  t.after(() => store.close());
  const project = { id: 'PRJ-A' }, task = { id: 'TASK-031', delayed: true, blocked: false };
  const result = { assessment: '未完成联调', suggestion: '核实联调时间' };
  const sessionId = 'b'.repeat(32);
  const reply = { role: 'assistant', runtime: { sessionId }, businessReadIds: [project.id, task.id],
    execution: { project, owners: [], risks: [{ id: task.id, ...result }] }, proposal: { status: 'pending' } };
  const read = () => draftReader(store.db)({ capabilityId: 'project.execution', messages: [reply] }, 'admin', {}).get(sessionId);
  const run = async input => (await outcome('project-execution', [ask(input), answer(result)], read())).counts;
  for (const history of [[], [{ role: 'user', content: '上次联调进展如何' }]]) {
    const counts = await run({ history, project, task });
    assert.equal(counts.finalContractPassed, 1);
    assert.equal(counts.pending, 1);
  }
  assert.equal((await run({ history: [], project, task: { ...task, id: 'other' } })).withoutComparableFinal, 1);
  reply.businessReadIds.push('removed');
  assert.equal((await run({ history: [], project, task })).withoutComparableFinal, 1);
});

test('计划分开核对格式纠正、缺原件、自由拆分和需核实的工时，确认不等于动过正文', async () => {
  const plan = { tasks: [{ key: 't', title: '盘点', hours: 0, evidence: [] },
    { key: 't2', title: '归档', evidence: [{ sourceId: 'old', quote: '已提交原件' }] }],
    milestones: [{ key: 'm', title: '提交盘点单', evidence: [] }] };
  const events = [ask({ turns: [{ role: 'user', id: 'u', content: '拟订计划' }] }),
    event('assistant', '{', { stopReason: 'stop' }), event('user', '请重新返回刚才那项业务结果。按原请求保留字段。')];
  const type = 'project-planning';
  const { counts, legacy } = await outcome(type, [...events, answer({ reply: '请复核', plan })],
    { userTurnId: 'u', plan, confirmed: true, humanEdited: true });
  assert.equal(legacy.planDraftHumanProcessed, 1);
  assert.equal(legacy.planFinalItemsWithoutEvidence, 2);
  assert.equal(counts.formatRetryRecovered, 1);
  assert.equal(counts.planItemsWithoutQuoteAllowed, 1);
  assert.equal(counts.planItemsWithoutQuoteToReview, 1);
  assert.equal(counts.planFinalQuoteWithoutOriginal, 1);
  assert.equal(counts.confirmed, 1);
  assert.ok(!counts.humanRevisionVerified && !counts.finalContractFailed);
  assert.equal((await outcome(type, events)).counts.formatRetryUnresolved, 1);
});

test('测试设计允许省略对应声明，保留场景缺口。无效的验收原文另计确定错误', async () => {
  const revision = { id: 'r', acceptanceCriteria: '加热时记录温度；离线保存曲线' };
  const scenarios = [{ id: 1, quote: '加热时记录温度' }, { id: 2, quote: '离线保存曲线' }];
  const item = { title: '升温测试', steps: '加热', expected: '记录温度', quote: scenarios[0].quote, coverage: [] };
  const input = { revision, scenarios };
  const play = row => outcome('test-design', [ask(input), answer({ cases: [item] })],
    { design: { ...input, cases: [row] }, confirmed: true });
  const { counts } = await play(item);
  assert.equal(counts.testScenariosWithoutAnchor, 2);
  assert.equal(counts.testConfirmedScenariosWithoutAnchor, 2);
  assert.equal(counts.testCasesWithoutOptionalCoverage, 1);
  assert.equal(counts.finalEvidenceUnverifiable, 1);
  assert.ok(!counts.finalContractFailed);
  assert.equal((await play({ ...item, quote: '联网后自动合并' })).counts.finalContractFailed, 1);
  const coverage = [{ scenarioId: 1, step: '加热', expected: '记录温度' }];
  const revised = await outcome('test-design', [ask({ history: [], facts: input }), answer({ answer: '补取温度', sourceIds: [], changes: [] })],
    { design: { ...input, cases: [{ ...item, coverage }] }, review: true, pending: true });
  assert.equal(revised.counts.testReviewDrafts, 1);
  assert.equal(revised.counts.testScenariosWithoutAnchor, 1);
  assert.ok(!revised.legacy.testDraftCompared);
});

test('人工修改必须有原输出和经办后指纹，已替换草稿单列，失去原件权限不再配对', async t => {
  const store = openStore(':memory:', seedRecords, randomBytes(16).toString('hex'));
  t.after(() => store.close());
  const capability = 'inspection.rectify', user = store.accounts().find(row => row.username === 'admin');
  const records = store.records(), finding = { id: 'REQ-017' }, inspection = { id: 'PRJ-A' };
  const raw = { title: '整改要求', requirements: '核对范围', verification: '核实工装' };
  const sessionId = 'a'.repeat(32);
  const reply = { id: 'message', role: 'assistant', content: '办理意见', references: [finding, inspection],
    proposal: { status: 'cancelled', replacement: { proposalId: 'next' } }, runtime: { framework: 'CoreMind', sessionId },
    inspectionRectification: { finding, inspection, projects: [], recommendation: raw } };
  reply.businessReplay = makeBusinessReplay({ capability, user, reply, records, sourceIds: [finding.id, inspection.id], digest });
  const read = () => draftReader(store.db)({ capabilityId: capability, messages: [reply] }, 'admin', {}).get(sessionId);
  assert.ok(!read().humanRevisionVerified);
  reply.inspectionRectification.recommendation = { ...raw, verification: '逐台复核签收记录' };
  noteBusinessReplayEdit(capability, reply, digest);
  const events = [ask({ finding, inspection, evidence: [] }), answer(raw)];
  const { counts } = await outcome('inspection-rectification', events, read());
  assert.equal(counts.humanRevisionVerified, 1);
  assert.equal(counts.superseded, 1);
  assert.ok(!counts.confirmed);
  reply.references.push({ id: 'removed' });
  assert.equal(read(), undefined);
});

test('版本规划按独立原件分别判结论、引文和岗位范围，区分误用近似材料与退回待核实', async t => {
  const store = openStore(':memory:', seedRecords, randomBytes(16).toString('hex'));
  t.after(() => store.close());
  const rows = store.records(), version = rows.find(row => row.id === 'VER-012');
  const status = name => rows.find(row => row.type === 'ControlledConcept' && row.data.nameZh === name).id;
  const correct = '乙型计量表暂不支持离线补录', similar = '甲型计量表已支持离线补录';
  const title = '乙型计量表离线补录', reference = version.id;
  const documents = [{ id: reference, text: correct + '。' + similar + '。' }, { id: 'restricted', text: '乙型计量表已支持离线补录' }];
  store.save([{ ...version, data: { ...version.data, description: documents[0].text, currentStatus: status('已发布') } },
    { ...version, id: 'candidate', data: { ...version.data, entityId: 'candidate', currentStatus: status('草稿') } },
    { id: 'restricted', type: 'Report', version: 1, data: { nameZh: '内测原件', description: documents[1].text, aboutEntity: [reference] } }]);
  const expected = [{ title, status: 'gap', disposition: 'include', quote: correct, sourceId: reference }];
  const item = { key: 'meter', title, status: 'gap', disposition: 'include', evidence: [{ sourceId: reference, quote: correct }] };
  const score = (row, originals = documents) => scoreVersionSemantics([row], expected, originals, [reference]);
  assert.deepEqual(score(item), { business: 'passed', quotation: 'passed', visibility: 'passed' });
  assert.equal(score(item, []).quotation, 'unverified');
  assert.deepEqual(score({ ...item, status: 'supported', disposition: 'reuse' }),
    { business: 'failed', quotation: 'passed', visibility: 'passed' });
  assert.deepEqual(score({ ...item, evidence: [{ sourceId: reference, quote: similar }] }),
    { business: 'passed', quotation: 'failed', visibility: 'passed' });
  const restricted = { ...item, status: 'supported', disposition: 'reuse', evidence: [{ sourceId: 'restricted', quote: documents[1].text }] };
  assert.equal(score(restricted).visibility, 'failed');
  const workspace = createProductVersionPlanningWorkspace({
    store, canRead: (_, record) => record.id !== 'restricted', canWrite: () => true, digest,
    requirementContext: () => ({ source: { requirement: { id: 'REQ-017', title } } }),
  });
  const entries = [], sessionId = 'c'.repeat(32);
  const thread = await workspace.chat({ id: 'manager', role: 'manager' }, 'REQ-017',
    { productId: version.data.versionOf, referenceVersionId: reference, targetVersionId: 'candidate', message: '只看乙型表' },
    async ({ input, tools }) => {
      const tool = tools.find(row => row.name === 'read_version_evidence');
      const result = await tool.execute({});
      assert.ok(!result.documents.some(doc => doc.id === 'restricted'));
      assert.ok(result.documents.find(doc => doc.id === reference).text.includes(correct));
      const value = { reply: '沿用旧版', items: [restricted] };
      entries.push(ask(input), event('assistant', [{ type: 'toolCall', id: 'check', name: tool.name }], { stopReason: 'toolUse' }),
        event('toolResult', JSON.stringify(result), { toolCallId: 'check', toolName: tool.name }), answer(value));
      return { value, runtime: { framework: 'CoreMind', sessionId } };
    });
  const stored = draftReader(store.db)(thread, 'manager', {}).get(sessionId);
  assert.equal(stored?.userTurnId, thread.messages[0].id);
  assert.equal(draftReader(store.db)({ ...thread, accessIds: [...thread.accessIds, 'removed'] }, 'manager', {}).size, 0);
  assert.deepEqual([thread.items[0].status, thread.items[0].disposition, thread.items[0].evidence], ['unknown', 'verify', []]);
  assert.deepEqual(score(thread.items[0]), { business: 'failed', quotation: 'failed', visibility: 'unverified' });
  const type = 'product-version-planning';
  const { counts } = await outcome(type, entries, stored);
  assert.equal(counts.candidateRejected, 1);
  assert.equal(counts.versionItemsDowngraded, 1);
  assert.equal(counts.versionItemsWithoutQuoteAllowed, 1);
  assert.equal(counts.candidateRejectedFinalContractPassed, 1);
  assert.equal((await outcome(type, entries, { ...stored, userTurnId: 'different' })).counts.candidateRejectedWithoutComparableFinal, 1);
  const stale = await outcome(type, entries, { ...stored, items: [{ ...item, evidence: [] }] });
  assert.equal(stale.counts.candidateRejectedFinalContractFailed, 1);
});
