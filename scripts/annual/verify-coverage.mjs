import { retiredAssignments } from './retired-assignments.mjs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createWorkReportWorkspace } from '../../server/work-reports/work-report.mjs';
import { canRead, canWrite } from '../../server/index.mjs';
import { readStoredRecords } from '../../server/storage/store.mjs';
import { inboxItems } from '../../server/workflows/workflows.mjs';

// 只统计本批任务及其在用日报的成功办理。一个对象的多次提交不能与另一个对象的退回拼成一轮。
function workflowCoverage(db, active, taskIds) {
  const logs = new Set(active.filter(r => r.type === 'WorkLog' && taskIds.has(r.data.workFor)).map(r => r.id));
  const result = {};
  for (const [kind, ids, submit, finish] of [
    ['task', taskIds, 'task.complete', 'task.accept'], ['worklog', logs, 'worklog.submit', 'worklog.confirm'],
  ]) {
    const returned = kind + '.return';
    const states = new Map();
    const events = db.prepare("SELECT subject, action, actor FROM audit WHERE result='成功' AND action IN (?,?,?) ORDER BY id");
    for (const { subject, action, actor } of events.iterate(submit, returned, finish)) {
      if (!ids.has(subject)) continue;
      const state = states.get(subject) ?? {};
      if (action === submit) {
        if (state.returned) state.resubmitted = true;
        state.submitter = actor;
        state.pending = true;
      } else if (state.pending) {
        state.pending = false;
        if (action === returned) state.returned = true;
        else if (actor !== state.submitter) state.confirmedByOther = true;
      }
      states.set(subject, state);
    }
    const rows = [...states.values()];
    result[kind] = { submitted: rows.filter(s => s.submitter).length, returned: rows.filter(s => s.returned).length,
      resubmitted: rows.filter(s => s.resubmitted).length, confirmedByOther: rows.filter(s => s.confirmedByOther).length };
  }
  return result;
}

// 仅核对来源批次的账号覆盖。待办和填报须命中同一项本人任务，不能用两个总数代替。
function checkAnnualCoverage(records, users, drafts, batch, reports, db) {
  const active = records.filter(row => !row.archived && !row.deleted);
  const tasks = active.filter(row => row.type === 'Task' && row.data.isSynthetic === true
    && row.data.sourcedFrom?.includes(batch));
  if (!tasks.length) throw new Error('所选批次没有在用的年度任务');
  const owners = new Set(users.map(user => user.personId).filter(Boolean));
  const taskIds = new Set(tasks.map(row => row.id));
  const roles = {};
  for (const user of users) {
    const stats = roles[user.role] ??= { accounts: 0, assigned: 0, actionable: 0, reportable: 0, sameTask: 0,
      months: 0, draftRows: 0, otherAssignee: 0 };
    stats.accounts++;
    const assigned = tasks.filter(row => user.personId && row.data.ownedBy === user.personId && canRead(user, row, records));
    const available = new Set(reports.taskIds(user, records));
    const candidates = new Set(assigned.filter(row => available.has(row.id)).map(row => row.id));
    const pending = inboxItems(assigned.filter(row => !row.frozen && canWrite(user, row, records)), records, user)
      .filter(item => item.actionEnabled && item.actionId === 'task.start');
    stats.assigned += Number(assigned.length > 0);
    stats.actionable += Number(pending.length > 0);
    stats.reportable += Number(candidates.size > 0);
    stats.sameTask += Number(pending.some(item => candidates.has(item.id)));
    stats.months += new Set(assigned.map(row => row.data.plannedStart?.slice(0, 7)).filter(Boolean)).size;
    const own = new Set(assigned.map(row => row.id));
    for (const entry of drafts.get(user.id) ?? []) {
      if (!taskIds.has(entry.workId)) continue;
      stats.draftRows++;
      if (!own.has(entry.workId)) stats.otherAssignee++;
    }
  }
  const orphaned = tasks.filter(t => !owners.has(t.data.ownedBy));
  const labels = new Map(active.filter(row => row.type === 'ControlledConcept').map(row => [row.id, row.data.nameZh]));
  const byStatus = new Map();
  for (const task of orphaned) {
    const status = labels.get(task.data.currentStatus) || '状态未登记';
    byStatus.set(status, (byStatus.get(status) || 0) + 1);
  }
  return { accounts: users.length, tasks: tasks.length, withoutActiveOwner: orphaned.length,
    withoutActiveOwnerByStatus: Object.fromEntries(byStatus), roles, workflows: workflowCoverage(db, active, taskIds) };
}

// 只读连接，所有表取同一快照。仅输出岗位汇总，不打印人员、业务正文或账号标识。
export function inspectAnnualDatabase(file, batch) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('BEGIN');
    const sources = db.prepare("SELECT DISTINCT subject FROM audit WHERE action='plan.populate' AND result='成功'").all();
    if (!batch && sources.length === 1) batch = sources[0].subject;
    if (!sources.some(row => row.subject === batch)) throw new Error('请指定已成功导入的年度来源批次');
    const users = db.prepare(`SELECT username AS id, role, personId, managementOrgId FROM users
      WHERE active=1 AND (expiresAt IS NULL OR expiresAt > ?)`).all(Date.now());
    const drafts = new Map();
    for (const row of db.prepare('SELECT username, json FROM work_report_drafts').iterate()) {
      if (!drafts.has(row.username)) drafts.set(row.username, []);
      drafts.get(row.username).push(...JSON.parse(row.json).rows);
    }
    const records = readStoredRecords(db);
    const reports = createWorkReportWorkspace({ store: { db }, canRead, canWrite });
    const retired = retiredAssignments(db, records, batch);
    return { ...checkAnnualCoverage(records, users, drafts, batch, reports, db),
      retiredOpenTasks: retired.length, retiredAllocations: retired.reduce((sum, r) => sum + r.allocations.length, 0) };
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , file, batch] = process.argv;
  if (!file) throw new Error('请指定工作库文件路径');
  console.log(JSON.stringify(inspectAnnualDatabase(file, batch)));
}
