import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createAnalysisLearning } from '../../server/requirements/analysis-learning.mjs';
import { withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';

const owner = { id: 'manager' };
const reviewer = { id: 'reviewer' };
const noAccess = { id: 'visitor' };
const query = '这条视频标注需求要用什么抽检比例？';
const originRef = { threadId: 'analysis-1', recordId: 'requirement-1' };

function fixture(t, runResult) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE analysis_learning (id TEXT PRIMARY KEY, owner TEXT NOT NULL, threadId TEXT NOT NULL, recordId TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, updatedAt TEXT NOT NULL, json TEXT NOT NULL)');
  const origin = {
    threadId: originRef.threadId,
    username: owner.id,
    fingerprint: 'confirmed-v1',
    customerText: '客户提出视频标注抽检两成',
    assessment: {
      title: '视频标注', acceptanceCriteria: '每个交付批次抽检 20%', scope: '视频标注整批交付',
      evidence: [{ quote: '每个交付批次抽检 20%', sourceName: '验收说明', locator: '第 2 页' }],
    },
  };
  const audits = [];
  const store = {
    db,
    thread: (username, id) => username === owner.id && id === originRef.threadId ? {
      id, kind: 'requirement-analysis', messages: [{ role: 'assistant', content: '只用于复盘步骤，不得入库的私有会话' }],
    } : null,
    analysisOrigin: id => id === originRef.recordId ? origin : null,
    transaction: operation => {
      db.exec('BEGIN');
      try {
        const result = operation();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    audit: (...entry) => audits.push(entry),
  };
  const service = createAnalysisLearning(store, {
    canPublishRecord: user => user.id === owner.id,
    canReadRecord: user => [owner.id, reviewer.id].includes(user.id),
    run: async request => {
      assert.equal(request.assistantId, 'analysis-learning');
      const schema = JSON.parse(request.systemPrompt.slice(request.systemPrompt.indexOf('{\n')));
      assert.deepEqual(Object.keys(schema.knowledge), ['evidence', 'title', 'body', 'scope']);
      assert.equal(request.input.analysis.title, '视频标注');
      assert.equal(request.input.sources.find(item => item.id === 'evidence-2').locator, '第 2 页');
      return { value: runResult, runtime: { runId: 'run-verified' } };
    },
  });
  return { service, origin, audits };
}

function result() {
  return {
    knowledge: {
      title: '按批次抽检视频标注', body: '每个交付批次抽检 20%', scope: '合同或验收说明约定相同比例的视频标注需求',
      evidence: [{ sourceId: 'evidence-2', quote: '每个交付批次抽检 20%' }, { sourceId: 'forged', quote: '未确认比例' }],
    },
    skill: { name: '核对标注验收', description: '处理视频标注需求时使用', body: '1. 确认交付批次\n2. 向业务确认抽检比例' },
    keywords: ['视频标注', '批次抽检'],
  };
}

test('提炼知识时原件编号和引文必须唯一对应本轮摘录，保存为本轮引用', async t => {
  const response = result();
  const { service, origin } = fixture(t, response);
  const [first] = origin.assessment.evidence;
  first.sourceId = '原件片段';
  origin.assessment.evidence.push({ ...first, locator: '第 3 页', quote: '核对交付清单' });
  response.knowledge.evidence = [{ sourceId: first.sourceId, quote: first.quote }];
  const draft = await service.draft(owner, originRef);
  assert.deepEqual(draft.knowledge.evidence, [{ ...first, sourceId: 'evidence-2', originalId: first.sourceId }]);
  origin.assessment.evidence.push({ ...first, locator: '第 4 页' });
  await assert.rejects(service.draft(owner, originRef), { status: 502 });
  response.knowledge.evidence = [{ sourceId: '其他文件', quote: first.quote }];
  await assert.rejects(service.draft(owner, originRef), { status: 502 });
  response.knowledge.evidence = [{ quote: first.quote }];
  await assert.rejects(service.draft(owner, originRef), { status: 502 });
});

test('草稿经确认才可复用，经办保留原文和版本记录', async t => {
  const { service, audits } = fixture(t, result());
  const draft = await withAssistantUsage(() => service.draft(owner, originRef));
  assert.match(draft.replyMeta.trace.at(-1).details.result, /3 条可用来源中核对出 1 条有效引用/u);
  assert.equal(service.latestDraft(owner, originRef).id, draft.id);
  assert.equal(service.latestDraft(reviewer, originRef), null);
  assert.deepEqual(service.retrieve(owner, query), { knowledge: [], skills: [] });
  assert.equal(draft.knowledge.evidence.length, 1);
  assert.equal(draft.knowledge.evidence[0].sourceName, '验收说明');

  const edits = { draftId: draft.id, ...result(), knowledge: { ...result().knowledge, title: '视频标注批次抽检' } };
  assert.throws(() => service.publish(reviewer, edits), { status: 404 });
  const published = service.publish(owner, edits);
  assert.equal(published.version, 1);
  assert.equal(published.knowledge.title, '视频标注批次抽检');
  assert.equal(published.knowledge.evidence[0].quote, '每个交付批次抽检 20%');
  assert.equal(published.knowledge.evidence.length, 1);
  assert.doesNotMatch(JSON.stringify(published), /不得入库的私有会话/);
  assert.ok(published.skill.id.endsWith('-v1'));
  assert.equal(service.publish(owner, edits).id, published.id);
  assert.equal(audits.length, 1);
  assert.equal(service.latestDraft(owner, originRef), null);
  assert.deepEqual(service.retrieve(noAccess, query), { knowledge: [], skills: [] });
  assert.deepEqual(service.retrieve(reviewer, '设计用于设备巡检的采购计划'), { knowledge: [], skills: [] });
  assert.equal(service.retrieve(reviewer, query).knowledge[0].sourceName, '视频标注批次抽检');
  assert.equal(service.retrieve(reviewer, query).skills[0].body, result().skill.body);

  const later = await withAssistantUsage(() => service.draft(owner, { ...originRef, basedOnId: published.id }));
  assert.match(later.replyMeta.trace.at(-1).details.action, /回查上一版/u);
  assert.equal(later.knowledge.title, published.knowledge.title);
  assert.equal(later.basedOnVersion, 1);
  const updated = service.publish(owner, { ...result(), draftId: later.id });
  assert.equal(updated.version, 2);
  assert.equal(service.retrieve(reviewer, query).skills[0].version, 2);
  assert.equal(service.published(reviewer, originRef).length, 1);
  await assert.rejects(service.draft(owner, { ...originRef, basedOnId: published.id }), { status: 409 });
});

test('拒绝无原文依据、来源版本过期和越权沉淀', async t => {
  const hallucination = result();
  hallucination.knowledge.evidence = [{ sourceId: 'evidence-2', quote: '每个交付批次抽检 30%' }];
  const bad = fixture(t, hallucination);
  await assert.rejects(bad.service.draft(owner, originRef), { status: 502 });

  const { service, origin } = fixture(t, result());
  await assert.rejects(service.draft(reviewer, originRef), { status: 404 });
  const draft = await service.draft(owner, originRef);
  origin.fingerprint = 'confirmed-v2';
  assert.throws(() => service.publish(owner, { ...result(), draftId: draft.id }), { status: 409 });
  assert.deepEqual(service.retrieve(owner, query), { knowledge: [], skills: [] });
});

test('按意见只改办理步骤，保留知识、人工版本与引证直到经办人发布', async t => {
  const { service, origin } = fixture(t, result());
  const draft = await service.draft(owner, originRef);
  const manual = { ...draft, knowledge: { ...draft.knowledge, title: '经办人核实的视频验收口径' },
    skill: { ...draft.skill, body: '1. 人工已确认的交付清单\n2. 向业务确认抽检比例\n3. 发给经办人' } };
  const feedback = { ...manual, draftId: draft.id, instruction: '保留知识正文，只调整第二个办理步骤', revisionEvidence: draft.knowledge.evidence };
  origin.materials = [{ name: '交付确认单', excerpts: [{ id: 'paragraph-3', location: '第 3 行', text: '检查不同交付批次的材料依据。' }] }];
  const model = async request => {
    assert.equal(request.input.current.skill.body, manual.skill.body);
    assert.equal(request.input.instruction, feedback.instruction);
    assert.equal(request.input.sources.find(item => item.id === 'evidence-2').text, '每个交付批次抽检 20%');
    const passages = await request.tools[0].execute({ query: '不同交付批次' });
    assert.equal(passages.passages[0].locator, '第 3 行');
    return { value: { answer: '已把第二步明确为逐批核对。', changes: [{ field: 'skill.body', original: '向业务确认抽检比例', replacement: '按交付批次核对约定的抽检比例' }],
      evidence: [{ sourceId: 'evidence-2', quote: '每个交付批次抽检 20%' }] } };
  };
  const changed = await service.revise(owner, feedback, () => owner, model);
  await assert.rejects(service.revise(owner, feedback, () => owner, model), { status: 409 });
  feedback.previousTurnId = changed.turn.id;
  const question = await service.revise(owner, { ...feedback, instruction: '上一步改的是什么？' }, () => owner, async request => {
    assert.equal(request.input.history.at(-1).instruction, feedback.instruction);
    return { value: { answer: '只调整第二个办理步骤。', changes: [], evidence: [] } };
  });
  assert.equal(question.changed, false);
  feedback.previousTurnId = question.turn.id;
  assert.deepEqual(changed.knowledge, { title: manual.knowledge.title, body: draft.knowledge.body, scope: draft.knowledge.scope });
  assert.equal(changed.skill.body, '1. 人工已确认的交付清单\n2. 按交付批次核对约定的抽检比例\n3. 发给经办人');
  assert.deepEqual(changed.evidence, draft.knowledge.evidence);
  assert.deepEqual(service.latestDraft(owner, originRef).skill, draft.skill);
  assert.deepEqual(service.published(owner), []);
  await assert.rejects(service.revise(reviewer, feedback, () => reviewer, model), { status: 404 });
  await assert.rejects(service.revise(owner, feedback, () => owner, async () => ({
    value: { answer: '修改说明', changes: [{ field: 'skill.body', original: '错误的旧步骤', replacement: '新' }], evidence: [] },
  })), { status: 502 });
  await assert.rejects(service.revise(owner, feedback, () => owner, async request => {
    const output = await model(request); origin.fingerprint = 'expired'; return output;
  }), { status: 409 });
  origin.fingerprint = draft.originStamp;
  const published = service.publish(owner, { ...changed, revisionEvidence: changed.evidence, draftId: draft.id });
  assert.equal(published.version, 1);
  assert.deepEqual(published.knowledge.evidence, draft.knowledge.evidence);
  assert.equal(published.skill.body, changed.skill.body);
  await assert.rejects(service.revise(owner, feedback, () => owner, model), { status: 409 });
});
