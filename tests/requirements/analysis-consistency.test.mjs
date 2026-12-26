import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';

const messages = [{ role: 'user', id: 'q', content: '分别整理独立交付物。' }];
const source = (text, i) => ({ id: 'p' + i, materialId: 'guide', sourceName: '交接说明', locator: '第 ' + (i + 1) + ' 页', text });
const ref = (sourceId, quote, ...fields) => ({ sourceId, quote, fields });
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
