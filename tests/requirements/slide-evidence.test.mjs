import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';

const deck = [
  '项目概述\n所有交付物均须在内网部署。',
  '两项交付物\n1\n温控终端\n\n采集温度和湿度。\n2\n巡查后台\n接收异常记录。\n共同要求：日志保存一年。',
  '温控终端：采样间隔不超过两秒。\n巡查后台：支持导出巡查明细。',
  '年度经营目标\n部门预算上限 20 万元。\n竞品示例：温控终端延迟三分钟。',
];
const split = { id: 's', slug: 'requirement-decomposition', analysisDefault: true };
const match = { id: 'm', slug: 'capability-matching', analysisDefault: true };
function ref(index, quote, ...fields) {
  return { sourceId: 'p' + index, quote, fields: fields.length ? fields : ['scope'] };
}
async function analyze(pages, { nonce = 'current', question = '', evidence = [], load = ['s'], overrides = {}, titles, ...args } = {}) {
  const materials = pages.map((text, i) => ({
    materialId: nonce, sourceName: '输入.pptx', locator: '第 ' + (i + 1) + ' 张幻灯片', id: nonce + '-' + i, text,
  }));
  return analyzeRequirement({
    messages: [{ role: 'user', id: 'question', content: question }], skills: [split, match], materials, ...args,
  }, { run: async ({ input }) => {
    const names = titles ?? input.deliveryOutline?.titles ?? ['温控终端'];
    const requirements = names.map((title, i) => ({ title, description: nonce, ...overrides,
      evidence: (evidence[i] ?? []).map(r => ({ ...r, sourceId: input.sources.find(s =>
        s.locator === materials[Number(r.sourceId.slice(1))].locator)?.id })),
    }));
    return { runtime: { skillLoads: load.map(id => ({ id })) }, value: { reply: nonce, analysis: { requirements } } };
  } });
}
const citations = result => result.analysis.requirements.map(r =>
  r.evidence.map(({ locator, fields, quote }) => ({ locator, fields, quote })));
const quotes = result => citations(result).map(list => list.map(x => x.quote));

test('目录幻灯片按本次原文逐项取证，独立生成的摘录缺失、长短、字段、顺序不同不改变依据', async () => {
  const a = await analyze(deck, { nonce: '甲', evidence: [[ref(2, '采样间隔不超过两秒。'), ref(1, '温控终端')], []] });
  const b = await analyze(deck, { nonce: '乙', evidence: [[ref(3, '部门预算上限 20 万元。')], [ref(2, '支持导出巡查明细。')]] });
  assert.deepEqual(citations(a), citations(b));
  assert.deepEqual(quotes(a), [
    ['温控终端\n\n采集温度和湿度。', '所有交付物均须在内网部署。', '共同要求：日志保存一年。', '温控终端：采样间隔不超过两秒。'],
    ['巡查后台\n接收异常记录。', '所有交付物均须在内网部署。', '共同要求：日志保存一年。', '巡查后台：支持导出巡查明细。'],
  ]);
  assert.notEqual(a.reply, b.reply);
  for (const result of [a, b]) {
    assert.equal(result.review.evidence, 8);
    assert.equal(result.review.unique, 6);
    for (const row of result.analysis.requirements) for (const link of row.evidence) {
      const i = Number(link.locator.split(' ')[1]) - 1;
      assert.equal(link.sourceId, result.reply + '-' + i);
      assert.ok(deck[i].includes(link.quote));
    }
  }
});

test('补充条款随内容和页序增减，保留同文异页，不带入旧版或同名相邻项', async () => {
  const page = '油温监测：告警后推送短信。';
  const pages = ['3个业务模块\n1、油温监测\n2、油温监测报表\n3、日历查询', page,
    '油温监测报表：按月汇总。', page, '日历查询\n验收标准：可按周筛选。'];
  const a = await analyze(pages);
  assert.deepEqual(quotes(a), [['油温监测', page, page], ['油温监测报表', pages[2]], ['日历查询', pages[4]]]);
  assert.deepEqual(citations(a)[0].map(x => x.locator), ['第 1 张幻灯片', '第 2 张幻灯片', '第 4 张幻灯片']);
  const changed = '油温监测：告警后通知值班岗。';
  const b = await analyze([changed, pages[0], pages[4]]);
  assert.deepEqual(quotes(b), [['油温监测', changed], ['油温监测报表'], ['日历查询', pages[4]]]);
});

test('同页多个独立验收条件按原文归属，共用但有例外时不得扩给所有项', async () => {
  const pages = ['两项服务包\n1、预约办理\n2、订单跟踪', '预约办理\n超时自动撤销。\n订单跟踪\n每小时更新状态。',
    '共同要求：除订单跟踪外，均须短信提醒。', '预约办理：取消应释放名额。'];
  const result = await analyze(pages);
  const [a,b] = quotes(result);
  assert.ok(a.some(t => t.includes('超时自动撤销')) && a.includes(pages[3]));
  assert.ok(a.includes(pages[2]));
  assert.ok(b.some(t => t.includes('每小时更新状态')));
  assert.ok(!b.some(t => /撤销|名额|提醒/u.test(t)));
});

test('同一行并列的指标只取与本项对应的原句，不把经费比例、同名岗位计入验收', async () => {
  const pages = ['两项产品线\n1、环境采集器\n测温 · 湿度 · 风向\n2、能耗看板\n电流 · 电压 · 功率',
    '指标：气压 75%、湿度 98%、电流 90%、市场份额 12%\n湿度监测 50 万 / 25%\n电流接口 1 人'];
  const [a, b] = quotes(await analyze(pages));
  assert.deepEqual(a.slice(1), ['湿度 98%']);
  assert.deepEqual(b.slice(1), ['电流 90%']);
  const named = await analyze([pages[0], '环境采集器：采集率 99%，能耗看板：刷新率 97%。']);
  assert.deepEqual(quotes(named).map(list => list.slice(1)), [['环境采集器：采集率 99%'], ['能耗看板：刷新率 97%。']]);
});

test('保留本项有出处的投入，部门资金上限不能证明人数、工时或成本', async () => {
  const pages = ['两项交付物\n1、工单检索\n2、回访管理', '工单检索：需 2 人，8 人时，报价 6000 元。\n回访管理：部门预算上限 10 万元。'];
  const result = await analyze(pages, { overrides: { people: 2, hours: 8, cost: 6000 } });
  assert.deepEqual(result.analysis.requirements.map(r => [r.people, r.hours, r.cost]),
    [['2 人', '8 人时', '6000 人民币元'], [null, null, null]]);
});

test('用户明确提问、手动选用、未读拆分技能、联用匹配或无唯一目录时沿用原引用', async () => {
  const opts = { titles: ['温控终端'], evidence: [[ref(2, '采样间隔不超过两秒。')]] };
  for (const change of [{question:'只看温控终端'}, {preferredSkillId:'s'}, {load:[]}, {load:['s','m']}]) {
    assert.deepEqual(quotes(await analyze(deck, { ...opts, ...change })), [['采样间隔不超过两秒。']]);
  }
  assert.deepEqual(quotes(await analyze([...deck, deck[1]], opts)), [['采样间隔不超过两秒。']]);
});
