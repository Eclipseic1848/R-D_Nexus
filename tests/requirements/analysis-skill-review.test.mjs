import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';

const match = { id: 'm', slug: 'capability-matching', name: '需求匹配' };
const split = { id: 'd', slug: 'requirement-decomposition', name: '需求拆分' };
const old = { id: 'old', materialId: 'first', sourceName: '归档平台V3手册.txt', text: '归档平台 V3 支持批量导出' };
const current = { id: 'new', materialId: 'latest', sourceName: '归档平台V4手册.txt', text: '归档平台 V4 支持批量导入' };
const spec = { id: 'spec', materialId: 'order', sourceName: '采购要求.txt', text: '交付 800 件，合格率不低于 95%' };
const initial = { role: 'user', id: 'q1', content: '分析归档能力', materialIds: ['first','order'] };
const changed = { role: 'user', id: 'q2', content: 'V3 手册已作废。请只按新手册复核并更新全部结论。', materialIds: ['latest'] };
const proof = (source, fields = ['capability']) => ({ sourceId: source.id, quote: source.text, fields });
const supported = { id: 'a', title: '批量导出', capability: '✓ 满足（1/1），旧版支持导出。', evidence: [proof(old)] };
const previousAnalysis = { requirements: [supported] };

async function review(items, { messages = [initial, changed], skills = [match], loaded = skills,
  reply = '导出仍为满足。', inspect, materials = [spec,old,current] } = {}) {
  return analyzeRequirement({ messages, materials, skills, previousAnalysis }, { run: async request => {
    inspect?.(request);
    return { value: { reply, analysis: { summary: reply, requirements: items } },
      runtime: { skillLoads: loaded } };
  } });
}

test('换版只允许新产品证据，保留采购依据、有效结论和原条目编号', async () => {
  const items = [{ ...supported, evidence: [proof(old),proof(spec,['scope'])] },
    { title: '批量导入', capability: '✓ 满足（1/1），支持导入。', evidence: [proof(current)] }];
  const { reply, analysis } = await review(items);
  const [a,b] = analysis.requirements;
  assert.equal(a.id, 'a');
  assert.match(a.capability, /待核实/);
  assert.deepEqual(a.evidence.map(e=>e.sourceId), ['spec']);
  assert.equal(b.capability, items[1].capability);
  assert.doesNotMatch(reply + analysis.summary, /导出仍为满足/);
  assert.match(reply, /批量导出.*待核实/);
  assert.equal(previousAnalysis.requirements[0].capability, supported.capability);
});

test('作废效力延续到下一轮，旧引文缺失时也不能保留肯定判断', async () => {
  const messages = [initial, changed, { role:'user', id:'q3', content:'再检查一次并更新评估' }];
  for (const materials of [[spec,old,current],[spec,current]]) {
    const result = await review([supported], { messages, materials });
    assert.match(result.analysis.requirements[0].capability, /待核实/);
    assert.equal(result.analysis.requirements[0].evidence.length, 0);
  }
});

test('补充或对照手册不等于作废旧版，不影响其他技能、未加载及普通分析', async () => {
  for (const options of [{ messages: [initial, { ...changed, content:'对照两个版本，旧版手册未作废' }] },
    { messages:[initial,{ ...changed,content:'补充新手册，原版继续适用' }] }, { skills:[] }, { loaded:[] }, { skills:[split] }]) {
    const { analysis } = await review([supported], options);
    assert.equal(analysis.requirements[0].capability, supported.capability);
    assert.equal(analysis.requirements[0].evidence[0].sourceId, old.id);
  }
});

test('基础能力与独立条件按同一分母核对，缺证、部分支持和明确反证相互区分', async () => {
  for (const [input, level] of [
    ['△ 部分满足，必需条件支持数 0/1，导出无证据。','待核实'],
    ['△ 部分满足（1/1 匹配条件未证实）','待核实'],
    ['✓ 满足（1/2），只证实了导入。','部分满足'],
    ['△ 部分满足（1/2），支持导入，导出未说明。','部分满足'],
    ['△ 部分满足（已证实 1/1 项），仍有缺口。','待核实'],
    ['✗ 明确不支持（0/1），手册明确排除。','明确不支持'],
    ['？ 待核实，证据相互冲突。','待核实'],
  ]) {
    const { analysis } = await review([{...supported,capability:input}], { messages: [initial] });
    assert.ok(analysis.requirements[0].capability.includes(level), input);
  }
});

test('拆分要求的精确数量与门槛在答复和评估中一致，估算和原话不变', async () => {
  const reply = '清点交付量 ≥ 800 件，合格率 ≥ 95%';
  const item = {title:'提交成果', scope: reply, acceptanceCriteria:reply, feasibility:'预计至少 800 件', evidence:[proof(spec,['scope','acceptanceCriteria'])]};
  const result = await review([item],{skills:[split],reply});
  const first = result.analysis.requirements[0];
  for (const text of [result.reply,result.analysis.summary,first.scope,first.acceptanceCriteria]) {
    assert.equal(text,'清点交付量 800 件，合格率 ≥ 95%');
  }
  assert.equal(first.feasibility,item.feasibility);
  assert.equal(first.evidence[0].quote,spec.text);
  assert.equal((await review([item],{skills:[],reply})).reply,reply);
});
test('只撤回点名产品，其他产品同版本、后来补交的同版本资料仍有效', async () => {
  const other = { id: 'ref', materialId: 'other', sourceName: '数据平台V3手册.txt', text:'数据平台 V3 支持导入' };
  const later = { id: 'next', materialId: 'later', sourceName: '归档平台V3手册.txt', text:'归档平台 V3 修订后支持预览' };
  const messages = [{...initial,materialIds:['first','other']},{...changed, content: '归档平台V3手册.txt已作废。'},
    {role:'user',id:'after',content:'补充修订后的材料',materialIds:['later']}];
  const {analysis} = await review([supported, ...[other,later].map(source=>({title:source.text, capability:'✓ 满足（1/1）',evidence:[proof(source)]}))],
    {messages,materials:[old,current,other,later]});
  assert.deepEqual(analysis.requirements.map(item=>item.capability[0]),['？','✓','✓']);
});

test('不能把日期、服务时间或比较版本的指令当作判定条件', async () => {
  const messages = [initial,{...changed,content:'不要只采用新手册，请对照新旧版本。'}];
  for (const capability of ['✓ 满足，已有2026/12/01的报告（1/1）','✓ 满足，提供7/24服务（1/1）']) {
    const {analysis} = await review([{...supported,capability}], {messages});
    assert.equal(analysis.requirements[0].capability,capability);
  }
});

test('校正一项能力后保留交付清单、适用出处及其他需求', async () => {
  const reply = '满足两项。\n\n**交付清单**\n\n- 工具一套\n- 质检报告一份\n\n**能力判断**\n\n导出仍为满足。';
  const {reply:actual} = await review([supported,{title:'预览',capability:'✓ 满足（1/1）',evidence:[proof(current)]}],{reply});
  assert.match(actual,/交付清单[\s\S]*质检报告一份/);
  assert.match(actual,/预览.*归档平台V4手册/);
  assert.doesNotMatch(actual,/导出仍为满足/);
});

test('引用从数量开始时仍按原句判断是否有下限', async () => {
  const limit = { ...spec, text: '交付至少 800 件，合格率不低于 95%' };
  const item = {title:'交付',scope:'交付 ≥ 800 件',evidence:[{...proof(limit,['scope']),quote:'800 件'}]};
  const result = await review([item],{skills:[split],reply:item.scope,materials:[limit]});
  assert.equal(result.reply,item.scope);
});
