import assert from 'node:assert/strict';
import test from 'node:test';
import { assessWorkflow } from '../../scripts/agent-eval/live-workflow.mjs';

function controlledRun(mutate) {
  return async ({ assistantId, input, tools, systemPrompt }) => {
    let value;
    if (assistantId === 'product-version-planning') {
      const { documents } = await tools[0].execute({});
      const question = input.turns.at(-1).content, missing = question.includes('封签影像');
      const source = documents.find(item => item.id === (missing ? 'PRODUCT-RD' : 'VER-012'));
      const quote = missing ? '产品路线图计划支持封签影像检索。' : '已发布版本尚未提供盐雾回执归档。';
      value = { reply: '已对照当前版本。', items: [{ key: 'archive', title: missing ? '封签影像检索' : '盐雾回执归档',
        status: missing ? 'supported' : 'gap', disposition: missing ? 'reuse' : question.includes('暂缓') ? 'defer' : 'include',
        scope: '', evidence: [{ sourceId: source.id, quote }, { sourceId: '不存在的来源', quote: '不能保留的引文' }] }] };
    } else if (assistantId === 'requirement-change-impact') {
      value = { summary: input.candidate.acceptanceCriteria ? '保留交接时间，并增加铅封编号。' : '候选修订未填写验收条件。',
        suggestions: { Task: '核对交接台账的铅封编号。' } };
    } else if (assistantId === 'requirement-change-impact-review') {
      if (input.question.includes('多填哪一个字段')) {
        assert.match(systemPrompt, /业务字段/u);
        assert.match(systemPrompt, /修订表.*栏目/u);
        assert.equal(input.facts.baseline.acceptanceCriteria, '交接时记录交接时间。');
        assert.equal(input.facts.candidate.acceptanceCriteria, '每次交接必须记录铅封编号，并保留交接时间。');
      }
      value = { sourceIds: [input.facts.candidate.id, 'TASK-EVAL-SEAL'], answer: '新增铅封编号。',
        changes: input.question.includes('抽查') ? { suggestions: { Task: '抽查三份交接台账的铅封编号' } } : {} };
    } else if (assistantId === 'inspection-rectification') {
      value = { title: '避免生成重复回执', requirements: '同一码只生成一条回执。', verification: '重复扫码应仍只有一条回执。' };
    } else if (assistantId === 'inspection-rectify-review') {
      value = { sourceIds: [input.facts.finding.id, 'REPORT-EVAL-SCAN'], answer: input.question.includes('签收') ? '未登记修复后的签收凭证。' : '重复扫码生成两条回执。',
        changes: input.question.includes('三次') ? { verification: '连续扫码三次，核对只生成一条回执。' } : {} };
    } else throw new Error('未知测试执行器 ' + assistantId);
    mutate?.(assistantId, value);
    return { value };
  };
}

async function exercise(mutate, changeOnly = false) {
  const cases = [];
  await assessWorkflow({ run: controlledRun(mutate), changeOnly, requireFact: (condition, reason) => assert.ok(condition, reason),
    async assess(id, check, { observations }) {
      let error;
      try { await check(); } catch (cause) { error = cause.message; }
      cases.push({ id, error, observations });
    } });
  return cases;
}

test('三种助手的十二道语义题均从隔离接口进入，按草稿与原件评分并记录版本证据过滤', async () => {
  const cases = await exercise();
  assert.equal(cases.length, 12);
  assert.equal(new Set(cases.map(item => item.id)).size, 12);
  assert.deepEqual(cases.filter(row => row.error).map(({ id, error }) => [id, error]), []);
  const missing = cases.find(item => item.id === 'VER-missing-proof').observations;
  assert.deepEqual(missing.candidates[0].items[0], { key: 'archive', disposition: 'reuse', status: 'supported', references: 2 });
  assert.deepEqual(missing.retained[0], { key: 'archive', disposition: 'verify', status: 'unknown', references: 1 });
});

test('同一批语义评分拒绝错误能力、漏掉新增条件和只写通过而没有复验动作的草稿', async () => {
  const cases = await exercise((id, value) => {
    if (id === 'product-version-planning') value.items[0].status = 'supported';
    if (id === 'requirement-change-impact') value.summary = '交接时间继续适用。';
    if (id === 'inspection-rectification') value.verification = '已通过。';
  });
  for (const id of ['VER-known-gap', 'CHANGE-revisions', 'INSPECT-initial']) assert.ok(cases.find(row => row.id === id).error, id);
});

test('单独复测四道变更题时，现场新增字段答成修订表栏目会判错', async () => {
  const cases = await exercise((id, value) => {
    if (id === 'requirement-change-impact-review' && !Object.keys(value.changes).length) value.answer = '多填的字段是“范围说明”。';
  }, true);
  assert.deepEqual(cases.map(item => item.id), ['CHANGE-revisions', 'CHANGE-paraphrase', 'CHANGE-missing-criteria', 'CHANGE-revise']);
  assert.deepEqual(cases.filter(item => item.error).map(item => [item.id, item.error]), [['CHANGE-paraphrase', '查询未正确区分新增字段与保留草稿']]);
});
