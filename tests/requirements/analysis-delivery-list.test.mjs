import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';

const split = { id: 'split', slug: 'requirement-decomposition' };
const match = { id: 'match', slug: 'capability-matching' };
const tool = '采购档案检索工具，须支持按编号检索。';
const data = '交付 320 条档案数据，完整率不低于 96%。随数据交付一份核验报告。';
const order = { id: 'terms', materialId: 'order', sourceName: '档案采购书.txt', locator: '第 1–6 行',
  text: ['档案采购书', '一、范围', '下列两项独立验收。', tool, '二、数据要求', data].join('\n') };
const v1 = { id: 'old', materialId: 'v1', sourceName: '检索V1手册.txt', text: '第 2 节 不支持按编号检索。' };
const v2 = { id: 'new', materialId: 'v2', sourceName: '检索V2手册.txt', text: '第 3 节 支持按编号检索。' };
const initial = { id: 'q1', role: 'user', content: '拆分采购需求，逐项对照 V1 手册，列出交付清单和出处。', materialIds: ['order', 'v1'] };
const change = { id: 'q2', role: 'user', content: 'V1 手册已作废。只按新手册重新核对，保留原需求边界。', materialIds: ['v2'] };

function assess(manual, terms = order, clause = data) {
  const reference = quote => ({ sourceId: terms.id, fields: ['scope', 'acceptanceCriteria'], quote });
  return [
    { title: '档案检索工具', scope: tool, acceptanceCriteria: '按编号检索',
      capability: manual === v1 ? '✗ 明确不支持，见第 2 节。' : '✓ 满足，见第 3 节。',
      evidence: [reference(tool), { sourceId: manual.id, fields: ['capability'], quote: manual.text }] },
    { title: '档案数据交付', scope: clause, acceptanceCriteria: clause, capability: '？ 待核实', evidence: [reference(clause)] },
  ];
}

function analyze(input, requirements, reply, loaded = input.skills) {
  return analyzeRequirement(input, { run: async () => ({
    value: { reply, analysis: { requirements, summary: reply } }, runtime: { skillLoads: loaded },
  }) });
}

const firstTurn = { messages: [initial], materials: [order, v1], skills: [split, match] };
const followUp = first => ({
  messages: [initial, { role: 'assistant', content: first.reply }, change],
  materials: [order, v1, v2], skills: [match], previousAnalysis: first.analysis,
});

test('拆分未返回清单、换版只返回判断时，两轮都列出主交付和随附文档的真实行号', async () => {
  const first = await analyze(firstTurn, assess(v1), '第 2 节明确不支持按编号检索。');
  const next = await analyze(followUp(first), assess(v2), '第 3 节已支持按编号检索。');
  assert.equal(first.analysis.requirements.length, 2);
  const boundary = result => result.analysis.requirements.map(({ id, acceptanceCriteria }) => ({ id, acceptanceCriteria }));
  assert.deepEqual(boundary(next), boundary(first));
  for (const { analysis } of [first, next]) {
    assert.deepEqual(analysis.requirements.map(r => r.evidence.find(e => e.sourceId === order.id).locator),
      ['第 4 行', '第 6 行']);
  }
  for (const { reply } of [first, next]) {
    assert.match(reply, /交付清单/u);
    const rows = reply.slice(reply.indexOf('交付清单')).split('\n').filter(line => /第\s*6\s*行/u.test(line));
    assert.ok(rows.some((line, i) => /320\s*条/u.test(line)
      && rows.some((other, j) => i !== j && other.includes('核验报告'))), reply);
  }
});

test('换版同时更换采购范围时，不沿用旧清单中的数量和随附义务', async () => {
  const first = await analyze(firstTurn, assess(v1), '交付清单：\n- 320 条档案数据\n- 核验报告一份');
  const revised = '交付 40 条档案数据。';
  const replacement = { ...order, id: 'new-terms', materialId: 'revised', text: order.text.replace(data, revised) };
  const input = followUp(first);
  input.messages[2] = { ...change, content: 'V1 手册已作废。按新手册重新核对，按新采购书替换交付范围，取消核验报告并更新交付清单。', materialIds: ['v2', 'revised'] };
  input.materials.push(replacement);
  input.skills = [split, match];
  const next = await analyze(input, assess(v2, replacement, revised), '交付清单：\n- 40 条档案数据');
  assert.match(next.reply, /40\s*条/u);
  assert.doesNotMatch(next.reply, /320|核验报告/u);
});

test('未启用或未实际读取技能时保留普通答复', async () => {
  const reply = '仍需核对数据样本。';
  for (const skills of [[], [split, match]]) {
    const result = await analyze({ ...firstTurn, skills }, assess(v1), reply, []);
    assert.equal(result.reply, reply);
  }
});

test('带编号的原清单在判断纠正后保留，不复制后一节结论', async () => {
  const reply = '核对完成。\n\n二、交付清单\n- 配套说明一册\n\n三、核对结论\n原来第 9 节的判断。';
  const result = await analyze({ ...firstTurn, skills: [match] }, assess(v1), reply);
  assert.match(result.reply, /交付清单[\s\S]*配套说明一册/u);
  assert.doesNotMatch(result.reply, /第 9 节/u);
});

test('换版缺少原采购引文时按未变编号回查，来源不可用时不沿用旧内容', async () => {
  const first = await analyze(firstTurn, assess(v1), '第 2 节明确不支持按编号检索。');
  const next = assess(v2).map(item => ({ ...item, evidence:item.evidence.filter(e=>e.sourceId===v2.id) }));
  const input = followUp(first);
  const result = await analyze(input, next, '按第 3 节更新。');
  assert.match(result.reply, /交付清单[\s\S]*核验报告.*第 6 行/u);
  const missing = await analyze({ ...input, materials:[v1,v2] }, next, '按第 3 节更新。');
  assert.doesNotMatch(missing.reply, /核验报告|第 6 行/u);
});

test('仅拆分时重复的引文不猜具体行，长答复保留交付项且不重复标题', async () => {
  const repeated = { ...order, text:order.text.replace('二、数据要求',data) };
  const raw = '对照结果。'.repeat(995) + '\n交付清单：\n- 档案数据';
  const result = await analyze({ ...firstTurn, skills:[split], materials:[repeated] }, assess(v1,repeated), raw);
  assert.ok(result.reply.length<=5000);
  assert.equal(result.reply.match(/交付清单/gu)?.length,1);
  assert.match(result.reply,/核验报告.*第 1–6 行/u);
  assert.doesNotMatch(result.reply,/第 [56] 行/u);
});
