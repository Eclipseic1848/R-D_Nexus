import { assistantReply } from './assistant.mjs';
import { applicationPreparation } from './application-preparation.ts';
import { applicationReminders } from './application-reminders.ts';

export function readApplicationDeadlines(user, records, fields, canRead, canWrite, contextId) {
  const caseId = contextId || fields.caseId;
  if (contextId && fields.caseId && fields.caseId !== contextId) return { 说明: '当前对话关联另一项申报，请在相应申报中查看。', references: [] };
  const reply = assistantReply({ user, records, capabilityId: 'application.deadlines', contextId: caseId, message: '查看申报期限', canRead, canWrite });
  if (!caseId) {
    const visible = records.filter(item => !item.deleted && !item.archived && canRead(user, item, records));
    const cases = applicationReminders(visible).map(({ application, stage }) => ({ id: application.id, type: application.type,
      name: application.data.nameZh || application.id, 当前状态: stage }));
    const references = new Map([...reply.references, ...cases].map(ref => [ref.id, { id: ref.id, type: ref.type, name: ref.name }]));
    return { 办理提醒: reply.content, 在办申报: cases, references: [...references.values()] };
  }
  const application = records.find(item => item.id === caseId);
  const subject = records.find(item => item.id === application.data.applicationSubject && !item.deleted && !item.archived);
  if (!subject || !canRead(user, subject, records)) return { 办理提醒: reply.content, 材料: '当前没有可核对的申报成果。', references: reply.references };
  const view = applicationPreparation({ user, caseId, records, canRead, canWrite });
  const sources = [view.application, view.subject, view.office, ...view.projects,
    ...view.requirements.flatMap(rule => [rule, ...rule.evidence]),
    ...view.materials.flatMap(material => [material, material.document, ...material.evidence]),
    ...view.rounds.flatMap(round => [round, round.notice]),
    ...view.roles.flatMap(assignment => [assignment, assignment.person, assignment.role, ...assignment.evidence])];
  const references = new Map(reply.references.map(ref => [ref.id, ref]));
  for (const item of sources.filter(Boolean)) references.set(item.id, { id: item.id, type: item.type, name: item.title });
  return { 办理提醒: reply.content, 申报: view.application, 成果: view.subject, 受理机构: view.office,
    申报要求: view.requirements, 可选材料: view.materials, 审查轮次: view.rounds, 申报角色: view.roles,
    待核对: view.conditions, 可保存材料待办: view.canSave, references: [...references.values()] };
}
