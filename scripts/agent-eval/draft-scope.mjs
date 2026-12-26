import { planningBasis } from '../../server/projects/project-planning.mjs';
import { readStoredRecords } from '../../server/storage/store.mjs';
import { visibleThread } from '../../server/assistants/assistant.mjs';
import { checkBusinessReplay } from '../../server/assistants/business-replay.mjs';
import { analysisSourceAccess } from '../../server/requirements/analysis-source-access.mjs';
import { canRead, canWrite, digest } from '../../server/index.mjs';
import { createProjectPlanningWorkspace } from '../../server/projects/project-planning-workspace.mjs';

// 只投影该原经办人今天能从正常历史入口回查的草稿；所有内容只在服务器进程内用于匹配。
export function draftReader(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name);
  if (!tables.includes('users') || !tables.includes('records')) return () => new Map();
  const account = db.prepare('SELECT username AS id,role,name,personId,managementOrgId FROM users WHERE username=? AND active=1 AND (expiresAt IS NULL OR expiresAt>?)');
  const origin = tables.includes('analysis_origins') && db.prepare('SELECT json FROM analysis_origins WHERE recordId=?');
  const learning = tables.includes('analysis_learning') && db.prepare("SELECT recordId FROM analysis_learning WHERE id=? AND status='published'");
  const skill = tables.includes('skillhub_sources') && db.prepare('SELECT recordId FROM skillhub_sources WHERE skillHubId=?');
  let records, byId;
  return (thread, username, scopeCounts) => {
    const result = new Map();
    const put = (runtime, snapshot) => {
      if (!runtime?.sessionId) return;
      result.set(runtime.sessionId, result.has(runtime.sessionId) ? null : { ...snapshot, transportRetries: runtime.transportRetries });
    };
    const plan = thread.kind === 'project-planning';
    const version = thread.kind === 'product-version-planning';
    const test = thread.capabilityId === 'test.design';
    if (!plan && !version && !test && !['requirement.change-impact', 'inspection.rectify', 'project.execution'].includes(thread.capabilityId)) return result;
    const count = key => { scopeCounts[key] = (scopeCounts[key] || 0) + 1; };
    const actor = account.get(username, Date.now());
    if (!actor) { if (plan || test) count('ownerUnavailable'); return result; }
    records ??= tables.includes('record_batch_archives') ? readStoredRecords(db)
      : db.prepare('SELECT json FROM records ORDER BY rowid').all().map(row => JSON.parse(row.json));
    byId ??= new Map(records.map(row => [row.id, row]));
    const store = { db, records: () => records, threads: () => plan ? [thread] : [],
      analysisOrigin: id => { const row = origin && origin.get(id); return row && JSON.parse(row.json); },
      analysisKnowledgeRecordId: id => learning && learning.get(id)?.recordId };
    const readable = (user, id) => {
      const record = byId.get(id);
      return record && !record.archived && !record.deleted && canRead(user, record, records);
    };
    const dependencies = analysisSourceAccess(store, readable, id => skill && skill.get(id)?.recordId);
    const allowed = (user, snapshot) => (snapshot.feedbackIds || []).every(id => readable(user, id))
      && dependencies.canRead(user, snapshot, records);
    if (plan || version) {
      if (plan && (!thread.plan || !thread.runtime?.sessionId)) { count('planWithoutStructuredReceipt'); return result; }
      if (version && (!thread.runtime?.sessionId || !Array.isArray(thread.items) || !Array.isArray(thread.accessIds)
        || !thread.accessIds.includes(thread.requirementId) || !thread.accessIds.every(id => readable(actor, id))
        || !allowed(actor, thread) || !tables.includes('files'))) return result;
      const workspace = createProjectPlanningWorkspace({ store, canRead, canWrite, digest, canReadOrigin: allowed, canReadSkillHistory: allowed });
      let view, verifiedDocuments;
      try {
        const context = workspace.get(actor, thread.requirementId);
        if (version) {
          // 版本规划沿用项目计划的需求来源权限，只比较仍可读取的最后一轮。
          if (!context.revisionOnly || thread.revisionOnly === true) put(thread.runtime, { items: thread.items,
            confirmed: !!thread.receipt?.recordId, userTurnId: thread.messages.findLast(row => row.role === 'user')?.id });
          return result;
        }
        view = context.thread;
        // 只使用当前可见且与当轮指纹一致的原件。旧稿的版本范围指纹不代表全部原文。
        if (view?.plan) {
          const documents = planningBasis(context.source, view.messages).documents;
          if (Array.isArray(thread.documentDigests)) {
            const hashes = new Set(thread.documentDigests);
            verifiedDocuments = documents.filter(doc => hashes.has(digest(doc)));
          } else if (!context.source.versionPlan && thread.sourceFingerprint === digest(context.source)) {
            verifiedDocuments = planningBasis(context.source, []).documents;
          } else count('planBasisNotMatched');
        }
      }
      catch (error) { if (![403, 404, 409].includes(error.status)) throw error; }
      if (version) return result;
      if (!view?.plan) { count('planNotVisibleOrSuperseded'); return result; }
      put(thread.runtime, { plan: view.plan, verifiedDocuments, humanEdited: !!view.receipt, confirmed: !!view.receipt?.savedAt,
        userTurnId: view.messages.findLast(row => row.role === 'user')?.id });
    } else {
      const total = test ? thread.messages.filter(message => message.testDesign).length : 0;
      let visible = 0;
      const messages = visibleThread(thread, records, actor, canRead, allowed).messages;
      const originals = new Map(thread.messages.map(message => [message.runtime?.sessionId, message]));
      for (const message of messages) {
        if (test && message.testDesign) {
          visible++;
          if (!message.runtime?.sessionId) { count('testWithoutStructuredReceipt'); continue; }
        }
        if (!message.runtime?.sessionId || message.role !== 'assistant') continue;
        const proposal = message.proposal, original = originals.get(message.runtime.sessionId);
        const confirmed = proposal?.status === 'applied';
        // 已确认或曾被另一稿替换属于办理状态，只有带可复核人工输出指纹的回执才证明人工修改。
        const humanRevisionVerified = !!original.businessReplay?.humanOutput && checkBusinessReplay({
          capability: thread.capabilityId, owner: actor, reply: original, records, canRead, digest,
        }) === 'humanEditedBasisMatched';
        put(message.runtime, {
          confirmed, humanRevisionVerified, superseded: !!proposal?.replacement?.proposalId,
          cancelled: proposal?.status === 'cancelled' && !proposal.replacement,
          pending: proposal?.status === 'pending',
          // 项目执行首问和续问都会登记读取范围，模型始终接收项目和任务，不走草稿复核。
          review: thread.capabilityId !== 'project.execution' && Array.isArray(message.businessReadIds),
          sourceIds: message.businessReadIds, change: message.changeImpact,
          answer: message.content, referenceIds: message.references?.map(ref => ref.id),
          inspection: message.inspectionRectification, execution: message.execution, design: message.testDesign,
          humanEdited: confirmed || !!proposal?.replacement,
        });
      }
      if (visible < total) scopeCounts.testDraftNotVisible = (scopeCounts.testDraftNotVisible || 0) + total - visible;
    }
    return result;
  };
}
