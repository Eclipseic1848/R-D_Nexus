import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';

const messages = [{ role: 'user', id: 'q', content: '分别整理独立交付物。' }];
const source = (text, i) => ({ id: 'p' + i, materialId: 'guide', sourceName: '交接说明', locator: '第 ' + (i + 1) + ' 页', text });
const ref = (sourceId, quote, ...fields) => ({ sourceId, quote, fields });

async function firstRequest(texts, question = '') {
  let request;
  const materials = texts.map(source);
  const skills = [{ id: 'catalog', slug: 'requirement-decomposition', analysisDefault: true }];
  await analyzeRequirement({ messages: [{ ...messages[0], content: question }], materials, skills }, {
    run: async args => {
      request = args;
      return { value: { reply: '收到。', analysis: { requirements: [{ title: '检验' }] } } };
    },
  });
  assert.deepEqual(materials, texts.map(source));
  assert.equal(request.temperature, request.input.deliveryOutline ? 0 : undefined);
  return request.input;
}

test('首轮仅上传附件时按声明数量与连续编号识别交付主项，其余页面仍供核对', async () => {
  const list = '交付范围\n两项交付物 + 一套配套资料\n1\n监测终端\n按月汇总\n2\n运维看板\n共同条件：可追溯';
  const input = await firstRequest(['前言', list, '团队与考核\n1.岗位\n2.产能']);
  assert.deepEqual(input.deliveryOutline, { sourceId: 'p1', titles: ['监测终端', '运维看板'] });
  assert.equal(input.sources.length, 3);
  const other = '3个交付成果\n1、现场勘测\n2、物资签收\n3、系统集成';
  assert.deepEqual((await firstRequest([other])).deliveryOutline.titles, ['现场勘测', '物资签收', '系统集成']);
  for (const docs of [[list, other], [list.replace('两项', '六项')], [list.replace('\n2\n', '\n9\n')], ['两项考核\n1.出勤\n2.平均分']]) {
    assert.equal((await firstRequest(docs)).deliveryOutline, undefined);
  }
  assert.equal((await firstRequest([list], '只看终端')).deliveryOutline, undefined);
});

test('只取有效条款时排除明确失效且存在同题替代的原文，保留版本对照、歧义和混排', async () => {
  const old = '已作废。交班记录：每班移交两次。';
  const current = '现行版。交班记录：交班时签字。';
  const mixed = '废止版。盘点：季度末。生效版。盘点：每月底。';
  const unrelated = '作废版。抽样：每日两次。';
  const documents = [old, current, unrelated, mixed, '上次作废版已取消限制'];
  const ids = async question => (await firstRequest(documents, question)).sources.filter(x => x.materialId).map(x => x.id);
  assert.deepEqual(await ids('只看现行版本'), ['p1', 'p2', 'p3', 'p4']);
  for (const q of ['请做新旧对照，只看现行版本和历史版本有何不同', '请保留历次原文', '']) {
    assert.equal((await ids(q)).length, documents.length);
  }
});
const analyze = (materials, requirements) => analyzeRequirement({ messages, materials },
  { run: async () => ({ value: { reply: '已整理。', analysis: { requirements } } }) });

test('原文已齐的首次分析不重复读原件；保留多条验收条件，单独的项目资金不作缺项依据', async () => {
  const text = '交接后冻结凭证，次日出具回执。';
  const budget = '经费上限 35 万元。';
  const { analysis, review } = await analyzeRequirement({ messages, materials: [text, budget].map(source) }, {
    run: async ({ tools, input }) => {
      assert.deepEqual(input.sources.slice(-2).map(x => x.text), [text, budget]);
      assert.equal(tools.some(t => t.name === 'read_requirement_sources'), false);
      return { value: { reply: '已整理。', analysis: { requirements: [{ title: '交接',
        acceptanceCriteria: ['交接后冻结凭证', '次日出具回执'], missingInformation: '待提供人数',
        evidence: [ref('p0', text, 'acceptanceCriteria'), ref('p1', budget, 'missingInformation')] }] } } };
    },
  });
  const [item] = analysis.requirements;
  assert.deepEqual(item.evidence.map(e => e.sourceId), ['p0']);
  assert.equal(item.acceptanceCriteria, '交接后冻结凭证\n次日出具回执');
  assert.equal(review.budgets.length, 1);
});

test('有业务约束或明确预算问题的引用仍保留，不能将混合数组强转为文字', async () => {
  const text = '资金上限 3 万元，超出时审批后才能提交。';
  const { analysis } = await analyze([source(text, 0)], [{ title: '审批', acceptanceCriteria: ['待审批', {}],
    evidence: [ref('p0', text, 'scope')] }]);
  assert.equal(analysis.requirements[0].evidence.length, 1);
  assert.equal(analysis.requirements[0].acceptanceCriteria, '');
});

test('同一项同一处原文合并字段，跨页同文和共用依据仍按各自位置、条目保留', async () => {
  const text = '每周复核原始影像';
  const materials = [text, text].map(source);
  const common = ref('p0', text, 'scope');
  const result = await analyze(materials, [
    { title: '归档', evidence: [common, ref('p0', text, 'acceptanceCriteria', 'scope'), ref('p1', text, 'scope')] },
    { title: '质检', evidence: [common, ref('p9', text, 'scope')] },
  ]);
  const [first, second] = result.analysis.requirements;
  assert.deepEqual(first.evidence.map(x => [x.locator, x.fields]), [
    ['第 1 页', ['scope', 'acceptanceCriteria']], ['第 2 页', ['scope']],
  ]);
  assert.deepEqual(second.evidence.map(x => x.fields), [['scope']]);
  assert.deepEqual([result.review.rawEvidence, result.review.evidence, result.review.unique], [5, 3, 2]);
});

test('多批相同业务字段顺序变化不额外拆项，同名不同范围单列', async () => {
  const materials = Array.from({ length: 205 }, (_, i) => source('移交资料，核对清单', i));
  const { analysis } = await analyzeRequirement({ messages, materials }, {
    run: async ({ input }) => {
      const id = input.sources.find(x => x.materialId).id;
      const fields = { title: '验收', scope: id === 'p200' ? '复印件' : '原件' };
      const item = id === 'p100' ? { scope: fields.scope, title: fields.title } : fields;
      return { value: { reply: '已核对。', analysis: { requirements: [
        { ...item, evidence: [ref(id, '核对清单', 'acceptanceCriteria')] },
      ] } } };
    },
  });
  assert.deepEqual(analysis.requirements.map(x => [x.scope, x.evidence.length]), [['原件', 2], ['复印件', 1]]);
});

test('同一目录独立上传两次，模型看到稳定位置，保存时各指向本次原件，保留异页、共用条件与独立条款', async () => {
  const inputs = [];
  const shared = '每月出具月报。';
  const texts = [shared, '两项服务包\n1、回执归档\n2、统计复核', '归档失败要提示原因。留存两年。' + shared];
  for (const session of ['first', 'second']) {
    const materials = texts.map((text, i) => ({ ...source(text, i), id: session + i, materialId: session }));
    const { analysis, review } = await analyzeRequirement({
      messages: [{ role: 'user', content: '', id: session }], materials,
      skills: [{ id: 'catalog', slug: 'requirement-decomposition', analysisDefault: true }],
    }, { run: async ({ input }) => {
      inputs.push(input);
      const [first, list, last] = input.sources;
      assert.equal(input.deliveryOutline.sourceId, list.id);
      const evidence = [ref(last.id, '提示原因', 'acceptanceCriteria'), ref(list.id, '回执归档', 'scope'),
        ref(first.id, shared, 'acceptanceCriteria'), ref(last.id, '归档失败要提示原因。', 'acceptanceCriteria'),
        ref(last.id, shared, 'scope'), ref(last.id, '留存两年。', 'acceptanceCriteria')];
      if (session === 'second') evidence.reverse();
      return { runtime: { skillLoads: [{ id: 'catalog' }] }, value: { reply: '已核对。', analysis: { requirements: [
        { title: '回执归档', scope: '回执归档', evidence },
        { title: '统计复核', evidence: [ref(list.id, '统计复核', 'scope'), ref(first.id, shared, 'acceptanceCriteria')] },
      ] } } };
    } });
    assert.deepEqual(analysis.requirements[0].evidence.map(e => [e.sourceId, e.quote]),
      [[session + 1, '回执归档'], [session + 0, shared], [session + 2, '归档失败要提示原因。'],
        [session + 2, '留存两年。'], [session + 2, shared]]);
    assert.deepEqual([review.evidence, review.unique], [7, 6]);
    assert.equal(materials[0].id, session + 0);
  }
  assert.deepEqual(inputs[0], inputs[1]);
});
