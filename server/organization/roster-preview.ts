import { isManagedOrganization } from '../../shared/organization/account-roles.mjs';
import { shanghaiDate } from '../../shared/time/time.mjs';

type RecordRow = {
  id: string;
  type: string;
  data: Record<string, unknown>;
  archived?: boolean;
  deleted?: boolean;
};
type SourceRow = { sheet: string; row: number; cells: string[] };
type RosterStatus = 'new' | 'changed' | 'same' | 'ambiguous';
type RosterValues = { name: string; center: string; department: string; position: string };

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const ids = (value: unknown) => [...new Set((Array.isArray(value) ? value : [value]).map(text).filter(Boolean))];
const active = (record: RecordRow) => !record.archived && !record.deleted;
const nameOf = (record: RecordRow | undefined) => text(record?.data.nameZh);
const rosterName = (value: unknown) => text(value).replace(/(\p{Script=Han})\s*[A-Za-z]$/u, '$1');

export function previewRoster(source: SourceRow[], records: RecordRow[], today = shanghaiDate()) {
  const people = records.filter(item => item.type === 'Person');
  const organizations = records.filter(isManagedOrganization);
  const byId = new Map(records.filter(active).map(item => [item.id, item]));
  const employments = records.filter(item => {
    if (item.type !== 'Employment' || !active(item)) return false;
    const { effectiveFrom, effectiveTo, currentStatus } = item.data;
    return (!effectiveFrom || text(effectiveFrom) <= today) && (!effectiveTo || today < text(effectiveTo))
      && (!currentStatus || ['已确认', '已生效'].includes(nameOf(byId.get(text(currentStatus)))));
  });
  const sourceCodes = new Map<string, number>();
  for (const { cells } of source) {
    const code = text(cells[1]);
    if (code) sourceCodes.set(code, (sourceCodes.get(code) || 0) + 1);
  }
  const rows = source.map(({ sheet, row, cells }) => {
    const [name, code, center, department, position] = cells;
    const incoming = { name: rosterName(name), center: text(center), department: text(department), position: text(position) };
    const employeeCode = text(code);
    const missing = [incoming.name, employeeCode, incoming.center, incoming.department, incoming.position]
      .flatMap((value, index) => value ? [] : [['用户名', '工号', '中心名称', '部门名称', '职位'][index]]);
    const base = { sheet, row, employeeCode, incoming };
    const ambiguous = (reason: string, personId?: string) => ({ ...base, status: 'ambiguous' as const, reason, personId });
    if (missing.length) return ambiguous(`请补充${missing.join('、')}`);
    if ((sourceCodes.get(employeeCode) || 0) > 1) return ambiguous('名册内工号重复');
    const matches = people.filter(person => ids(person.data.businessCode).includes(employeeCode));
    if (matches.length > 1) return ambiguous('平台工号对应多份人员档案');
    const person = matches[0];
    if (person && !active(person)) return ambiguous('此工号的人员档案已归档或在回收站');
    const centerIds = new Set(organizations.filter(item => nameOf(item) === incoming.center).map(item => item.id));
    if (!centerIds.size) return ambiguous('平台未找到名册中的中心', person?.id);
    const departments = organizations.filter(item => nameOf(item) === incoming.department && centerIds.has(text(item.data.orgUnitOf)));
    if (departments.length !== 1) return ambiguous(departments.length ? '中心下存在同名部门' : '该中心下未找到名册中的部门', person?.id);
    const destination = departments[0], destinationCenter = text(destination.data.orgUnitOf);
    if (!person) {
      if (people.some(item => active(item) && !ids(item.data.businessCode).length && rosterName(item.data.nameZh) === incoming.name))
        return ambiguous('平台有同名人员档案未登记工号');
      return { ...base, status: 'new' as const };
    }
    const currentJobs = employments.filter(item => item.data.assignmentAgent === person.id);
    if (currentJobs.length > 1) return ambiguous('平台有多条有效任职，请确认现职', person.id);
    const currentJob = currentJobs[0];
    const personDepartments = ids(person.data.belongsToOrg);
    if (personDepartments.length > 1) return ambiguous('人员档案记录了多个直属组织', person.id);
    const currentDepartment = byId.get(personDepartments[0]);
    const currentCenter = byId.get(text(currentDepartment?.data.orgUnitOf));
    const currentPosition = byId.get(text(currentJob?.data.holdsPosition));
    const current: RosterValues = {
      name: nameOf(person), center: nameOf(currentCenter), department: nameOf(currentDepartment), position: nameOf(currentPosition),
    };
    const changes = [
      ...(current.name !== incoming.name ? ['姓名'] : []),
      ...(currentCenter?.id !== destinationCenter ? ['中心'] : []),
      ...(currentDepartment?.id !== destination.id ? ['部门'] : []),
      ...(current.position !== incoming.position ? ['现职'] : []),
      ...(currentJob && currentJob.data.employmentUnit !== destination.id ? ['任职部门'] : []),
    ];
    return { ...base, status: changes.length ? 'changed' as const : 'same' as const, personId: person.id, current, changes };
  });
  const counts: Record<RosterStatus, number> = { new: 0, changed: 0, same: 0, ambiguous: 0 };
  for (const { status } of rows) counts[status]++;
  return { rows, counts };
}

export type RosterPreview = ReturnType<typeof previewRoster>;
