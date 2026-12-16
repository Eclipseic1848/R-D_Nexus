import assert from 'node:assert/strict';
import test from 'node:test';
import { compareEvaluationReports, summarizeVariantCoverage } from '../../scripts/agent-eval/coverage.mjs';
import { replaySummary } from '../../scripts/agent-eval/replay-summary.mjs';
import accepted from '../../docs/agent-eval/助手评测数据-20261202.json' with { type: 'json' };

test('报告分列来源变化、旧回执缺口、模型候选和最终结果，审计次数不加到历史中', () => {
  assert.deepEqual(replaySummary(), []);
  const lines = replaySummary({ attribution: { legacyMissingReceipt: 4, sourcesChanged: 2, calculationChanged: 0 } },
    { counts: { candidateRejected: 2, candidateRejectedWithComparableFinal: 1, candidateRejectedWithoutComparableFinal: 1,
      comparableFinal: 1, finalContractPassed: 1, candidateRejectedFinalContractPassed: 1, confirmed: 1, confirmedContractPassed: 1,
      testConfirmedScenarios: 7, testConfirmedScenariosWithoutAnchor: 3, planItemsWithoutQuoteAllowed: 3, planItemsWithoutQuoteToReview: 2 },
    reviewAudit: { 'test.design': { failed: 5 } } }).join('\n');
  assert.match(lines, /旧记录缺回执，当前结果不同 \| 4/u);
  assert.match(lines, /原件版本变化 \| 2/u);
  assert.doesNotMatch(lines, /规则重算不同|undefined/u);
  assert.match(lines, /业务候选未通过 2 次/u);
  assert.match(lines, /可关联同轮留存结果 1 次，无法关联 1 次。关联后契约通过 1 次/u);
  assert.match(lines, /已确认结果中，契约通过 1 份/u);
  assert.match(lines, /已确认稿的场景共出现 7 次，未定位到证据 3 次/u);
  assert.match(lines, /契约通过 1 份，失败 0 份/u);
  assert.match(lines, /允许无引文 3 项，未附引文待核对 2 项/u);
  assert.match(lines, /改稿校验审计成功 0 次，失败 5 次。缺少轮次标识/u);
});

test('泛化集不抵扣原题或留出题，识别仅更改编号的重复输入和同编号换题', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: 'new-' + i, taskType: 'quote.prepare', category: '跨币种', method: '隔离 HTTP',
    passed: i !== 9, dataset: 'generalization', inputDigest: i.toString(16).padStart(64, '0'),
  }));
  const { tasks, errors } = summarizeVariantCoverage(rows);
  assert.deepEqual(tasks[0].generalization, { total: 30, passed: 29, distinct: 30 });
  assert.ok(errors.some(message => message.includes('quote.prepare 的「跨币种」覆盖下降')));
  assert.ok(errors.some(message => message.includes('留出样本不足 quote.prepare')));
  const reused = accepted.controlled.addedCases[0];
  assert.ok(summarizeVariantCoverage([{ ...rows[0], id: reused }]).errors.includes('缺少已验收的用例 ' + reused));
  const repeated = [...rows.slice(1), { ...rows[1], id: '换号' }];
  assert.ok(summarizeVariantCoverage(repeated).errors.some(message => message.includes('泛化输入重复')));
  const changed = rows.map((row, i) => i ? row : { ...row, inputDigest: undefined });
  assert.ok(summarizeVariantCoverage(changed).errors.some(message => message.includes('缺少输入摘要')));
  const comparison = compareEvaluationReports({ cases: rows }, { cases: changed });
  assert.deepEqual(comparison.cases.changed, [{ id: 'new-0', fields: ['inputDigest'] }]);
});

test('逐题报告拒绝重复编号、非字符串摘要和非布尔成绩，不能覆盖前一项失败', () => {
  const row = { id: 'a', taskType: 'workbench', method: '隔离 HTTP', category: '查原件',
    dataset: 'generalization', passed: true, inputDigest: 'a'.repeat(64) };
  const baseline = { cases: [row] };
  assert.throws(() => compareEvaluationReports(baseline, { cases: [{ ...row, passed: false }, row] }), /重复/u);
  assert.throws(() => compareEvaluationReports(baseline, { cases: [{ ...row, passed: 'false' }] }), /成绩/u);
  const badDigest = { ...row, inputDigest: [row.inputDigest] };
  assert.ok(summarizeVariantCoverage([badDigest]).errors.some(message => message.includes('缺少输入摘要')));
  assert.throws(() => compareEvaluationReports({ cases: [badDigest] }, baseline), /摘要/u);
});

test('旧报告缺少新增的归因字段时单列，已有归因缺失或改变时仍报告差异', () => {
  const cases = [{ id: 'a', taskType: 'workbench', method: '隔离 HTTP', category: '查原件', passed: true }];
  const prior = { cases, history: { rows: 2 }, traces: { counts: { parsed: 1 } } };
  const now = { cases, history: { ...prior.history, queryDifferences: [] },
    traces: { ...prior.traces, outcomes: { counts: { confirmed: 1 } } } };
  const first = compareEvaluationReports(prior, now);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.history.addedFields, ['queryDifferences']);
  assert.deepEqual(first.traces.addedFields, ['outcomes']);
  assert.equal(compareEvaluationReports(now, prior).errors.length, 2);
  const changed = compareEvaluationReports(now, { ...now, traces: { ...now.traces, outcomes: { counts: {} } } });
  assert.deepEqual(changed.traces.changedFields, ['outcomes']);
  assert.equal(changed.errors.length, 1);
});

test('评测会指出整组缺席、样本不足和重复编号，按实际执行层与业务场景计数', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: 'workbench-' + i, taskType: 'workbench', category: i < 26 ? '查原件' : '追问',
    method: i < 26 ? '业务执行器' : '隔离 HTTP', passed: i !== 29,
  }));
  const { tasks, errors } = summarizeVariantCoverage(rows);
  assert.equal(tasks[0].passed, 29);
  assert.deepEqual(tasks[0].categories, { 查原件: 26, 追问: 4 });
  assert.deepEqual(tasks[0].methods, { '业务执行器': 26, '隔离 HTTP': 4 });
  assert.ok(errors.some(line => line.includes('project.planning')));
  assert.ok(errors.includes('缺少已验收的任务类型 personal-memory.manage'));
  assert.ok(errors.some(line => line.includes('workbench') && line.includes('29/30')));
  assert.ok(summarizeVariantCoverage(rows.slice(0, 29)).errors.some(line => line.includes('不足') && line.includes('workbench')));
  assert.throws(() => summarizeVariantCoverage([...rows, rows[0]]), /用例编号重复/u);
});

test('逐题比较两份报告，区分缺席、换题、退化与新增，忽略执行顺序和本次测量耗时', () => {
  const row = id => ({ id, taskType: 'workbench', method: '隔离 HTTP', category: '查原件', passed: true });
  const baseline = { cases: ['失踪', '换题', '退化', '稳定'].map(row), history: { ruleElapsedMs: 1, elapsedMs: 2, rows: 3 },
    traces: { elapsedMs: 20, counts: { parsed: 2 } } };
  const now = { cases: [row('新增'), row('稳定'), { ...row('换题'), category: '追问', method: '业务执行器', taskType: '问策' },
    { ...row('退化'), passed: false }], history: { rows: 3, ruleElapsedMs: 88, elapsedMs: 5 }, traces: { counts: { parsed: 2 } } };
  const comparison = compareEvaluationReports(baseline, now);
  assert.deepEqual(comparison.cases.missing, ['失踪']);
  assert.deepEqual(comparison.cases.changed, [{ id: '换题', fields: ['taskType', 'method', 'category'] }]);
  assert.deepEqual(comparison.cases.regressed, ['退化']);
  assert.deepEqual(comparison.cases.added, ['新增']);
  assert.equal(comparison.cases.originalPassed, 4);
  assert.equal(comparison.cases.retainedPassed, 1);
  assert.equal(comparison.history.status, '一致');
  assert.equal(comparison.traces.status, '一致');
  assert.ok(comparison.errors.length);
  const improved = { ...baseline, cases: [{ ...row('稳定'), passed: false }] };
  assert.deepEqual(compareEvaluationReports(improved, { ...now, cases: [row('稳定'), row('新增')] }).errors, []);
});

test('上次读过的历史及轨迹须再次运行，保留业务审计耗时和规则摘要的差异', () => {
  const cases = [{ id: 'a', passed: true, taskType: 't', category: 'c', method: 'm' }];
  const baseline = { cases, history: { ruleOutputDigest: 'a', modelCallAudit: { p95Ms: 10 } },
    traces: { counts: { parsed: 2 }, byType: {} } };
  const missing = compareEvaluationReports(baseline, { cases, history: null, traces: null });
  assert.equal(missing.history.status, '本次缺失');
  assert.equal(missing.traces.status, '本次缺失');
  assert.equal(missing.errors.length, 2);
  const changed = compareEvaluationReports(baseline, { cases,
    history: { ruleOutputDigest: 'b', modelCallAudit: { p95Ms: 11 } }, traces: { byType: {}, counts: { parsed: 1 } } });
  assert.deepEqual(changed.history.changedFields, ['modelCallAudit', 'ruleOutputDigest']);
  assert.deepEqual(changed.traces.changedFields, ['counts']);
  assert.equal(changed.errors.length, 2);
  assert.throws(() => compareEvaluationReports({ cases: [] }, { cases }), /基线/u);
  assert.throws(() => compareEvaluationReports({ cases: [...cases, ...cases] }, { cases }), /重复/u);
});

test('用其他正常执行补足行数，仍须指出缺失的历史编号、场景和实际执行层', () => {
  const rows = Array.from({ length: 48 }, (_, i) => ({
    id: 'quote.prepare-' + i, taskType: 'quote.prepare', category: '正常明细', method: '业务执行器', passed: true,
  }));
  const { errors } = summarizeVariantCoverage(rows);
  assert.ok(errors.includes('缺少已验收的用例 ' + accepted.controlled.addedCases[0]));
  assert.ok(errors.some(line => line.includes('quote.prepare 的「跨币种」覆盖下降')));
  assert.ok(errors.some(line => line.includes('quote.prepare 的「隔离 HTTP」覆盖下降')));
});

test('每类单独核对留出样本，留出成绩不能填补原有场景的缺口', () => {
  const row = i => ({ id: 'held-' + i, taskType: 'quote.prepare', category: '跨币种',
    method: '隔离 HTTP', dataset: 'holdout', passed: i !== 5 });
  const rows = Array.from({ length: 30 }, (_, i) => row(i));
  const { tasks, errors } = summarizeVariantCoverage(rows);
  assert.deepEqual(tasks[0].holdout, { total: 30, passed: 29 });
  assert.ok(errors.some(message => message.includes('quote.prepare 的「跨币种」覆盖下降')));
  assert.ok(errors.some(message => message.includes('quote.prepare 的「隔离 HTTP」覆盖下降')));
  assert.ok(summarizeVariantCoverage(rows.slice(1)).errors.some(message => message.includes('留出样本不足 quote.prepare')));
  const comparison = compareEvaluationReports({ cases: [row(1)] }, { cases: [{ ...row(1), dataset: undefined }] });
  assert.deepEqual(comparison.cases.changed, [{ id: 'held-1', fields: ['dataset'] }]);
});
