import { containsOrganization, effectiveManagementOrganizationId, isManagedOrganization, isManagementRole } from '../../shared/organization/account-roles.mjs';
import { isA } from '../ontology/catalog.mjs';
import { defineTool } from 'coremind-ai';
import { currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';

type RecordEntry = { id: string; type: string; version: number; updatedAt?: string;
  archived?: boolean; deleted?: boolean; data: Record<string, unknown> };
type User = { role: string; personId: string; managementOrgId?: string | null };
type Access = (user: User, record: RecordEntry, records: RecordEntry[]) => boolean;
type Source = { records: RecordEntry[]; user: User; canRead: Access; canWrite: Access; date?: unknown };

export type WeeklyReference = { id: string; type: string; title: string; version: number };
export type WeeklyFact = {
  category: '已验收产出' | '里程碑偏差' | '阻塞事项' | '待协调事项';
  text: string; references: WeeklyReference[];
};
export const projectWeeklyReportKind = '项目周报';
const completed = new Set(['已完成', '已验收', '已关闭', '已批准', '已结束', '已取消', '已终止']);
const accepted = new Set(['已完成', '已验收', '部分通过']);
const text = (value: unknown) => typeof value === 'string' ? value : '';
const list = (value: unknown): string[] => Array.isArray(value) ? value.filter(item => typeof item === 'string') : typeof value === 'string' ? [value] : [];
const ref = (item: RecordEntry): WeeklyReference => ({ id: item.id, type: item.type, title: text(item.data.nameZh) || item.id, version: item.version });
const dateOf = (value: unknown) => validCalendarDate(value) ? text(value) : '';
function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

function addDays(date: string, count: number) {
  const instant = new Date(date);
  instant.setUTCDate(instant.getUTCDate() + count);
  return instant.toISOString().slice(0, 10);
}

function basis(args: Source) {
  const date = args.date ?? shanghaiDate();
  if (!validCalendarDate(date)) fail(400, '请选择有效的周内日期');
  const start = addDays(text(date), -((new Date(text(date)).getUTCDay() + 6) % 7));
  const period = { start, end: addDays(start, 6), exclusiveEnd: addDays(start, 7) };
  if (!validCalendarDate(start) || !validCalendarDate(period.exclusiveEnd)) fail(400, '请选择有效的工作周');
  const today = shanghaiDate();
  const asOf = today < period.end ? today : period.end;
  const within = (value: unknown) => !!dateOf(value) && start <= text(value) && text(value) <= period.end;
  const records = args.records.filter(item => !item.deleted && !item.archived && args.canRead(args.user, item, args.records));
  const index = new Map(records.map(item => [item.id, item]));
  const get = (id: unknown) => index.get(text(id));
  const status = (item: RecordEntry) => text(get(item.data.currentStatus)?.data.nameZh) || '草稿';
  const refs = (...values: unknown[]) => [...new Set(values.flatMap(list))].map(get).filter((item): item is RecordEntry => !!item).map(ref);
  function projectFor(work?: RecordEntry) {
    if (!work) return;
    if (isA(work.type, 'Project')) return work;
    const direct = get(work.data.taskInProject);
    if (direct && isA(direct.type, 'Project')) return direct;
    const links = refs(work.data.aboutEntity).flatMap(item => isA(item.type, 'Project') ? [item.id]
      : isA(item.type, 'Task') ? list(get(item.id)?.data.taskInProject) : []);
    const projects = [...new Set(links)];
    if (projects.length === 1) return get(projects[0]);
  }
  return { period, asOf, within, records, get, refs, status, projectFor };
}

export function projectWeeklyView(args: Source & { projectId: string }) {
  if (!isManagementRole(args.user.role)) fail(403, '请由有管理权限的主管办理');
  const { period, asOf, within, records, get, refs, status, projectFor } = basis(args);
  const project = get(args.projectId);
  if (!project || !isA(project.type, 'Project')) fail(404, '请选择可查看的项目');
  if (!args.canWrite(args.user, project, args.records)) fail(403, '请从本人可管理的项目打开周报');
  const tasks = records.filter(item => isA(item.type, 'Task') && item.data.taskInProject === project.id);
  const milestones = records.filter(item => item.type === 'Milestone' && item.data.milestoneOf === project.id);
  const deliveries = records.filter(item => item.type === 'Deliverable' && list(item.data.deliverableOf).includes(project.id));
  const deliveryIds = new Set(deliveries.map(item => item.id));
  const batches = records.filter(item => item.type === 'DeliveryBatch' && deliveryIds.has(text(item.data.batchOf)));
  const work = new Map([...tasks, ...deliveries, ...batches].map(item => [item.id, item]));
  const timeline = records.filter(item => item.type === 'StateRecord' && item.data.stateDimension === '业务办理'
    && dateOf(item.data.effectiveFrom) && text(item.data.effectiveFrom) <= asOf)
    .sort((a, b) => text(a.data.recordedAt).localeCompare(text(b.data.recordedAt)));
  const stateById = new Map(timeline.map(item => [item.data.stateOf, item]));
  const stateAtEnd = (item: RecordEntry) => stateById.has(item.id) ? text(get(stateById.get(item.id)?.data.stateValue)?.data.nameZh)
    : item.updatedAt && shanghaiDate(new Date(item.updatedAt)) <= asOf ? status(item) : '';
  const facts: WeeklyFact[] = [];
  const loggedAcceptance = new Set<string>();
  for (const event of timeline) {
    const item = work.get(text(event.data.stateOf));
    const label = text(get(event.data.stateValue)?.data.nameZh);
    if (!item || !within(event.data.effectiveFrom) || !accepted.has(label)) continue;
    loggedAcceptance.add(item.id);
    const acceptanceEvidence = refs(event.data.supportedBy).filter(link => link.type === 'AcceptanceRecord')
      .flatMap(link => list(get(link.id)?.data.supportedBy));
    facts.push({ category: '已验收产出', text: ref(item).title + '于 ' + event.data.effectiveFrom + ' ' + label,
      references: refs(item.id, event.id, event.data.supportedBy, acceptanceEvidence, item.data.produces) });
  }
  for (const item of tasks) {
    if (!loggedAcceptance.has(item.id) && within(item.data.actualEnd) && accepted.has(stateAtEnd(item))) {
      facts.push({ category: '已验收产出', text: ref(item).title + '于 ' + item.data.actualEnd + ' ' + stateAtEnd(item), references: refs(item.id, item.data.produces) });
    }
    if (['受阻', '已阻塞'].includes(stateAtEnd(item))) {
      const logs = records.filter(log => log.type === 'WorkLog' && projectFor(get(log.data.workFor))?.id === project.id
        && log.data.workFor === item.id && within(log.data.reportedDate) && ['已提交', '待评审', '已确认'].includes(status(log)));
      const notes = logs.filter(log => text(log.data.description))
        .map(log => log.data.reportedDate + '日报（' + status(log) + '）：' + text(log.data.description).slice(0, 400));
      facts.push({ category: '阻塞事项', text: [ref(item).title + '截至 ' + asOf + ' 的状态为' + stateAtEnd(item), ...notes].join('；'),
        references: refs(item.id, stateById.get(item.id)?.id, item.data.supportedBy, logs.map(log => log.id)) });
    }
  }
  for (const item of milestones) {
    const deadline = dateOf(item.data.plannedEnd), label = stateAtEnd(item);
    const actual = dateOf(stateById.get(item.id)?.data.effectiveFrom);
    if (!deadline || deadline >= asOf || !label || (completed.has(label) && (!actual || actual <= deadline || !within(actual)))) continue;
    facts.push({ category: '里程碑偏差', text: '里程碑「' + ref(item).title + '」计划于 ' + deadline + ' 完成，'
      + (completed.has(label) ? '实际 ' + actual + ' 完成' : '截至 ' + asOf + ' 的状态为' + label),
    references: refs(item.id, stateById.get(item.id)?.id, item.data.supportedBy) });
  }
  const subjects = new Set([project.id, ...work.keys(), ...milestones.map(item => item.id)]);
  for (const item of records) {
    if (!['Risk', 'Issue', 'Defect'].includes(item.type)
      || ![...list(item.data.affects), ...list(item.data.aboutEntity), ...list(item.data.blocks)].some(id => subjects.has(id))) continue;
    const label = stateAtEnd(item);
    if (!label || completed.has(label)) continue;
    facts.push({ category: '待协调事项', text: ref(item).title + '（' + label + '）：' + text(item.data.description).slice(0, 500),
      references: refs(item.id, item.data.affects, item.data.supportedBy) });
  }
  const saved = records.find(item => item.type === 'Report' && item.data.reportKind === projectWeeklyReportKind
    && list(item.data.aboutEntity)[0] === project.id && item.data.plannedStart === period.start);
  return { project: ref(project), period, facts,
    saved: saved ? { ...ref(saved), description: text(saved.data.description), references: refs(saved.data.aboutEntity).filter(link => link.id !== project.id) } : null };
}

export function departmentWeeklyView(args: Source & { organizationId?: unknown }) {
  if (!isManagementRole(args.user.role)) fail(403, '请由有管理权限的主管办理');
  const scope = basis(args);
  const { records, get, period } = scope;
  const rootId = effectiveManagementOrganizationId(args.user, args.records);
  if (!rootId) fail(403, '请由已获组织授权的主管核对人员投入');
  function under(parentId: string, id: string) {
    const seen = new Set<string>();
    let item = get(id);
    while (item && isManagedOrganization(item) && !seen.has(item.id)) {
      if (item.id === parentId) return true;
      seen.add(item.id);
      item = get(item.data.orgUnitOf);
    }
    return false;
  }
  const organizations = records.filter(item => isManagedOrganization(item) && under(rootId, item.id));
  const requested = args.organizationId;
  if (requested != null && typeof requested !== 'string') fail(400, '请选择有效的组织');
  const selected = organizations.find(item => item.id === (requested || rootId));
  if (!selected) fail(403, '请选择当前管理范围内的组织');
  const people = records.filter(item => isA(item.type, 'Person') && list(item.data.belongsToOrg).some(id => under(selected.id, id)));
  return { period, organization: ref(selected), organizations: organizations.map(ref), people: weeklyPeople(scope, people) };
}

export function personWeeklyView(args: Source & { personId: string }) {
  if (!args.personId || args.personId !== args.user.personId && !isManagementRole(args.user.role))
    fail(403, '只能查询本人或所管理部门内的人员投入');
  const scope = basis(args);
  const person = scope.get(args.personId);
  if (!person || person.type !== 'Person') fail(404, '未找到可查看的人员');
  if (person.id !== args.user.personId) {
    const root = effectiveManagementOrganizationId(args.user, args.records);
    if (!root || !list(person.data.belongsToOrg).some(id => containsOrganization(root, id, scope.records)))
      fail(403, '该人员不在当前管理范围内');
  }
  const [row] = weeklyPeople(scope, [person]);
  const leave = scope.records.filter(item => item.type === 'LeaveRequest' && item.data.ownedBy === person.id
    && scope.status(item) === '已批准' && dateOf(item.data.effectiveFrom) && dateOf(item.data.effectiveTo)
    && text(item.data.effectiveFrom) < scope.period.exclusiveEnd && text(item.data.effectiveTo) > scope.period.start)
    .map(item => ({ id: item.id, start: text(item.data.effectiveFrom), end: addDays(text(item.data.effectiveTo), -1) }));
  return { period: scope.period, person: row, leave };
}

function weeklyPeople({ records, get, status, projectFor, period, within }: ReturnType<typeof basis>, people: RecordEntry[]) {
  const byId = new Map(people.map(item => [item.id, item]));
  const logKinds = new Map([['已提交', 'submitted'], ['待评审', 'submitted'], ['已确认', 'confirmed'], ['已退回', 'returned']] as const);
  type Kind = 'planned' | 'crossWeek' | 'submitted' | 'confirmed' | 'returned';
  type Entry = { id: string; title: string; work: WeeklyReference; project: WeeklyReference | null; personId: string;
    from: string; to: string; kind: Kind; hours: number | null };
  const entries: Entry[] = records.flatMap((item): Entry[] => {
    if (item.type !== 'WorkAllocation' && item.type !== 'WorkLog') return [];
    const work = get(item.data.workFor), person = byId.get(text(item.data.workAssignee));
    if (!work || !person) return [];
    const project = projectFor(work);
    const effort = item.data.effortValue;
    const hours = typeof effort === 'number' && Number.isFinite(effort) && effort > 0 && ['hour', 'person-hour'].includes(text(item.data.effortUnit)) ? effort : null;
    const entry = { id: item.id, title: ref(item).title, personId: person.id, work: ref(work), project: project ? ref(project) : null, hours };
    if (item.type === 'WorkAllocation') {
      const from = dateOf(item.data.effectiveFrom), end = dateOf(item.data.effectiveTo);
      if (!from || !end || end <= from || end <= period.start || from >= period.exclusiveEnd || !['已生效', '已结束'].includes(status(item))) return [];
      return [{ ...entry, from, to: addDays(end, -1), kind: from >= period.start && end <= period.exclusiveEnd ? 'planned' : 'crossWeek' }];
    }
    const from = dateOf(item.data.reportedDate);
    const kind = logKinds.get(status(item) as '已提交' | '待评审' | '已确认' | '已退回');
    return within(from) && kind ? [{ ...entry, from, to: from, kind }] : [];
  });
  return people.map(person => {
    const logs = entries.filter(item => item.personId === person.id);
    const totals = (kind: Kind) => Number(logs.filter(item => item.kind === kind).reduce((sum, item) => sum + (item.hours ?? 0), 0).toFixed(4));
    const actual = new Set(logs.filter(item => ['submitted', 'confirmed'].includes(item.kind) && item.hours !== null).map(item => item.work.id));
    const missing = logs.filter(item => ['planned', 'crossWeek'].includes(item.kind) && !actual.has(item.work.id))
      .map(item => ({ id: item.id, title: item.work.title }));
    return { ...ref(person), planned: totals('planned'), submitted: totals('submitted'), confirmed: totals('confirmed'),
      returned: totals('returned'), crossWeek: logs.some(item => item.kind === 'crossWeek'),
      incomplete: logs.filter(item => item.hours === null).length, missing, entries: logs };
  });
}

export type ProjectWeeklyView = ReturnType<typeof projectWeeklyView> & { basisToken: string };
export type DepartmentWeeklyView = ReturnType<typeof departmentWeeklyView>;

export function weeklyFactPath(facts: WeeklyFact[]) {
  const paths = new Set<string>();
  for (const fact of facts) {
    const type = fact.references[0]?.type;
    if (!type) continue;
    if (isA(type, 'Task')) paths.add('项目 → 所属任务');
    else if (type === 'Milestone') paths.add('项目 → 里程碑');
    else if (type === 'Deliverable') paths.add('项目 → 交付物');
    else if (type === 'DeliveryBatch') paths.add('项目 → 交付物 → 交付批次');
    else if (['Risk', 'Issue', 'Defect'].includes(type)) paths.add('项目或项目事项 → 影响它的问题或风险');
  }
  return [...paths].join('；');
}

export function projectWeeklyEvidence(read: () => WeeklyFact[]) {
  return defineTool<Record<string, unknown>>({ name: 'read_project_weekly_facts', description: '按类别或业务记录名称查当前项目本周的真实进展与出处，offset 可翻页。',
    parameters: { type: 'object', properties: { query: { type: 'string' }, offset: { type: 'integer', minimum: 0 } }, additionalProperties: false },
    effect: { operations: ['read'], reversible: true }, execute: ({ query, offset }) => {
      const facts = read().filter(fact => [fact.category, fact.text, ...fact.references.map(ref => ref.title)].some(value => value.includes(text(query).trim())));
      const start = typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
      const page = facts.slice(start, start + 15);
      currentAssistantUsage()?.recordStep('已查找周报所需的项目事实', { source: '本周项目事实及各条记录的业务出处',
        path: weeklyFactPath(page), action: '按类别、原文或来源名称查找，分批返回匹配记录',
        result: `匹配 ${facts.length} 条事实，本次提供 ${page.length} 条。` });
      return { total: facts.length, facts: page };
    } });
}

export function applyWeeklyEdits(text: string, changes: unknown, selection: string) {
  if (!Array.isArray(changes) || changes.length > 30) fail(502, '周报修改内容不完整，请重新整理');
  const spans = changes.map(change => {
    const original = change?.original, replacement = change?.replacement;
    if (typeof original !== 'string' || !original || typeof replacement !== 'string' || replacement.length > 6000)
      fail(502, '周报修改缺少对应原文，请重新整理');
    const position = text.indexOf(original);
    if (position < 0 || text.lastIndexOf(original) !== position || (selection && !selection.includes(original)))
      fail(502, '本次修改没有对应到选定的周报原文，请重新整理');
    return { position, original, replacement };
  }).sort((a, b) => b.position - a.position);
  let end = text.length, result = text;
  for (const { position, original, replacement } of spans) {
    if (position + original.length > end) fail(502, '周报修改范围重叠，请重新整理');
    result = result.slice(0, position) + replacement + result.slice(position + original.length);
    end = position;
  }
  if (result.length > 6000) fail(422, '修改稿超过 6000 字，请缩小修改范围');
  return result;
}
