import test from 'node:test';
import assert from 'node:assert/strict';
import { qualitySummary, financialGroups } from '../src/metrics.js';

test('六用例四通过一失败一未执行，按时间先后采用最新结果', () => {
  const records = [{ id: 'p', type: 'TestPlan', data: { planCase: ['1', '2', '3', '4', '5', '6', '1'] } }, { id: 'e', type: 'TestExecution', data: { executionPlan: 'p' } }, ...['Pass', 'Pass', 'Pass', 'Pass', 'Fail'].map((resultCode, i) => ({ id: `r${i}`, type: 'TestResult', data: { resultOfExecution: 'e', resultForCase: `${i + 1}`, resultCode, recordedAt: '2026-11-10T10:00:00Z' } }))];
  const value = qualitySummary(records, 'p');
  assert.equal(value.total, 6); assert.equal(value.executed, 5); assert.equal(value.passRate, .8); assert.equal((value.coverage * 100).toFixed(1), '83.3'); assert.equal(value.notRun, 1);
  records.push({ id: 'r-new', type: 'TestResult', data: { resultOfExecution: 'e', resultForCase: '1', resultCode: 'Blocked', recordedAt: '2026-11-10T04:00:00-08:00' } });
  assert.equal(qualitySummary(records, 'p').passed, 3); assert.equal(qualitySummary(records, 'p').blocked, 1);
});
test('原始成本与分摊以及不同币种独立分组', () => {
  const groups = financialGroups([{ id: 'a', type: 'CostRecord', data: { amount: 1000, currency: 'CNY' } }, { id: 'b', type: 'CostAllocation', data: { amount: 600, currency: 'CNY' } }, { id: 'c', type: 'CostAllocation', data: { amount: 400, currency: 'CNY' } }, { id: 'd', type: 'CostRecord', data: { amount: 100, currency: 'USD' } }]);
  assert.equal(groups.length, 3); assert.deepEqual(groups.map(g => g.amount), [1000, 1000, 100]);
});
