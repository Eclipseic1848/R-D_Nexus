import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import archived from '../../docs/agent-eval/助手评测数据-20261201.json' with { type: 'json' };
import { contractComparisonCases } from '../../scripts/agent-eval/contract-comparison-cases.mjs';
import { registeredContexts } from '../../scripts/agent-eval/registered-fixtures.mjs';
import { registeredHoldouts } from '../../scripts/agent-eval/registered-holdout.mjs';
import { generalizationCases, registeredInput } from '../../scripts/agent-eval/registered-generalization.mjs';
import { variants } from '../../scripts/agent-eval/registered.mjs';

const tasks = Object.keys(registeredContexts);
const categories = new Set(['正常变体', '边界值', '缺失参数', '多余参数', '类型错误', '约束违反', '组合任务', '对抗性输入']);

test('各通用能力新增四十个独立输入，八类均覆盖，不与原题或留出组重合', () => {
  const holdouts = [...registeredHoldouts()];
  const seen = new Set();
  for (const taskType of tasks) {
    const originals = [...variants(taskType), ...holdouts.map(group => group.caseFor(taskType))];
    if (taskType === 'contract.quote-diff') originals.push(...contractComparisonCases().cases);
    for (const row of originals) seen.add(registeredInput(taskType, row).inputDigest);
  }
  for (const taskType of tasks) {
    const rows = generalizationCases(taskType, archived.historical);
    assert.equal(rows.length, 40);
    assert.deepEqual(rows, generalizationCases(taskType, archived.historical));
    assert.deepEqual(new Set(rows.map(row => row.category)), categories);
    assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
    assert.equal(new Set(rows.filter(row => row.statuses[0] === 200).map(row => row.i)).size, 8);
    for (const row of rows) {
      assert.equal(row.dataset, 'generalization');
      const { inputDigest } = registeredInput(taskType, row);
      assert.match(inputDigest, /^[a-f0-9]{64}$/u);
      assert.ok(!seen.has(inputDigest), taskType + '/' + row.id);
      seen.add(inputDigest);
    }
  }
});

test('历史只按有效轮次和会话数选择形态，摘要绑定首问和续问，忽略历史原件和动态编号', () => {
  const task = 'knowledge.search';
  const build = (turns, privateData) => generalizationCases(task, {
    byType: { ['workflow/' + task]: { valid: 1, rows: 1, turns, privateData } },
  }).find(row => row.fromHistory);
  const first = build(1, '示例甲');
  const follow = build(2, '示例乙');
  assert.ok(first.independent && follow.followUp);
  assert.deepEqual(follow, build(5, '示例丙'));
  const { request, first: opening, inputDigest } = registeredInput(task, follow);
  const payload = { first: opening, request: { ...request, threadId: '$first.id', previousMessageId: '$first.reply' } };
  assert.equal(inputDigest, createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
  assert.notEqual(inputDigest, registeredInput(task, { ...follow, firstMessage: '换一个首问' }).inputDigest);
  assert.notEqual(inputDigest, registeredInput(task, { ...follow, overrides: { ...follow.overrides, sourceOnly: true } }).inputDigest);
  assert.notEqual(inputDigest, registeredInput(task, { ...follow, stale: true }).inputDigest);
});
