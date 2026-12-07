import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { isA } from '../ontology/catalog.mjs';
import { nextCalendarDate, validCalendarDate } from '../../shared/time/time.mjs';
import { isRegisteredRecordSource } from '../records/provenance.ts';

type StaffingRecord = {
  id: string;
  type: string;
  version: number;
  createdAt?: string;
  archived?: boolean;
  deleted?: boolean;
  frozen: boolean;
  data: Record<string, unknown>;
};
type StaffingUser = { role: string; personId?: string | null };
type StaffingAccess = (user: StaffingUser, record: StaffingRecord, records: StaffingRecord[]) => boolean;
type StaffingSource = { records: StaffingRecord[]; user: StaffingUser; canRead: StaffingAccess; canWrite: StaffingAccess };
export type StaffingQuery = { taskId: string; start: string; end: string; hours: number };

const string = (value: unknown) => typeof value === 'string' ? value : '';
const ids = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : string(value) ? [string(value)] : [];
const date = (value: unknown) => validCalendarDate(value) ? string(value) : '';
const inclusiveEnd = (start: string) => new Date(Date.parse(start) - 86_400_000).toISOString().slice(0, 10);
const positiveHours = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const reference = ({ id, version, data }: StaffingRecord) => ({ id, title: string(data.nameZh) || id, version });
const completed = new Set(['已完成', '已验收', '已关闭', '已取消', '已结束', '已交付']);
const meetsRequirement = new Set(['pass', '通过', '已通过', '合格', '符合', '胜任', '达标']);
const doesNotMeet = new Set(['fail', '未通过', '不通过', '不合格', '不符合', '不胜任', '未达标']);

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

function sourceOf({ records, user, canRead, canWrite }: StaffingSource) {
  const live = records.filter(record => !record.archived && !record.deleted);
  const byId = new Map(live.map(record => [record.id, record]));
  const get = (id: unknown) => byId.get(string(id));
  const readable = (record?: StaffingRecord): record is StaffingRecord => !!record && canRead(user, record, records);
  const status = (record: StaffingRecord) => string(get(record.data.currentStatus)?.data.nameZh) || '草稿';
  const taskFor = (task: StaffingRecord) => {
    const { taskInProject, plannedStart, plannedEnd, effortValue, effortUnit } = task.data;
    const project = get(taskInProject);
    if (!readable(project) || !isA(project.type, 'Project') || !canWrite(user, task, records)) return null;
    return { ...reference(task), project: reference(project), start: date(plannedStart), end: date(plannedEnd),
      hours: effortUnit === 'person-hour' && positiveHours(effortValue) ? effortValue : null };
  };
  return { live, get, readable, status, taskFor };
}

export function staffingTasks(args: StaffingSource) {
  if (!isManagementRole(args.user.role)) return [];
  const { live, readable, status, taskFor } = sourceOf(args);
  return live.filter(record => isA(record.type, 'Task') && !record.frozen && readable(record) && !completed.has(status(record)))
    .flatMap(record => {
      const task = taskFor(record);
      return task ? [task] : [];
    }).sort((left, right) => left.project.title.localeCompare(right.project.title, 'zh-CN') || left.title.localeCompare(right.title, 'zh-CN'));
}

export type StaffingTask = ReturnType<typeof staffingTasks>[number];

export function staffingMatch(args: StaffingSource & { query: StaffingQuery }) {
  if (!isManagementRole(args.user.role)) fail(403, '人员安排由项目主管办理');
  const { query } = args;
  if (!query || typeof query.taskId !== 'string' || !query.taskId) fail(422, '请选择任务');
  if (!validCalendarDate(query.start) || !validCalendarDate(query.end) || query.start > query.end) fail(422, '请填写有效的安排起止日期');
  if (!positiveHours(query.hours)) fail(422, '计划投入须大于 0 人时');
  const { start, end } = query;
  const exclusiveEnd = nextCalendarDate(end);
  if (!validCalendarDate(exclusiveEnd)) fail(422, '请缩短人员安排期间');
  const { live, get, readable, status, taskFor } = sourceOf(args);
  const job = get(query.taskId);
  if (!readable(job) || !isA(job.type, 'Task') || job.frozen || completed.has(status(job))) fail(404, '请选择仍可安排的任务');
  const task = taskFor(job);
  if (!task) fail(403, '请由任务所属项目的主管办理');
  const project = get(task.project.id);
  const skillIds = ids(job.data.targetsSkill);
  const skills = skillIds.map(get).filter(readable);
  const requiredSkills = skills.map(reference);
  const conditions = [
    ...(!skillIds.length ? ['任务尚未登记所需技能'] : skills.length < skillIds.length ? ['部分任务技能待项目主管核对'] : []),
    ...((task.start && start < task.start) || (task.end && end > task.end) ? ['安排期间超出任务计划，请核对交期'] : []),
  ];

  const visibleSkillIds = new Set(skills.map(skill => skill.id));
  const evaluations = live.filter(row => row.type === 'CapabilityAssessment' && visibleSkillIds.has(string(row.data.assessesCapability))
    && status(row) === '已确认' && readable(row));
  const memberIds = new Set([
    ...ids(project?.data.ownedBy), ...ids(project?.data.participatedBy), ...ids(job.data.ownedBy), ...ids(job.data.participatedBy),
    ...evaluations.flatMap(row => ids(row.data.assessesAgent)),
  ]);
  const intersects = (row: StaffingRecord) => {
    const from = date(row.data.effectiveFrom), to = date(row.data.effectiveTo);
    return !!from && !!to && from < to && from < exclusiveEnd && start < to;
  };
  const period = (row: StaffingRecord) => ({ start: date(row.data.effectiveFrom), end: inclusiveEnd(string(row.data.effectiveTo)) });
  const overlapping = live.filter(row => intersects(row) && (
    row.type === 'WorkAllocation' && status(row) === '已生效' || row.type === 'LeaveRequest' && status(row) === '已批准'
  ));
  const people = live.filter(row => row.type === 'Person' && memberIds.has(row.id) && readable(row));
  const candidates = people.map(person => {
    const missing: string[] = [];
    const assessments = skills.flatMap(skill => {
      const matching = evaluations.filter(row => row.data.assessesAgent === person.id && row.data.assessesCapability === skill.id)
        .sort((left, right) => date(right.data.effectiveFrom).localeCompare(date(left.data.effectiveFrom))
          || date(right.data.reportedDate).localeCompare(date(left.data.reportedDate))
          || string(right.createdAt).localeCompare(string(left.createdAt)) || left.id.localeCompare(right.id));
      const overlappingEvidence = matching.find(row => {
        const effectiveFrom = date(row.data.effectiveFrom), effectiveTo = date(row.data.effectiveTo);
        return !!effectiveFrom && effectiveFrom < exclusiveEnd && (!row.data.effectiveTo || effectiveTo > start);
      });
      const assessment = overlappingEvidence || matching[0];
      const skillName = reference(skill).title;
      if (!assessment) {
        missing.push(`缺少「${skillName}」的已确认能力评价`);
        return [];
      }
      const effectiveFrom = date(assessment.data.effectiveFrom), effectiveTo = date(assessment.data.effectiveTo);
      const result = string(assessment.data.resultCode).trim();
      const conclusion = result.toLowerCase();
      const evidence = [...new Set([...ids(assessment.data.supportedBy), ...ids(assessment.data.sourcedFrom)])]
        .map(get).filter(readable).filter(item => !isRegisteredRecordSource(item)).map(reference);
      if (!effectiveFrom || effectiveFrom > start || assessment.data.effectiveTo && (!effectiveTo || effectiveTo < exclusiveEnd)) {
        missing.push(`「${skillName}」评价有效期未覆盖安排期间`);
      } else if (doesNotMeet.has(conclusion)) {
        missing.push(`「${skillName}」评价未达标`);
      } else if (!meetsRequirement.has(conclusion)) {
        missing.push(`请核对「${skillName}」评价结论`);
      }
      if (!evidence.length) missing.push(`「${skillName}」缺少可回查的评价依据`);
      return [{ ...reference(assessment), skill: reference(skill), result, evidence, effectiveFrom, effectiveTo }];
    });
    const bookings = overlapping.filter(row => row.type === 'WorkAllocation' && row.data.workAssignee === person.id);
    const leaves = overlapping.filter(row => row.type === 'LeaveRequest' && row.data.ownedBy === person.id);
    const allocations = bookings.filter(readable).flatMap(row => {
      const assignedTask = get(row.data.workFor);
      if (!readable(assignedTask)) return [];
      const hours = row.data.effortUnit === 'person-hour' && positiveHours(row.data.effortValue) ? row.data.effortValue : null;
      return [{ ...reference(row), ...period(row), hours, task: reference(assignedTask) }];
    });
    const unavailablePeriods = leaves.filter(readable).map(row => ({ ...reference(row), title: '已批准请假', ...period(row) }));
    if (bookings.length) missing.push('期间已有生效工作安排，请核对本次可投入人时');
    if (leaves.length) {
      missing.push(unavailablePeriods.length ? '与已批准请假重叠，请调整人员或日期' : '该时段不可安排，请调整人员或日期');
    }
    const status = leaves.length ? 'unavailable' as const : conditions.length || missing.length ? 'review' as const : 'recommended' as const;
    return { person: reference(person), status, missing, assessments, allocations, unavailablePeriods, hiddenAllocations: bookings.length - allocations.length };
  });
  const priority = { recommended: 0, review: 1, unavailable: 2 };
  candidates.sort((left, right) => priority[left.status] - priority[right.status] || left.missing.length - right.missing.length
    || left.person.title.localeCompare(right.person.title, 'zh-CN'));
  return { task, requiredSkills, candidates, conditions };
}

export type StaffingMatch = ReturnType<typeof staffingMatch>;
