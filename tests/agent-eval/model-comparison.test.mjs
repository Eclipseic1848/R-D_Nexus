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
  assert.deepEqual(await Promise.all([settings.run(probe, 'qwen', 'qwen4-max'), settings.run(probe, 'qwen'), settings.run(probe)]),
    ['qwen4-max', before.qwen, before.deepseek]);
  assert.throws(() => settings.run(probe, 'deepseek', 'qwen4-max'), { status: 400 });
  assert.deepEqual(settings.describe(), before);
});

function sample(fixture) {
  return { analysis: { requirements: fixture.expected.map(({ title, id }) => {
    const text = fixture.materials.find(m => m.id === id).text;
    return { title, acceptanceCriteria: text, evidence: [{ sourceId: id, quote: text }] };
  }) } };
}

test('模型超时、拒答、超出执行预算、网络和解析异常分别记账，不泄露错误正文或跳过失败轮', async () => {
  const codes = ['invalid_model_result', 'model_refusal', 'budget_exceeded', 'provider_transient', 'other', 'other'];
  const rows = await compareModels({ messages: 6, run: async () => {
    const code = codes.shift();
    throw Object.assign(Error('非公开内容'), { code, status: codes.length ? 502 : 504 });
  } });
  assert.deepEqual(rows.map(r => r.failureStage), ['parse', 'refusal', 'budget', 'transport', 'response', 'timeout']);
  assert.equal(rows.filter(r => !r.passed).length, 6);
  assert.ok(!JSON.stringify(rows).includes('非公开内容'));
});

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

test('指定三款型号逐题轮换，失败也归入原型号，两款百炼模型不合并计分', async () => {
  const models = ['deepseek-flash', 'qwen-plus', 'qwen4-max'];
  let calls = 0;
  const run = async (provider, fixture, model) => {
    calls++;
    if (model === 'qwen4-max' && fixture.id === 'split') throw Error('无可评分结果');
    return { result: { ...sample(fixture), model } };
  };
  for (const invalid of [models.slice(1), [...models, 'unknown'], ['qwen-plus', 'qwen-plus', 'qwen-max'],
    ['deepseek-flash', 'qwen-plus', 'unknown']]) {
    await assert.rejects(compareModels({ messages: 45, models: invalid, run }));
  }
  assert.equal(calls, 0);
  const rows = await compareModels({ messages: 45, models, run });
  assert.equal(calls, 45);
  for (const { id } of fixtures) {
    const group = rows.filter(r => r.task === id);
    assert.equal(new Set(group.map(r => r.material)).size, 1);
    assert.equal(new Set(group.map(r => [r.round, r.target].join())).size, 9);
    for (let position = 0; position < 3; position++) {
      assert.deepEqual(new Set(group.filter((_, i) => i % 3 === position).map(r => r.target)), new Set(models));
    }
  }
  assert.ok(rows.every(r => r.provider === (r.target === 'deepseek-flash' ? 'deepseek' : 'qwen')));
  const summary = summarize(rows);
  assert.equal(summary['qwen-plus'].passed, 15);
  assert.equal(summary['qwen4-max'].passed, 12);
  assert.equal(summary['qwen4-max'].stableCorrect, 4);
  assert.equal(summary['qwen4-max'].failedRequests, 3);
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
