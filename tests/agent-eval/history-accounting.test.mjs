import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeHistoryCoverage } from '../../scripts/agent-eval/history-accounting.mjs';

const totalOf = turns => Object.values(turns).reduce((sum, count) => sum + count, 0);

test('直接重算、凭回执核对和无法重算的轮次互斥，附加业务核对不重复计数', () => {
  const history = {
    userTurnsOrRuns: 781,
    ruleReplay: { matched: 13, matchedWithHistoricalDate: 3, differentOnCurrentSnapshot: 44, unavailableModelOrUnpaired: 53 },
    unavailableTurns: { businessTableLacksFullInputOrIndependentOracle: 632, originalFormOrModeNotRetained: 24, notGenerated: 1 },
    recordedReplay: {
      'requirement.impact': { legacyNoReceipt: 20, reconstructed: 2 },
      'ops.brief': { legacyNoReceipt: 37, basisChanged: 1 },
      'application.deadlines': { legacyNoReceipt: 18, reconstructed: 1, basisReconstructed: 1 },
      'version.check': { legacyNoReceipt: 17, basisChanged: 2, reconstructed: 1, permissionChanged: 1 },
      'cost.period': { legacyNoReceipt: 21, reconstructed: 2 },
    },
    businessReplay: { 'product-version-planning': { legacyNoReceipt: 10, recordedBasisMatched: 3 } },
    runFingerprint: { matched: 43 },
    runBasisReplay: { matched: 7, differentOnCurrentSnapshot: 8 },
  };
  const before = structuredClone(history);
  const report = summarizeHistoryCoverage(history);
  assert.deepEqual(history, before);
  assert.equal(report.total, 781);
  assert.equal(report.discrepancy, 0);
  assert.deepEqual(report.directRule, { compared: 60, matched: 16, different: 44 });
  assert.deepEqual(report.receiptCounts, { reconstructed: 6, basisReconstructed: 1, basisChanged: 3, permissionChanged: 1 });
  assert.equal(report.attribution.legacyMissingReceipt, 44);
  assert.equal(report.attribution.basisChanged, 3);
  assert.equal(report.attribution.permissionChanged, 1);
  assert.equal(report.attribution.calculationChanged, 0);
  assert.deepEqual(report.turns, { ...history.ruleReplay, ...history.unavailableTurns, byReceipt: 11 });
  assert.equal(totalOf(report.turns), report.total);
});

test('演示库两轮旧记录已由规则重算，缺回执不另计', () => {
  const report = summarizeHistoryCoverage({
    userTurnsOrRuns: 10, ruleReplay: { matched: 2 },
    unavailableTurns: { businessTableLacksFullInputOrIndependentOracle: 7, originalFormOrModeNotRetained: 1 },
    recordedReplay: { 'requirement.impact': { legacyNoReceipt: 2 } },
  });
  assert.deepEqual(report.directRule, { compared: 2, matched: 2, different: 0 });
  assert.deepEqual(report.receiptCounts, {});
  assert.equal(report.turns.byReceipt, 0);
  assert.equal(totalOf(report.turns), 10);
  assert.equal(report.discrepancy, 0);
});

test('汇总缺项或额外答复导致计数不符时明示差额，不推断回执归属', () => {
  const base = { userTurnsOrRuns: 3, ruleReplay: { matched: 1 }, unavailableTurns: { invalidStoredShape: 1 } };
  const missing = summarizeHistoryCoverage(base);
  assert.equal(missing.discrepancy, -1);
  assert.equal(missing.turns.unclassified, 1);
  assert.equal(missing.turns.byReceipt, 0);
  const extra = summarizeHistoryCoverage({ ...base, recordedReplay: { 'ops.brief': { evidenceMissing: 2 } } });
  assert.equal(extra.discrepancy, 1);
  assert.equal(extra.receiptCounts.evidenceMissing, 2);
  assert.equal(extra.turns.byReceipt, 0);
  assert.equal(extra.turns.unclassified, 1);
  assert.equal(totalOf(extra.turns), extra.total);
  const inconsistent = summarizeHistoryCoverage({ ...base, userTurnsOrRuns: 1 });
  assert.equal(inconsistent.discrepancy, 1);
  assert.equal(inconsistent.turns.unclassified, 1);
  assert.equal(totalOf(inconsistent.turns), inconsistent.total);
});
