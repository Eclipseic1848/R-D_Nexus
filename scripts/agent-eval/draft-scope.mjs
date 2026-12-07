import { visibleThread } from '../../server/assistants/assistant.mjs';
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
  let records, byId;
  return (thread, username, scopeCounts) => {
    const result = new Map();
    const plan = thread.kind === 'project-planning';
    if (!plan && thread.capabilityId !== 'test.design') return result;
    const count = key => { scopeCounts[key] = (scopeCounts[key] || 0) + 1; };
    const actor = account.get(username, Date.now());
    if (!actor) { count('ownerUnavailable'); return result; }
    records ??= db.prepare('SELECT json FROM records ORDER BY rowid').all().map(row => JSON.parse(row.json));
    byId ??= new Map(records.map(row => [row.id, row]));
    if (plan) {
      if (!thread.plan || !thread.runtime?.sessionId) { count('planWithoutStructuredReceipt'); return result; }
      const store = { db, records: () => records, threads: () => [thread],
        analysisOrigin: id => { const row = origin && origin.get(id); return row && JSON.parse(row.json); },
        analysisKnowledgeRecordId: id => learning && learning.get(id)?.recordId };
      const dependencies = analysisSourceAccess(store, (user, id) => {
        const record = byId.get(id);
        return record && !record.archived && !record.deleted && canRead(user, record, records);
      });
      const workspace = createProjectPlanningWorkspace({ store, canRead, canWrite, digest, canReadOrigin: (user, snapshot) =>
        (snapshot.feedbackIds || []).every(id => canRead(user, byId.get(id), records)) && dependencies.canRead(user, snapshot, records) });
      let view;
      try { view = workspace.get(actor, thread.requirementId).thread; }
      catch (error) { if (![403, 404, 409].includes(error.status)) throw error; }
      if (!view?.plan) { count('planNotVisibleOrSuperseded'); return result; }
      result.set(thread.runtime.sessionId, { plan: view.plan, humanEdited: !!view.receipt,
        userTurnId: view.messages.findLast(row => row.role === 'user')?.id });
    } else {
      const total = thread.messages.filter(message => message.testDesign).length;
      let visible = 0;
      for (const message of visibleThread(thread, records, actor, canRead).messages) {
        if (!message.testDesign) continue;
        visible++;
        if (!message.runtime?.sessionId) { count('testWithoutStructuredReceipt'); continue; }
        result.set(message.runtime.sessionId, { design: message.testDesign,
          humanEdited: message.proposal?.status === 'applied' || !!message.proposal?.replacement });
      }
      if (visible < total) scopeCounts.testDraftNotVisible = (scopeCounts.testDraftNotVisible || 0) + total - visible;
    }
    return result;
  };
}
