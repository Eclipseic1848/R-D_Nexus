import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeLive } from '../scripts/agent-eval/live.mjs';

test('真实模型评测保留每次采样结果，逐题判定稳定性', () => {
  const observe = (trial, id, passed, elapsedMs) => ({ trial, id, passed, elapsedMs,
    expectation: id, failureType: passed ? undefined : '业务预期不符' });
  const first = [observe(1, '可读原件', true, 500), observe(1, '缺依据', false, 1000)];
  const second = [observe(2, '可读原件', true, 1600), observe(2, '缺依据', true, 2000)];
  const report = summarizeLive([first, second]);
  assert.equal(report.passed, 3);
  assert.equal(report.total, 4);
  assert.equal(report.stableCases, 1);
  assert.equal(report.p50Ms, 1000);
  assert.equal(report.p95Ms, 2000);
  assert.deepEqual(report.failures, { 业务预期不符: 1 });
  assert.equal(report.results[1].trial, 1);
  assert.throws(() => summarizeLive([first, [second[0], second[0]]]), /案例清单不一致/u);
  assert.throws(() => summarizeLive([first, [{ ...second[0], expectation: '变化' }, second[1]]]), /业务预期不一致/u);
});
