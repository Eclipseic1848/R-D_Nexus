import { isManagementRole } from '../../shared/organization/account-roles.mjs';
import { isA } from '../ontology/catalog.mjs';
import { nextCalendarDate, validCalendarDate } from '../../shared/time/time.mjs';

type ResourceRecord = {
  id: string;
  type: string;
  version: number;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
  data: Record<string, unknown>;
};
type ResourceUser = { role: string; personId?: string | null };
type ResourceAccess = (user: ResourceUser, record: ResourceRecord, records: ResourceRecord[]) => boolean;
type ResourceSource = { records: ResourceRecord[]; user: ResourceUser; canRead: ResourceAccess; canWrite: ResourceAccess };
export type ResourceScheduleQuery = {
  resourceId: string;
  allocatedTo: string;
  start: string;
  end: string;
  quantity: number;
  unitCode: string;
  capacity: number;
  allocationId?: string;
};

const string = (value: unknown) => typeof value === 'string' ? value : '';
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const liveRecord = (record?: ResourceRecord): record is ResourceRecord => !!record && !record.deleted && !record.archived;
const reference = ({ id, version, data }: ResourceRecord) => ({ id, title: string(data.nameZh) || id, version });
const inclusiveEnd = (value: unknown) => validCalendarDate(value) ? new Date(Date.parse(string(value)) - 86_400_000).toISOString().slice(0, 10) : '';
const sourcePeriod = ({ data }: ResourceRecord) => ({ start: string(data.effectiveFrom), end: inclusiveEnd(data.effectiveTo) });
const statusOf = (record: ResourceRecord, byId: Map<string, ResourceRecord>) => string(byId.get(string(record.data.currentStatus))?.data.nameZh) || '草稿';
const unavailableStatuses = new Set(['维修中', '已停用', '不可用']);
const bookingStatuses = new Set(['已分配', '使用中']);
const draftStatuses = new Set(['草稿', '待确认', '申请中']);

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

export function reservableResource(record?: ResourceRecord): record is ResourceRecord {
  return liveRecord(record) && (isA(record.type, 'Resource') || isA(record.type, 'Seat'));
}

function legitimateUse(record?: ResourceRecord): record is ResourceRecord {
  return liveRecord(record) && (isA(record.type, 'Activity') || isA(record.type, 'Agent'));
}

export function schedulableReservation(record: ResourceRecord, records: ResourceRecord[], user: ResourceUser, canWrite: ResourceAccess) {
  if (!isManagementRole(user.role) || record.type !== 'ResourceAllocation' || !liveRecord(record) || record.frozen) return false;
  const state = records.find(item => item.id === record.data.currentStatus && liveRecord(item));
  return draftStatuses.has(string(state?.data.nameZh) || '草稿') && canWrite(user, record, records);
}

function calibrationCovers(record: ResourceRecord, from: string, to: string, byId: Map<string, ResourceRecord>) {
  return validCalendarDate(record.data.effectiveFrom) && validCalendarDate(record.data.effectiveTo)
    && string(record.data.effectiveFrom) <= from && string(record.data.effectiveTo) >= to && statusOf(record, byId) === '已确认';
}

type Slot = { start: string; end: string; used: number | null; remaining: number | null };

function periodRecords(live: ResourceRecord[], resourceId: string, from: string, to: string, byId: Map<string, ResourceRecord>, allocationId?: string) {
  const booked = live.filter(record => record.type === 'ResourceAllocation' && record.id !== allocationId
    && record.data.allocatedResource === resourceId && bookingStatuses.has(statusOf(record, byId))
    && validCalendarDate(record.data.effectiveFrom) && validCalendarDate(record.data.effectiveTo)
    && string(record.data.effectiveFrom) < to && string(record.data.effectiveTo) > from);
  const calibration = live.filter(record => record.type === 'CalibrationRecord' && record.data.calibrationOf === resourceId);
  return { booked, calibration };
}

export function resourceReservationCheck(records: ResourceRecord[], data: Record<string, unknown>, capacity: number, allocationId?: string) {
  const live = records.filter(liveRecord);
  const byId = new Map(live.map(record => [record.id, record]));
  const resource = byId.get(string(data.allocatedResource));
  const beneficiary = byId.get(string(data.allocatedTo));
  const from = string(data.effectiveFrom), to = string(data.effectiveTo);
  const quantity = numeric(data.quantity);
  const issues: string[] = [];
  const slots: Slot[] = [];
  if (!reservableResource(resource)) issues.push('预约资源不存在或类型不匹配');
  if (!legitimateUse(beneficiary)) issues.push('使用方不存在或类型不匹配');
  if (!validCalendarDate(from) || !validCalendarDate(to) || from >= to) issues.push('请填写有效的预约起止日期');
  if (!string(data.unitCode).trim()) issues.push('请明确资源数量单位');
  if (!Number.isFinite(capacity) || capacity < 0) issues.push('确认容量必须为有效数字，且不小于0');
  if (quantity == null || quantity <= 0) issues.push('申请数量须大于0');
  if (issues.length || !resource || quantity == null) return { issues, booked: [], calibration: [], slots, peak: null };

  if (unavailableStatuses.has(statusOf(resource, byId))) issues.push('资源当前不可用');
  const { booked, calibration } = periodRecords(live, resource.id, from, to, byId, allocationId);
  const boundaries = new Set([from, to]);
  for (const record of booked) {
    const start = string(record.data.effectiveFrom), end = string(record.data.effectiveTo);
    if (start > from) boundaries.add(start);
    if (end < to) boundaries.add(end);
  }
  const points = [...boundaries].sort();
  let peak: number | null = 0;
  let unmatchedUnit = false, missingQuantity = false;
  for (let index = 0; index + 1 < points.length; index++) {
    const start = points[index], end = points[index + 1];
    const concurrent = booked.filter(row => string(row.data.effectiveFrom) < end && start < string(row.data.effectiveTo));
    const quantities = concurrent.map(row => numeric(row.data.quantity));
    const compatible = concurrent.every(row => row.data.unitCode === data.unitCode);
    const measured = quantities.every(value => value != null && value > 0);
    unmatchedUnit ||= !compatible;
    missingQuantity ||= !measured;
    const used = compatible && measured ? quantities.reduce<number>((total, value) => total + (value ?? 0), 0) : null;
    slots.push({ start, end: inclusiveEnd(end), used, remaining: used == null ? null : Math.max(0, capacity - used) });
    peak = used == null || peak == null ? null : Math.max(peak, used);
  }
  if (unmatchedUnit) issues.push('并发分配单位不一致，不能直接相加');
  if (missingQuantity) issues.push('已有预约未登记有效数量，请核对原预约');
  if (peak != null && (!Number.isFinite(quantity + peak) || quantity + peak - capacity > Number.EPSILON * Math.max(quantity + peak, capacity))) {
    issues.push('资源并发分配超出确认容量');
  }
  if (calibration.length && !calibration.some(record => calibrationCovers(record, from, to, byId))) {
    issues.push('设备校准有效期未覆盖预约全期间');
  }
  return { issues, booked, calibration, slots, peak };
}

function resourceContext({ records, user, canRead, canWrite }: ResourceSource, allocationId?: string) {
  if (!isManagementRole(user.role)) fail(403, '请由项目主管办理资源预约');
  const live = records.filter(liveRecord);
  const byId = new Map(live.map(record => [record.id, record]));
  const read = (record?: ResourceRecord): record is ResourceRecord => !!record && canRead(user, record, records);
  const reservation = allocationId ? byId.get(allocationId) : undefined;
  if (allocationId && (!read(reservation) || !schedulableReservation(reservation, records, user, canWrite))) {
    fail(404, '请选择待确认的资源预约');
  }
  const mayArrange = (record?: ResourceRecord): record is ResourceRecord => legitimateUse(record) && read(record)
    && (record.id === reservation?.data.allocatedTo || ((isA(record.type, 'Task') || isA(record.type, 'Project')) && canWrite(user, record, records)));
  return { live, byId, read, reservation, mayArrange };
}

export function resourceSchedulingOptions(args: ResourceSource & { allocationId?: string }) {
  const { live, byId, read, reservation, mayArrange } = resourceContext(args, args.allocationId);
  const resources = live.filter(reservableResource).filter(read).map(record => ({ ...reference(record), type: record.type, status: statusOf(record, byId) }));
  const uses = live.filter(mayArrange).map(record => {
    const project = byId.get(string(record.data.taskInProject));
    return { ...reference(record), ...(read(project) && { project: reference(project) }) };
  });
  const draft = reservation ? { id: reservation.id, resourceId: string(reservation.data.allocatedResource), allocatedTo: string(reservation.data.allocatedTo),
    ...sourcePeriod(reservation), quantity: numeric(reservation.data.quantity), unitCode: string(reservation.data.unitCode) } : null;
  return { resources, uses, draft };
}

export function resourceSchedule(args: ResourceSource & { query: ResourceScheduleQuery }) {
  const { query } = args;
  const { live, byId, read, reservation, mayArrange } = resourceContext(args, query.allocationId);
  const resource = byId.get(query.resourceId);
  if (!reservableResource(resource) || !read(resource)) fail(404, '请选择可查看的预约资源');
  const beneficiary = byId.get(query.allocatedTo);
  if (!mayArrange(beneficiary)) fail(403, '请选择可办理的使用任务或项目');
  const { start, end, quantity, capacity } = query;
  const unitCode = string(query.unitCode).trim();
  const to = validCalendarDate(end) ? nextCalendarDate(end) : '';
  const result = resourceReservationCheck(live, { allocatedResource: resource.id, allocatedTo: beneficiary.id, quantity, unitCode,
    effectiveFrom: start, effectiveTo: to }, capacity, reservation?.id);
  if (!result.slots.length) fail(422, result.issues[0]);
  return { ...resourceWindowFacts(resource, start, to, result, { read, byId }),
    beneficiary: reference(beneficiary), reservation: reservation ? reference(reservation) : null, window: { start, end },
    quantity, capacity, unitCode, peak: result.peak, slots: result.slots, issues: result.issues, canConfirm: !result.issues.length };
}

export function resourceWindow(args: ResourceSource & { resourceId: string; start: string; end: string }) {
  const { live, read, byId } = resourceContext(args);
  const resource = byId.get(args.resourceId);
  if (!reservableResource(resource) || !read(resource)) fail(404, '请选择可查看的预约资源');
  const { start, end } = args;
  if (!validCalendarDate(start) || !validCalendarDate(end) || start > end) fail(422, '请填写有效的预约起止日期');
  const to = nextCalendarDate(end);
  if (!validCalendarDate(to)) fail(422, '请缩短预约期间');
  const records = periodRecords(live, resource.id, start, to, byId);
  return { window: { start, end }, ...resourceWindowFacts(resource, start, to, records, { read, byId }),
    resourceUnavailable: unavailableStatuses.has(statusOf(resource, byId)),
    calibrationConflict: records.calibration.length > 0 && !records.calibration.some(item => calibrationCovers(item, start, to, byId)) };
}

function resourceWindowFacts(resource: ResourceRecord, start: string, to: string, result: ReturnType<typeof periodRecords>,
  { read, byId }: Pick<ReturnType<typeof resourceContext>, 'read' | 'byId'>) {
  const bookings = result.booked.flatMap(record => {
    const use = byId.get(string(record.data.allocatedTo));
    if (!read(record) || (use && !read(use))) return [];
    return [{ ...reference(record), ...sourcePeriod(record), quantity: numeric(record.data.quantity), unitCode: string(record.data.unitCode),
      status: statusOf(record, byId), ...(read(use) && { beneficiary: reference(use) }) }];
  });
  const calibrations = result.calibration.filter(read).map(record => ({
    ...reference(record), ...sourcePeriod(record), status: statusOf(record, byId),
    covers: calibrationCovers(record, start, to, byId),
    evidence: (Array.isArray(record.data.supportedBy) ? record.data.supportedBy : [record.data.supportedBy])
      .map(id => byId.get(string(id))).filter(read).map(reference),
  }));
  const related = (Array.isArray(resource.data.environmentResource) ? resource.data.environmentResource : [])
    .map(id => byId.get(string(id))).filter(read).map(reference);
  return { resource: { ...reference(resource), type: resource.type, status: statusOf(resource, byId), related },
    bookings, hiddenBookings: result.booked.length - bookings.length, calibrations, hiddenCalibrations: result.calibration.length - calibrations.length };
}

export type ResourceSchedulingOptions = ReturnType<typeof resourceSchedulingOptions>;
export type ResourceSchedule = ReturnType<typeof resourceSchedule>;
