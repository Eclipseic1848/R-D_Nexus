import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createAnalysisLearning } from '../server/analysis-learning.mjs';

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

test('草稿经确认才可复用，经办保留原文和版本记录', async t => {
  const { service, audits } = fixture(t, result());
  const draft = await service.draft(owner, originRef);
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

  const later = await service.draft(owner, originRef);
  const updated = service.publish(owner, { ...result(), draftId: later.id });
  assert.equal(updated.version, 2);
  assert.equal(service.retrieve(reviewer, query).skills[0].version, 2);
  assert.equal(service.published(reviewer, originRef).length, 1);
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
