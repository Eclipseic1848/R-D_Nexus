import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createModelSettings, selectedModel } from '../../server/assistants/model-settings.ts';
import { fixtures, score, compareModels, summarize } from '../../scripts/agent-eval/model-comparison.mjs';

test('评测选型只在当前异步调用生效，正常请求和配置版本不变', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const settings = createModelSettings(db);
  const before = settings.describe();
  const probe = async () => { await Promise.resolve(); return selectedModel().model; };
  assert.deepEqual(await Promise.all([settings.run(probe, 'qwen'), settings.run(probe)]), [before.qwen, before.deepseek]);
  assert.deepEqual(settings.describe(), before);
});

function sample(fixture) {
  return { analysis: { requirements: fixture.expected.map(({ title, id }) => {
    const text = fixture.materials.find(m => m.id === id).text;
    return { title, acceptanceCriteria: text, evidence: [{ sourceId: id, quote: text }] };
  }) } };
}

test('独立标准检查拆项、原文及数值，不接受串题、错版、额外条目或编造成本', () => {
  for (const fixture of fixtures) {
    const correct = sample(fixture);
    assert.equal(score(fixture, correct).passed, true, fixture.id);
    const row = correct.analysis.requirements[0];
    for (const patch of [{ evidence: [] }, { title: '另一项' }, { acceptanceCriteria: '任意内容' },
      { cost: '100' }, { evidence: [{ ...row.evidence[0], quote: '未提供' }] }]) {
      const changed = structuredClone(correct);
      Object.assign(changed.analysis.requirements[0], patch);
      assert.equal(score(fixture, changed).passed, false);
    }
    correct.analysis.requirements.push(row);
    assert.equal(score(fixture, correct).passed, false);
  }
});

test('相同题组交错执行，保留失败轮，区分稳定正确、稳定错误与样本不足', async () => {
  let called = 0;
  const run = async (provider, fixture) => {
    called++;
    if (called === 1) throw Error('不应写入回执的私密原文');
    return { result: provider === 'deepseek' ? sample(fixture) : { analysis: { requirements: [] } },
      usage: { calls: 2, totalTokens: 500 } };
  };
  await assert.rejects(compareModels({ messages: 29, run }));
  assert.equal(called, 0);
  const rows = await compareModels({ messages: 30, run });
  assert.equal(called, 30);
  assert.deepEqual(rows.slice(0, 2).map(x => x.provider), ['deepseek', 'qwen']);
  assert.deepEqual(rows.slice(10, 12).map(x => x.provider), ['qwen', 'deepseek']);
  assert.ok(!JSON.stringify(rows).includes('私密原文'));
  const { deepseek, qwen } = summarize(rows);
  assert.equal(deepseek.passed, 14);
  assert.equal(deepseek.stableCorrect, 4);
  assert.equal(deepseek.stableWrong, 0);
  assert.equal(qwen.stableWrong, 5);
  assert.equal(summarize(rows.slice(0, 2)).qwen.stableWrong, 0);
  assert.equal(qwen.calls, 30);
});
