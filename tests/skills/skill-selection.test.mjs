import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseTurnSkills } from '../../server/skills/skill-selection.mjs';

const candidates = Array.from({ length: 12 }, (_, i) => ({
  id: 128 - i, name: '核对方法' + (i + 1), description: '核对第' + (i + 1) + '批材料',
}));
const message = '请只核对第二批与第十二批，不要使用第一批。';
const choose = (value, assistantKey = 'analysis') => chooseTurnSkills(candidates, { message, assistantKey }, {
  run: async () => ({ value }),
});

test('需求分析只选本轮候选中明确返回的编号，顺序按候选名单，重复编号只取一次', async () => {
  let calls = 0;
  const result = await chooseTurnSkills(candidates, { message }, { run: async ({ input, systemPrompt }) => {
    calls++;
    assert.match(systemPrompt, /明确排除/u);
    assert.deepEqual(input.candidates[11], { ref: 'M12', name: '核对方法12', description: '核对第12批材料' });
    return { value: { selected: ['M12', 'M2', 'M12'] } };
  } });
  assert.deepEqual(result, { ids: [127, 117] });
  assert.equal(calls, 1);
  assert.deepEqual(await choose({ selected: [], question: '请问核对哪批？还要确认范围吗？' }),
    { ids: [], question: '请问核对哪批？', runtime: undefined });
  assert.deepEqual(await choose({ uses: candidates.map((_, i) => i === 1) }), { ids: [127] });
});

test('缺项、错位、未知编号或类型错误不猜选、不将无效结果中的追问交给用户', async () => {
  for (const value of [{}, { selected: 'M2' }, { selected: [127] }, { selected: ['M2', 'M13'] },
    { selected: [false] }, { selected: ['M2'], uses: candidates.map(() => false) },
    { uses: [true, false] }, { uses: candidates.map((_, i) => i === 0 ? 'false' : true) }]) {
    assert.deepEqual(await choose({ ...value, question: '无效返回中的追问？' }), { ids: [] });
  }
});

test('仅需求分析对选用格式错误继续办理，保留其他助手校验和真实服务错误', async () => {
  await assert.rejects(choose({ uses: [true] }, 'project-planning'), { status: 502 });
  await assert.rejects(choose({ selected: ['M2'] }, 'project-planning'), { status: 502 });
  const fail = (code, assistantKey = 'analysis') => chooseTurnSkills(candidates, { message, assistantKey }, {
    run: async () => { throw Object.assign(new Error(code), { code }); },
  });
  assert.deepEqual(await fail('invalid_model_result'), { ids: [] });
  await assert.rejects(fail('invalid_model_result', 'project-planning'), { code: 'invalid_model_result' });
  for (const code of ['model_refusal', 'provider_transient', 'AbortError']) await assert.rejects(fail(code), { code });
});
