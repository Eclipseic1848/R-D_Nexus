import { assistantReply } from '../assistants/assistant.mjs';
import { applicationPreparation } from './application-preparation.ts';
import { applicationReminders } from './application-reminders.ts';
import { getActions } from '../workflows/workflows.mjs';

export function readApplicationDeadlines(user, records, fields, canRead, canWrite, contextId, asOf) {
  const caseId = contextId || fields.caseId;
  if (contextId && fields.caseId && fields.caseId !== contextId) return { 说明: '当前对话关联另一项申报，请在相应申报中查看。', references: [] };
  const reply = assistantReply({ user, records, capabilityId: 'application.deadlines', contextId: caseId, message: '查看申报期限', canRead, canWrite, asOf });
  const visible = records.filter(item => !item.deleted && !item.archived && canRead(user, item, records));
  if (!caseId) {
    const cases = applicationReminders(visible).map(({ application, stage }) => ({ id: application.id, type: application.type,
      name: application.data.nameZh || application.id, 当前状态: stage }));
    const references = new Map([...reply.references, ...cases].map(ref => [ref.id, { id: ref.id, type: ref.type, name: ref.name }]));
    return { 办理提醒: reply.content, 在办申报: cases, references: [...references.values()] };
  }
  const application = records.find(item => item.id === caseId);
  const references = new Map(reply.references.map(ref => [ref.id, ref]));
  const receiptRows = visible.filter(row => row.type === 'FilingSubmission' && row.frozen && row.data.receiptNumber && row.data.submittedAt && row.data.submissionFor === caseId);
  for (const row of [application, ...receiptRows]) references.set(row.id, { id: row.id, type: row.type, name: row.data.nameZh || row.id });
  const writable = canWrite(user, application, records);
  const actions = getActions(application, visible, user);
  const filing = { 办理提醒: reply.content, 操作入口: '申报详情 → 办理操作',
    本案已登记回执: receiptRows.map(row => ({ id: row.id, 编号: row.data.receiptNumber, 提交时间: row.data.submittedAt })),
    申报办理流程: actions.map(action => ({ 操作: action.label, 适用状态: action.from, 当前可办理: writable && action.enabled,
      ...(!writable || !action.enabled ? { 当前限制: writable ? action.reason : '当前账号没有本案办理权限' } : {}),
      ...(action.id === 'application.submit' && { 需填写: action.fields.map(field => field.label), 提交材料: '已冻结的确定修订' }) })) };
  const subject = visible.find(item => item.id === application.data.applicationSubject);
  if (!subject) return { ...filing, 材料: '当前没有可核对的申报成果。', references: [...references.values()] };
  const view = applicationPreparation({ user, caseId, records, canRead, canWrite });
  const byId = new Map(visible.map(record => [record.id, record]));
  const issuers = subject.type === 'FundingProgram' ? [subject.data.programIssuer].flat().map(id => byId.get(id)).filter(Boolean)
    .map(record => ({ id: record.id, type: record.type, title: record.data.nameZh || record.id })) : [];
  const rounds = view.rounds.map(round => {
    const notice = round.notice && byId.get(round.notice.id);
    return { ...round, notice: notice && { id: notice.id, type: notice.type, title: round.notice.title,
      通知修订号: notice.data.versionLabel || notice.data.revisionId || null, 版本内容与变更说明: notice.data.description || '' } };
  });
  const sources = [view.application, view.subject, view.office, ...view.projects,
    ...view.requirements.flatMap(rule => [rule, ...rule.evidence]),
    ...view.materials.flatMap(material => [material, material.document, ...material.evidence]),
    ...view.rounds.flatMap(round => [round, round.notice]),
    ...view.roles.flatMap(assignment => [assignment, assignment.person, assignment.role, ...assignment.evidence])];
  for (const item of [...sources, ...issuers].filter(Boolean)) references.set(item.id, { id: item.id, type: item.type, name: item.title });
  return { ...filing, 申报: view.application, 成果: view.subject, 受理机构: view.office,
    ...(subject.type === 'FundingProgram' && { 计划发布机构: issuers, 批次截止日期: view.programDeadline }),
    申报要求: view.requirements, 可选材料: view.materials, 审查轮次: rounds, 申报角色: view.roles,
    待核对: view.conditions, 可保存材料待办: view.canSave, references: [...references.values()] };
}
