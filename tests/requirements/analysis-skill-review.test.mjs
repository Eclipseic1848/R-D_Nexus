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
  reply = '导出仍为满足。', previous = previousAnalysis.requirements, inspect, materials = [spec,old,current] } = {}) {
  return analyzeRequirement({ messages, materials, skills, previousAnalysis: { requirements: previous } }, { run: async request => {
    inspect?.(request);
    return { value: { reply, analysis: { summary: reply, requirements: items } },
      runtime: { skillLoads: loaded } };
  } });
}

test('数据交付缺证时，首轮和换版都不把工具功能列为依据，同一引文仍可证明工具需求', async () => {
  const order = { ...spec, text: '须交付 800 条清洗数据，随附质检报告。' };
  const manual = { ...current, text: '第 1 节 平台支持导出数据。\n第 2 节 软件可自动生成质检报告。' };
  const data = { id: 'd', title: '清洗数据交付', acceptanceCriteria: order.text,
    capability: '？ 待核实（已证实 0/2 项），见第 1 节、第 2 节。', evidence: [
      proof(order, ['scope', 'acceptanceCriteria']), proof(manual),
    ] };
  const tool = { title: '数据交付管理工具', capability: '✓ 满足（已证实 2/2 项）', evidence: [proof(manual)] };
  for (const options of [{ messages: [initial], previous: [] }, { previous: [data] }]) {
    const result = await review([data, tool], { ...options, materials: [order, manual],
      reply: '清洗数据交付依据第 1 节和第 2 节。' });
    const [delivery, feature] = result.analysis.requirements;
    assert.deepEqual(delivery.evidence.map(e => e.sourceId), [order.id]);
    assert.deepEqual(delivery.evidence[0].fields, ['scope', 'acceptanceCriteria']);
    assert.match(delivery.capability, /待核实.*0\/2/u);
    assert.doesNotMatch(delivery.capability, /第 [12] 节/u);
    for (const text of [result.reply, result.analysis.summary]) {
      const line = text.split('\n').find(l => l.includes(data.title));
      assert.match(line, /待核实/u);
      assert.doesNotMatch(line, /手册|依据|第 [12] 节/u);
    }
    assert.equal(feature.evidence[0].quote, manual.text);
    assert.equal(feature.capability, tool.capability);
  }
});

test('数据项只去掉无关能力引用，同一材料的供货、质检与拒供说明均保留', async () => {
  const clauses = ['软件支持查询档案。', '团队可提供 800 条清洗数据。', '质检记录显示抽检合格率为 99%。',
    '仅提供工具，不承接数据标注服务。', '工具厂商明确不提供质检报告。',
    '工具厂商承诺每批出具一份质检报告。', '本公司提供标注工具，不含数据服务。', '工具厂商每天可标注 800 条实体数据。',
    '软件支持导出，同时承诺按批出具质检报告。', '工具支持在线编辑，不承担数据标注服务。'];
  const manual = { ...old, text: clauses.join('\n') };
  const item = { title: '标注数据集及质检报告', acceptanceCriteria: '提交标注数据集和质检报告',
    capability: '？ 待核实，供货说明与服务限制有冲突。', evidence: clauses.map((quote, i) => ({
      ...proof(manual, i === 0 ? ['capability', 'description'] : ['capability']), quote,
    })) };
  const options = { messages: [initial], previous: [], materials: [manual] };
  const result = await review([item], options);
  const [data] = result.analysis.requirements;
  assert.deepEqual(data.evidence.filter(e => e.fields.includes('capability')).map(e => e.quote), clauses.slice(1));
  assert.deepEqual(data.evidence[0].fields, ['description']);
  assert.equal(data.capability, item.capability);
  const untouched = await review([item], { ...options, loaded: [] });
  assert.deepEqual(untouched.analysis.requirements[0].evidence[0].fields, ['capability', 'description']);
});

test('统计合格率的功能无法证明供货质量，明确的批次质检结果仍可引用', async () => {
  const item = { title: '训练样本', scope: '交付一批样本', capability: '✓ 满足（已证实 1/1 项）' };
  const inspect = async text => {
    const source = { ...old, text };
    const result = await review([{ ...item, evidence: [proof(source)] }],
      { messages: [initial], previous: [], materials: [source] });
    return result.analysis.requirements[0];
  };
  for (const feature of ['平台支持统计样本合格率，自动生成报告。', '供应商的工具支持导出 JSON。', '平台支持导出质检记录。']) {
    const unsupported = await inspect(feature);
    assert.equal(unsupported.evidence.length, 0, feature);
    assert.match(unsupported.capability, /待核实.*0\/1/u);
  }
  const record = '平台留存的批次质检报告显示该批样本合格率为 99%。';
  assert.equal((await inspect(record)).evidence[0].quote, record);
});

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

test('换版复核按编号比较四档结论，分母沿用未变的验收条件，单独列出新增项', async () => {
  const criteria = '支持批量导入；提供预检结果。';
  const past = [
    {...supported, acceptanceCriteria:'批量导出'},
    {id:'b',title:'导入',acceptanceCriteria:criteria,capability:'✗ 明确不支持（已证实 0/2 项）'},
    {id:'c',title:'报告',capability:'？ 待核实'},
  ];
  const next = [
    {...past[1],capability:'✓ 满足（已证实 1/1 项）',evidence:[proof(current)]},
    {...past[0],capability:'？ 待核实（已证实 0/1 项）',evidence:[]},
    {...past[2],capability:'？ 待核实，缺少记录'},
    {title:'索引',capability:'？ 待核实'},
  ];
  const {reply,analysis}=await review(next,{previous:past,reply:'仅一条改变。交付清单：一份报告。'});
  assert.match(analysis.requirements[0].capability,/部分满足.*1\/2/);
  assert.match(reply,/判断变化（2 项）[\s\S]*导入.*明确不支持.*部分满足[\s\S]*批量导出.*满足.*待核实/);
  assert.match(reply,/判断未变（1 项）[\s\S]*报告/);
  assert.match(reply,/首次评估（1 项）[\s\S]*索引/);
  assert.match(reply,/交付清单：一份报告/);
  assert.doesNotMatch(analysis.summary+reply,/仅一条改变|1\/1/);
});

test('换版从当前原文逐项核对，工具名称不证明同名功能，旧反证不抹去新支持', async () => {
  const title = '三维影像分割工具';
  const manual = { ...current, text: '第 1 节 三维影像分割工具支持 MPR 多平面重建。' };
  const last = { id: 'a', title, capability: '✗ 明确不支持（已证实 0/2 项）' };
  for (const [acceptanceCriteria, capability, mixed] of [
    ['1. 工具须支持三维影像分割；2. 工具须支持 MPR 多平面重建。', '？ 待核实。', false],
    ['须支持三维影像分割；须支持 MPR 多平面重建。两项条件分别验收。', '△ 部分满足（已证实 1/2 项）', true],
    ['1）须支持三维影像分割；2）须支持 MPR 多平面重建。', '✓ 满足（已证实 2/2 项）', false],
    ['须支持三维影像分割（该项为采购对象本身）；须支持 MPR 多平面重建。按采购书第 2 项独立验收。', '✓ 满足（已证实 2/2 项）', false],
    ['须支持三维影像分割；须支持 MPR 多平面重建。', '？ 待核实（已证实 0/2 项）', false],
  ]) {
    const prior = { ...last, acceptanceCriteria };
    const item = { ...prior, capability, evidence: [...(mixed ? [proof(old)] : []), proof(manual)] };
    const result = await review([item], { previous: [prior], materials: [old, manual] });
    const [card] = result.analysis.requirements;
    assert.deepEqual(card.evidence.map(e => e.sourceId), ['new']);
    for (const text of [card.capability, result.reply, result.analysis.summary]) {
      assert.match(text, /△ 部分满足（已证实 1\/2 项）.*MPR 多平面重建/u);
      assert.doesNotMatch(text, /已证实 [02]\/2/u);
    }
  }
});

test('明确反证不算支持，只有实际命中的必需条件才计入已证实数', async () => {
  const acceptanceCriteria = '须支持全文检索（该项为采购对象本身）；须支持批量导入。按采购书第 12 项独立验收。';
  for (const [text, count] of [
    ['第 2 节 归档工具仅支持目录检索，明确不支持全文检索。', '0/2'],
    ['第 2 节 归档工具仅支持批量导入，明确不支持全文检索。', '1/2'],
    ['第 2 节 归档工具支持批量导入，暂不支持全文检索。', '1/2'],
  ]) {
    const manual = { ...old, text };
    const item = { title: '全文检索工具', acceptanceCriteria, capability: '✗ 明确不支持（已证实 1/2 项）。全文检索有反证。',
      evidence: [proof(manual)] };
    const result = await review([item], { previous: [], messages: [initial], materials: [manual] });
    assert.equal(result.analysis.requirements[0].capability, '✗ 明确不支持（已证实 ' + count + ' 项）。全文检索有反证。');
    if (count === '0/2') assert.match(result.reply, /明确不支持.*已证实 0\/2/u);
  }
});

test('换版只按同一对象明确支持的独立条件计数，不从截断、限制、反证或变更的条件推断', async () => {
  const title = '全文检索工具';
  const prior = { id: 'a', title, acceptanceCriteria: '支持全文检索；支持批量导入。', capability: '✗ 明确不支持（已证实 0/2 项）' };
  const positive = '全文检索工具支持批量导入';
  const check = async (text, options = {}) => {
    const manual = { ...current, text };
    const evidence = [{ ...proof(manual, options.fields), quote: options.quote || text }];
    const item = { ...prior, capability: '？ 待核实', evidence, ...options.item };
    const result = await review([item], { previous: [prior], materials: [old, manual] });
    return result.analysis.requirements[0].capability;
  };
  assert.match(await check(positive), /部分满足.*1\/2.*批量导入/u);
  for (const text of ['全文检索工具支持导出', '归档工具支持批量导入', '全文检索工具暂不支持批量导入',
    '全文检索工具计划支持批量导入', '全文检索工具支持批量导入吗？', '全文检索工具支持批量导入，但不支持全文检索。']) {
    assert.equal(await check(text), '？ 待核实', text);
  }
  for (const options of [{ fields: ['acceptanceCriteria'] }, { item: { acceptanceCriteria: '支持联机检索；支持批量导入。' } },
    { item: { capability: '？ 待核实，资料冲突。' } }, { item: { evidence: [proof(old)] } }]) {
    assert.match(await check(positive, options), /待核实/u);
  }
  assert.equal(await check('尚未确认' + positive, { quote: positive }), '？ 待核实');
  assert.match(await check(positive + '，但不支持全文检索。', { item: { capability: '✗ 明确不支持' } }), /明确不支持/u);
});

test('即使每条判断都正确也要按条目计算变化，验收条件变更后允许调整分母', async () => {
  const previous=[{...supported,acceptanceCriteria:'原范围',capability:'？ 待核实（已证实 0/2 项）'}];
  const next=[{...supported,acceptanceCriteria:'新范围',capability:'✓ 满足（已证实 1/1 项）',evidence:[proof(current)]}];
  const result=await review(next,{previous,reply:'判断未变。'});
  assert.match(result.reply,/判断变化（1 项）/);
  assert.match(result.analysis.requirements[0].capability,/满足.*1\/1/);
  assert.doesNotMatch(result.reply,/判断未变/);
});

test('正文与评估按同一条已核实的手册引文标节，交付清单不带入后面的旧判断', async () => {
  const manual = { ...old, locator: '第 1–5 行', text: '使用说明\n第 2 节 支持离线归档。\n第 8 节 暂不支持合并。' };
  const items = [
    { title: '归档', capability: '✓ 满足，手册第 9 节支持离线归档。',
      evidence: [{ ...proof(manual), quote: '支持离线归档。' }] },
    { title: '合并', capability: '✗ 明确不支持，手册第 8 节暂不支持合并。',
      evidence: [{ ...proof(manual), quote: '第 8 节 暂不支持合并。' }] },
  ];
  const reply = '交付清单：\n\n- 软件一套（采购书第 5 行）\n\n对照手册的结论：\n\n- 归档见手册第 9 节。\n- 合并见手册第 9 节。';
  const options = { messages:[initial], previous:[], materials:[manual], reply };
  const result = await review(items, options);
  assert.match(result.reply, /归档.*第 2 节/);
  assert.match(result.reply, /合并.*第 8 节/);
  assert.match(result.reply, /软件一套（采购书第 5 行）/);
  assert.doesNotMatch(JSON.stringify(result.analysis) + result.reply, /第 9 节/);
  assert.equal(result.analysis.requirements[0].evidence[0].quote, '支持离线归档。');
  assert.equal((await review(items, { ...options, loaded:[] })).reply, reply);
});

test('引文无法唯一定位时采用实际段落，保留同一手册多个明示出处', async () => {
  const manual = { ...old, locator:'第 1–6 行', text:'第 2 节 可导出。\n第 3 节 可导出。\n第 6 节 支持导入。' };
  const ref = quote => ({ ...proof(manual), quote });
  const items = [
    { title:'导出', capability:'✓ 满足，手册第 7 节可导出。', evidence:[ref('可导出。')] },
    { title:'数据交换', capability:'✓ 满足，支持双向传输。', evidence:[ref('第 3 节 可导出。'),ref('第 6 节 支持导入。')] },
  ];
  const { reply } = await review(items,{ messages:[initial], previous:[], materials:[manual], reply:'手册第 7 节确认。' });
  assert.match(reply,/导出：.*第 1–6 行/);
  assert.match(reply,/数据交换：.*第 3 节.*第 6 节/);
  assert.doesNotMatch(reply,/第 7 节/);
});

test('随附文档只列为交付物，保留主项验收和数量，关联不再指向独立条目', async () => {
  const clause = '随数据交付一份质检报告。';
  const order = { ...spec, text:'交付 800 件数据。' + clause };
  const parent = { title:'数据交付', scope:order.text, acceptanceCriteria:order.text,
    capability:'？ 待核实', evidence:[proof(order,['scope','acceptanceCriteria'])] };
  const attachment = { title:'质检报告（文档交付）', scope:'随数据交付的质检报告', acceptanceCriteria:clause,
    capability:'不适用（文档交付）。', evidence:[{ ...proof(order,['scope','acceptanceCriteria']), quote:clause }] };
  for (const skills of [[split], [split,match]]) {
    const result = await review([parent,attachment],{ skills, messages:[initial],previous:[],materials:[order],
      reply:'2 条独立需求。\n\n交付清单：\n- D-001（关联 R-002）：质检报告。\n- 数据 800 件。' });
    assert.equal(result.analysis.requirements.length,1);
    assert.equal(result.analysis.requirements[0].acceptanceCriteria,order.text);
    assert.match(result.reply,/交付清单[\s\S]*质检报告/);
    assert.match(result.reply,/800 件/);
    assert.doesNotMatch(result.reply + result.analysis.summary,/R-002|2 条独立需求/);
  }
});

test('换版时未列出所需能力不等于明确反证，已证实一部分时也不能遗漏支持数', async () => {
  const partial = '？ 待核实（已证实 1/2 项）：手册证实导入，预检无直接表述。';
  const absent = '✗ 明确不支持（已证实 0/2 项）：未包含导出和日志，两项均无新版支持证据。';
  const items = [
    { ...supported, capability:absent, evidence:[proof(current)] },
    { title:'批量导入', capability:partial, evidence:[proof(current)] },
  ];
  const {analysis,reply} = await review(items);
  assert.match(analysis.requirements[0].capability,/^？ 待核实.*0\/2/);
  assert.match(analysis.requirements[1].capability,/^△ 部分满足.*1\/2.*预检/);
  assert.match(reply,/批量导出.*满足 → ？ 待核实/);
  assert.match(reply,/批量导入.*部分满足/);
  const rejection = { ...current, text:'不支持导出。' };
  const cases = [
    { ...items[0], capability:'✗ 明确不支持（已证实 0/2 项）：导出被明确禁止，日志无支持证据。', evidence:[proof(rejection)] },
    { ...items[1], capability:partial+'不同配置的证据存在冲突。' },
  ];
  const kept=await review(cases,{materials:[old,rejection]});
  assert.deepEqual(kept.analysis.requirements.map(r=>r.capability),cases.map(r=>r.capability));
  assert.equal((await review(items,{loaded:[]})).analysis.requirements[0].capability,absent);
});

test('交付清单按已核验的连续引文定位附件行号，避开重名、表格和未引用内容', async () => {
  const purchase = {id:'offer',materialId:'order',sourceName:'客户采购.txt',locator:'第 7–10 行',
    text:'第 3 节 交付说明\n提交资料。\n提交设备两套。随设备提交验收单。\n提交资料。'};
  const item = {title:'终端交付',evidence:[{...proof(purchase,['acceptanceCriteria']),quote:'提交设备两套。随设备提交验收单。'},
    {...proof(purchase,['scope']),quote:'提交资料。'}]};
  const reply='交付清单：\n- 客户采购.txt 第 8 行“提交设备两套”。\n- 第 8 行「随设备提交验收单」。\n- 第 8 行“提交资料”。\n- 第 8 行“交付说明”。';
  const options={skills:[split],previous:[],messages:[initial],materials:[purchase],reply};
  const result=await review([item],options);
  assert.equal(result.reply,reply.replace('第 8 行“提交设备','第 9 行“提交设备').replace('第 8 行「随','第 9 行「随'));
  for (const extra of [{loaded:[]},{materials:[{...purchase,locator:'工作表「附表」第 8 行'}]},
    {materials:[{...purchase,locator:'第 7–12 行'}]}]) {
    assert.equal((await review([item],{...options,...extra})).reply,reply);
  }
});

test('含有独立条件的标题换版，主体不等于支持声明，同时保留排期和报价缺口', async () => {
  const prior = { id: 'a', title: '图像管理工具（含批量标记）',
    acceptanceCriteria: '1) 须为图像管理工具（图像管理范围本身为条件）；2) 须支持批量标记。', capability: '✗ 明确不支持（已证实 0/2 项）' };
  const manual = { ...current, text: '第 1 节 图像管理工具支持批量标记。' };
  const item = { ...prior, capability: '✓ 满足（已证实 2/2 项）', evidence: [proof(manual)],
    feasibility: '产品能力已被手册证实，可以此产品对接；排期待确认。', missingInformation: '手册已证实能力，尚缺报价。' };
  const options = { previous: [prior], materials: [old, manual] };
  const { analysis, reply } = await review([item], options);
  const [card] = analysis.requirements;
  for (const text of [card.capability, analysis.summary, reply]) {
    assert.match(text, /部分满足（已证实 1\/2 项）.*批量标记.*图像管理工具/u);
  }
  assert.match(card.feasibility, /排期待确认/u);
  assert.match(card.missingInformation, /尚缺报价/u);
  assert.doesNotMatch(card.feasibility + card.missingInformation, /已被手册证实|手册已证实能力|可以此产品对接/u);
  for (const title of ['图像管理工具（含导出）', '图像管理工具（仅限企业版）', '图像管理工具（含批量标记，仅限新版）']) {
    const other = await review([{ ...item, title, capability: '？ 待核实' }], { ...options, previous: [{ ...prior, title }] });
    assert.equal(other.analysis.requirements[0].capability, '？ 待核实');
  }
});

test('反方向的功能说明既不能证明支持也不能证明不支持，明确限制仍然有效', async () => {
  for (const [wanted, other] of [['导出', '导入'], ['导入', '导出']]) {
    const acceptanceCriteria = '须能' + wanted + ' CSV 文件（' + wanted + '方向）。';
    const title = '数据归档工具（' + wanted + ' CSV 文件）';
    const inspect = async (text, capability = '✗ 明确不支持（已证实 0/1 项）', quote = text) => {
      const manual = { ...old, text };
      const item = { title, acceptanceCriteria, capability, evidence: [{ ...proof(manual), quote }] };
      return review([item], { previous: [], messages: [initial], materials: [manual] });
    };
    const opposite = '第 3 节 数据归档工具可录入文字并' + other + ' CSV 文件。';
    for (const level of ['✗ 明确不支持（已证实 0/1 项）', '✓ 满足（已证实 1/1 项）']) {
      const result = await inspect(opposite, level);
      for (const text of [result.reply, result.analysis.requirements[0].capability]) {
        assert.match(text, /待核实（已证实 0\/1 项）/u);
        assert.ok(text.includes(wanted + ' CSV 文件'));
      }
    }
    for (const prefix of ['仅支持', '只允许', '不支持' + wanted + '，可']) {
      const claim = other + ' CSV 文件。';
      const result = await inspect('数据归档工具' + prefix + claim, undefined, claim);
      assert.match(result.analysis.requirements[0].capability, /明确不支持/u);
    }
    const both = await inspect('数据归档工具支持' + other + '和' + wanted + ' CSV 文件。', '✓ 满足（已证实 1/1 项）');
    assert.match(both.analysis.requirements[0].capability, /^✓ 满足/u);
  }
});

test('缺证时另一条工具的功能不作为当前项依据，保留同一引用的其他字段', async () => {
  const manual = { ...current, text: '第 2 节 检索工具支持导出表格。' };
  const items = [{ title: '归档工具', capability: '？ 待核实（已证实 0/2 项）。无归档章节。',
    evidence: [proof(manual, ['description', 'capability'])] },
  { title: '检索工具（导出表格）', capability: '✓ 满足（已证实 1/1 项）', evidence: [proof(manual)] }];
  const result = await review(items, { materials: [old, manual] });
  const [a, b] = result.analysis.requirements;
  assert.deepEqual(a.evidence[0].fields, ['description']);
  assert.deepEqual(b.evidence[0].fields, ['capability']);
  assert.match(a.capability, /待核实.*0\/2/u);
  assert.doesNotMatch(result.reply.split('\n').find(s => s.includes('归档工具')), /第 2 节/u);
});

test('拆分时描述中的生成编号不能错指另一项交付，保留采购文件的原有编号', async () => {
  const source = { ...spec, text: '分别采购、独立验收。\n1. 交付一批样本。随样本交付一份质检报告。\n2. 归档原件 D-037。', locator: '第 1–3 行' };
  const item = { title: '样本交付', description: '质检报告（列入交付清单 D-009，不单独立项）。原件列入交付清单 D-037。',
    acceptanceCriteria: '交付样本及报告', evidence: [{ ...proof(source, ['scope']), quote: source.text.split('\n')[1] }] };
  const result = await review([item], { previous: [], messages: [{ ...initial, content: '拆分并给出交付清单' }],
    materials: [source], skills: [split] });
  assert.match(result.reply, /D-002.*质检报告/u);
  assert.equal(result.analysis.requirements[0].description, '质检报告（列入交付清单，不单独立项）。原件列入交付清单 D-037。');
});
