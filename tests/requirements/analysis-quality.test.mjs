import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseAnalysisMaterial } from '../../server/requirements/analysis-materials.mjs';
import { randomBytes } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { openStore } from '../../server/storage/store.mjs';
import { createAnalysisWorkspace } from '../../server/requirements/analysis-workspace.mjs';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';
import { capabilitySources } from '../../server/requirements/capability-review.ts';

const user = { id: 'reviewer', name: '经办人' };
function fixture(t, select) {
  const store = openStore(':memory:', undefined, randomBytes(18).toString('hex'), { username: user.id, name: user.name });
  t.after(() => store.close());
  let allowed = true;
  const space = createAnalysisWorkspace(store, { retrieve: () => ({ knowledge: [] }) }, () => allowed, undefined, select);
  return { store, space, revoke() { allowed = false; } };
}
const assessment = title => ({ run: async () => ({
  value: { reply: '已核对。', analysis: { summary: '核对完成', requirements: [{ title, scope: title, evidence: [] }] } },
}) });

test('逐轮评估和已确认状态在澄清、历史查询及重导后不变，旧版按轮次回读并复查来源', async t => {
  const { space, store, revoke } = fixture(t, (_actor, options) => {
    if (options.query === '请澄清') options.onQuestion('核对哪个方面？', {});
    return [];
  });
  const first = await space.chat(user, { message: '月度汇总' }, assessment('月度汇总'));
  const threadId = first.id;
  const original = store.thread(user.id, threadId);
  const savedItems = { [original.analysis.requirements[0].id]: { recordId: 'record', savedAt: original.updatedAt } };
  store.saveThread(user.id, { ...original, savedItems });
  const ask = await space.chat(user, { threadId, message: '请澄清' });
  assert.equal(ask.messages.at(-1).analysisRetained, true);
  assert.equal(ask.assessmentAt, first.updatedAt);
  assert.deepEqual(ask.savedItems, savedItems);
  const next = await space.chat(user, { threadId, message: '修改为按季汇总' }, assessment('季度汇总'));
  assert.deepEqual(next.versions.map(v => v.turn), [1, 3]);
  assert.deepEqual(next.versions[0].savedItems, savedItems);
  const exported = await space.chat(user, { threadId, message: '导出第1轮的 Word' });
  const file = exported.messages.at(-1).artifacts[0];
  assert.equal(file.analysisTurn, 1);
  const xml = strFromU8(unzipSync(space.artifact(user, threadId, file.id).content)['word/document.xml']);
  assert.match(xml, /月度汇总/u);
  assert.doesNotMatch(xml, /季度汇总/u);
  assert.deepEqual(exported.analysis, next.analysis);
  assert.equal(exported.assessmentAt, next.assessmentAt);
  await assert.rejects(space.chat(user, { threadId, message: '导出 Word', analysisTurn: 2 }), { status: 400 });
  revoke();
  assert.throws(() => space.thread(user, threadId), { status: 404 });
  await assert.rejects(space.chat(user, { threadId, message: '导出第1轮 Excel' }), { status: 403 });
});

test('回查整段会话和单轮技能记录不调用模型，不推测旧记录，不将查询当新评估', async t => {
  const { space, store } = fixture(t);
  const first = await space.chat(user, { message: '按月汇总', skillMode: 'none' }, assessment('月报'));
  const threadId = first.id;
  const all = await space.chat(user, { threadId, message: '你这个session使用了哪些skill？' });
  assert.match(all.messages.at(-1).content, /第 1 轮.*本轮不用/u);
  assert.equal(all.versions.length, 1);
  const saved = store.thread(user.id, threadId);
  delete saved.messages[1].skillDecision;
  store.saveThread(user.id, saved);
  const result = await space.chat(user, { threadId, message: '第1轮使用了哪些技能？' });
  assert.match(result.messages.at(-1).content, /未记录/u);
  assert.doesNotMatch(result.messages.at(-1).content, /第 2 轮/u);
});

test('材料预算不能当估算成本，保留待确认出处及冒号前空格，不连接不同数值', async () => {
  const text = '验收 ：完成复核。待确认人数。客户预算 20 万元。编号 1 2 3。';
  const refs = [['验收：完成复核','acceptanceCriteria'],['待确认人数','missingInformation'],['客户预算 20 万元','cost'],['编号 123','scope']];
  const item = { title: '复核', cost: '20 万元', missingInformation: '人数', evidence: refs.map(([quote, field]) => ({ sourceId: 'u', quote, fields: [field] })) };
  const result = await analyzeRequirement({ messages: [{ id: 'u', role: 'user', content: text }] },
    { run: async () => ({ value: { reply: '共 4 项需求。', analysis: { requirements: [item] } } }) });
  const row = result.analysis.requirements[0];
  assert.equal(row.cost, null);
  assert.deepEqual(row.evidence.map(e => e.quote), ['验收 ：完成复核','待确认人数']);
  assert.equal(result.review.rawEvidence, 4);
  assert.equal(result.review.evidence, 2);
  assert.equal(result.review.budgets.length, 1);
  assert.doesNotMatch(result.reply, /共 4 项需求/u);
});

test('换版时仅撤销明确作废的旧能力材料，保留采购条款、其他产品和反问', () => {
  const files = ['采购书','工具 V1.0 手册','其他 V1.0 说明','工具 V2 产品手册'].map((name,i) =>
    ({ id: 's'+i, materialId: 'm'+i, sourceName: name+'.txt', text: name }));
  function active(content) {
    return capabilitySources([{ role:'user', id:'u', materialIds:['m0','m1','m2'] },
      { role:'user', id:'v', content, materialIds:['m3'] }], files).map(f => f.id);
  }
  for (const quote of ['工具 V1.0 手册不再作为依据','废止工具 V1.0 手册，改用 V2','工具 V1.0 手册已被 V2 替代','用 V2 替代工具 V1.0 手册']) {
    assert.deepEqual(active(quote), ['s0','s2','s3'], quote);
  }
  for (const quote of ['工具 V1.0 手册是否已作废？','工具 V1.0 手册并未失效','不要废止工具 V1.0 手册']) {
    assert.deepEqual(active(quote), ['s0','s1','s2','s3']);
  }
});

test('按页读取混排和纯图片，不读取隐藏页，原图不进入分析上下文', { timeout: 40000 }, async () => {
  const content = await readFile(new URL('./fixtures/slide-images.pptx', import.meta.url));
  const file = await parseAnalysisMaterial({ name: '巡检.pptx', content }, { detailed: true });
  assert.deepEqual(file.pages.map(page => page.recognized), [1, 1, undefined]);
  assert.equal(file.pages[2].hidden, true);
  assert.equal(file.images, undefined);
  assert.match(file.coverage, /可见 2 页.*2 张识别出文字/u);
  assert.match(file.excerpts.find(e => e.text.includes('ALPHA 2027')).location, /^第 1 张幻灯片 · 图片 1/u);
  assert.match(file.excerpts.find(e => e.text.includes('BETA 2028')).location, /^第 2 张幻灯片 · 图片 1/u);
  assert.ok(file.excerpts.some(e => e.text.includes('登记巡检批号')));
  assert.equal(file.excerpts.length, 3);
});

test('完整分析超过四万字、超过百段的资料，长答复、超 25 项和 24 条引用可核对，超出读取范围时说明原因', async t => {
  const { space } = fixture(t);
  const content = Buffer.from('交接记录需复核。'.repeat(6000) + '最终批次保留来源。').toString('base64');
  let calls = 0;
  const first = await space.chat(user, { materials: [{ name: '记录.txt', content }] }, {
    run: async ({ input }) => {
      calls++;
      const { sources } = input;
      const last = sources.at(-1);
      const quote = calls === 1 ? '交接记录需复核' : '最终批次保留来源';
      assert.ok(last.text.includes(quote));
      const evidence = sources.map(s => ({ sourceId: s.id, quote: '交接记录需复核', fields: ['scope'] }));
      if (calls === 2) evidence.push({ sourceId: last.id, quote, fields: ['scope'] });
      return { value: { reply: '逐项核对。'.repeat(1100) + quote, analysis: { requirements:
        Array.from({ length: 14 }, (_, i) => ({ title: calls + '组' + i, evidence: i === 0 ? evidence : [] })) } } };
    },
  });
  assert.equal(calls, 2);
  assert.equal(first.analysis.requirements.length, 28);
  assert.ok(first.review.evidence > 24);
  assert.match(first.messages.at(-1).content, /最终批次保留来源/u);
  const report = await space.chat(user, { threadId: first.id, message: '查看需求评估核对报告' });
  assert.match(report.messages.at(-1).content, /28 项需求.*[\s\S]*2组13/u);
  assert.equal(report.versions.length, 1);
  const huge = Buffer.from('明细\n'.repeat(12500));
  await assert.rejects(parseAnalysisMaterial({ name: '明细.txt', content: huge }, { detailed: true }), /拆分上传/u);
});

test('以实际读取的指定方法核对证据，同标识顺序无关，换版后仍排除上轮手选已撤销的证明', async () => {
  const skills = [{ id: 'mine', slug: 'capability-matching', analysisDefault: false },
    { id: 'approved', slug: 'capability-matching', analysisDefault: true }];
  const messages = [{ id: '1', role: 'user', materialIds: ['file'] },
    { id: '2', role: 'user', content: '归档 V1 手册不再作为依据，重新核对。', materialIds: ['updated'] }];
  const materials = [{ id: 'old', sourceName: '归档 V1 手册.txt', materialId: 'file', text: '支持归档' },
    { id: 'new', sourceName: '归档 V2 手册.txt', materialId: 'updated', text: '支持阅读' }];
  const item = { title: '归档', capability: '✓ 满足（1/1）', evidence: [{ sourceId: 'old', quote: '支持归档', fields: ['capability'] }] };
  async function call(choices, loaded, previousMatching) {
    return analyzeRequirement({ skills: choices, messages, materials, previousMatching },
      { run: async () => ({ runtime: { skillLoads: loaded }, value: { reply: '已复核', analysis: { requirements: [item] } } }) });
  }
  for (const order of [skills, [...skills].reverse()]) {
    assert.deepEqual((await call(order, [skills[1]])).analysis.requirements[0].evidence, []);
    assert.equal((await call(order, [skills[0]])).analysis.requirements[0].evidence.length, 1);
  }
  assert.deepEqual((await call([], [], true)).analysis.requirements[0].evidence, []);
});

test('澄清空评估不会覆盖条目，数量单位冲突标注到字段，旧版预算与核对结果随文件交付', async t => {
  const { space } = fixture(t);
  const first = await space.chat(user, { message: '交付 6 套，预算 20 万元' }, {
    run: async ({ input }) => ({ value: { reply: '已核对。', analysis: { requirements: [{
      title: '安装', scope: '交付 6 台', evidence: [{ sourceId: input.sources[0].id, quote: '交付 6 套', fields: ['scope'] }],
    }] } } }),
  });
  assert.match(first.review.notes.join(), /安装.*6 台.*6 套/u);
  const threadId = first.id;
  const next = await space.chat(user, { threadId, message: '还缺什么？' }, {
    run: async () => ({ value: { reply: '请核实单位。', analysis: { requirements: [] } } }),
  });
  assert.equal(next.analysisTurn, 1);
  assert.equal(next.messages.at(-1).analysisRetained, true);
  const clarification = await space.chat(user, { threadId, message: '本轮只澄清，不修改评估。' }, assessment('错误的新条目'));
  assert.equal(clarification.versions.length, 1);
  assert.deepEqual(clarification.analysis, first.analysis);
  const file = (await space.chat(user, { threadId, message: '导出第一轮的 Excel' })).messages.at(-1).artifacts[0];
  const content = space.artifact(user, threadId, file.id).content;
  const data = await parseAnalysisMaterial({ name: file.name, content: Buffer.from(content) });
  assert.match(data.excerpts.map(x => x.text).join(), /材料预算.*20 万元/u);
  const trimmed = (await space.chat(user, { threadId, message: 'Excel 去掉估算字段' })).messages.at(-1).artifacts[0];
  const revised = await parseAnalysisMaterial({ name: trimmed.name, content: Buffer.from(space.artifact(user, threadId, trimmed.id).content) });
  assert.doesNotMatch(revised.excerpts.map(x => x.text).join(), /20 万元/u);
});

test('建设专项、意向规模与已确认报价即使同额也按各自上下文核对，不把年度资金分摊到单项成本', async () => {
  const passages = ['区域意向合作规模 90 万元','部门建设费用 · 90 万元','生产系统确认报价 90 万元','年度计划 90 万建设费出成果'];
  const materials = passages.map((text, i) => ({ id: 'p' + i, text, sourceName: '项目计划', locator: '第 ' + (i+1) + ' 页' }));
  const result = await analyzeRequirement({ messages: [{ id: 'u', role: 'user', content: '评估各项' }], materials },
    { run: async () => ({ value: { reply: '已核对。', analysis: { requirements: materials.map(({ id, text }, i) => ({
      title: '工作' + i, cost: '90 万元', evidence: [{ sourceId: id, quote: i === 1 ? '90 万元' : text, fields: ['cost'] }],
    })) } } }) });
  assert.deepEqual(result.analysis.requirements.map(i => i.cost), [null, null, '90 万元', null]);
  assert.equal(result.review.budgets.length, 2);
  assert.ok(result.review.budgets.every(s => s.includes('建设费')));
  assert.match(result.review.notes.join(), /意向规模/u);
});

test('跨百段的短材料一次核对首尾，不为查下一批重复发起读取', async () => {
  const materials = Array.from({ length: 117 }, (_, i) => ({
    id: 'p' + i, materialId: i < 16 ? 'm1' : 'm2', sourceName: '抽查索引', locator: '第 ' + (i + 1) + ' 行',
    text: i === 116 ? '末段要求登记岗位' : '索引行' + i,
  }));
  let count = 0;
  const result = await analyzeRequirement({ messages: [{ role: 'user', id: 'q', content: '核对附件末段' }], materials }, {
    run: async ({ input, tools, systemPrompt }) => {
      count++;
      assert.equal(tools.some(t => t.name === 'read_requirement_sources'), false);
      assert.doesNotMatch(systemPrompt, /分析前使用 read_requirement_sources/u);
      assert.equal(input.sources.at(-1).text, '末段要求登记岗位');
      assert.equal(input.sources[1].text, '索引行0');
      return { value: { reply: '已核对', analysis: { requirements: [{ title: '抽查', evidence: [
        { sourceId: 'p116', quote: '登记岗位', fields: ['scope'] },
      ] }] } } };
    },
  });
  assert.equal(count, 1);
  assert.deepEqual(result.runtime.batches.map(b => b.count), [100, 17]);
  assert.equal(result.analysis.requirements[0].evidence[0].locator, '第 117 行');
});

test('保留人数后接任职说明的引文，人员配置及共同投入不能证明单项成本，人次不是人数', async () => {
  const quotes = ['部门 3+2 人不新招，年度 50 万元共同投入','接口 1 人兼运维','累计 12 人次'];
  const materials = quotes.map((text, i) => ({ id: 'p' + i, text, sourceName: '说明', locator: '第 ' + (i+1) + ' 页' }));
  const result = await analyzeRequirement({ messages: [{ id: 'u', role: 'user', content: '评估人员' }], materials },
    { run: async () => ({ value: { reply: '已核对。', analysis: { requirements: materials.map(({ id, text }, i) => ({
      title: '配置' + i, people: ['3+2 人','1 人','12 人'][i], cost: i ? null : '50 万元',
      evidence: [{ sourceId: id, quote: text, fields: ['people','cost'] }],
    })) } } }) });
  assert.deepEqual(result.analysis.requirements.map(item => item.people), ['3+2 人','1 人',null]);
  assert.equal(result.analysis.requirements[0].cost, null);
  assert.deepEqual(result.analysis.requirements[0].evidence[0].fields, ['people']);
});
