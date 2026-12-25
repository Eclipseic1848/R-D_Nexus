import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { archiveInputs, replayArchive } from '../../scripts/agent-eval/archived-cases.mjs';
import { generalizationCases, registeredInput } from '../../scripts/agent-eval/registered-generalization.mjs';

test('历史首问和续问题都保留，摘要和原来分别生成时一致', () => {
  const task = 'requirement.impact';
  const history = { byType: { ['workflow/' + task]: { valid: 1, rows: 1, turns: 2 } } };
  const union = new Map(generalizationCases(task, null, true).map(row => [row.id, registeredInput(task, row).inputDigest]));
  assert.equal(union.size, 41);
  for (const input of [history, undefined]) {
    for (const row of generalizationCases(task, input)) assert.equal(union.get(row.id), registeredInput(task, row).inputDigest);
  }
});

test('同编号的旧版实参独立重算，缺少输入、旧成绩和篡改样本不计作本轮通过', async () => {
  const taskType = 'department.weekly-effort';
  const category = '已确认';
  const make = hours => {
    const sample = { title: '周末核对', day: '2024-02-29', end: '2024-03-04', hours, crossWeek: false };
    const inputDigest = createHash('sha256').update(JSON.stringify({ taskType, category, sample })).digest('hex');
    return { id: taskType + '/泛化-v1/周末核对', method: '业务执行器', dataset: 'generalization',
      taskType, category, sample, inputDigest, passed: true };
  };
  const old = make(1.5), next = make(2);
  const missing = { ...make(3), method: '隔离 HTTP' };
  const archive = archiveInputs([{ cases: [old, next] }, { cases: [old, missing] }]);
  assert.equal(archive.cases.length, 3);
  assert.ok(!JSON.stringify(archive).includes('passed'));
  const result = await replayArchive(archive, [{ ...next, passed: false }]);
  assert.equal(result.total, 3);
  assert.equal(result.reused, 1);
  assert.equal(result.failed[0].inputDigest, next.inputDigest);
  assert.equal(result.missing[0].inputDigest, missing.inputDigest);
  assert.equal(result.replayed[0].inputDigest, old.inputDigest);
  assert.equal(result.passed, 1);
  old.sample.hours = 4;
  await assert.rejects(replayArchive(archive, []), /输入摘要不符/u);
});
