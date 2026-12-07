import test from 'node:test';
import assert from 'node:assert/strict';
import { resourceSchedule, resourceSchedulingOptions } from '../../server/organization/resource-scheduling.ts';

const row = (type, id, data = {}) => ({ type, id, version: 1, data: { nameZh: id, ...data } });
const records = [
  ...['已分配', '使用中', '已释放', '已确认', '维修中'].map(name => row('ControlledConcept', name)),
  row('Equipment', '示波器'),
  row('Environment', '集成验证环境', { environmentResource: ['示波器'] }),
  row('Person', '设备经办人'),
  row('Project', '采集系统改造'),
  row('Task', '接口回归', { taskInProject: '采集系统改造' }),
  row('DeploymentActivity', '远程联调', { taskInProject: '采集系统改造' }),
  row('Task', '受限任务'),
  row('Document', '校准证书'),
  row('Document', '受限证书附件'),
  row('CalibrationRecord', '已确认年度校准', { calibrationOf: '示波器', effectiveFrom: '2026-12-01', effectiveTo: '2026-12-10',
    currentStatus: '已确认', supportedBy: ['校准证书', '受限证书附件'] }),
  row('CalibrationRecord', '待核对校准', { calibrationOf: '示波器', effectiveFrom: '2026-12-10', effectiveTo: '2027-01-01' }),
];
const booking = (id, resource, start, end, fields = {}) => row('ResourceAllocation', id, {
  allocatedResource: resource, allocatedTo: '接口回归', effectiveFrom: start, effectiveTo: end, quantity: 1,
  unitCode: '台', currentStatus: '已分配', ...fields,
});
function context(extra = []) {
  return { records: [...records, ...extra], user: { role: 'manager' },
    canRead: (_, item) => !item.id.startsWith('受限'), canWrite: () => true };
}
const query = { resourceId: '示波器', allocatedTo: '接口回归', start: '2026-12-07', end: '2026-12-09', quantity: 1, unitCode: '台', capacity: 2 };

test('设备预约按实际同时占用算容量，覆盖所有预约日期的已确认校准可回查', () => {
  const source = context([
    booking('前段调试', '示波器', '2026-12-07', '2026-12-08'),
    booking('后段测试', '示波器', '2026-12-09', '2026-12-10'),
    booking('已取消调试', '示波器', '2026-12-07', '2026-12-10', { currentStatus: '已释放', quantity: 2 }),
  ]);
  const ready = resourceSchedule({ ...source, query });
  assert.equal(ready.canConfirm, true);
  assert.equal(ready.peak, 1);
  assert.deepEqual(ready.slots, [
    { start: '2026-12-07', end: '2026-12-07', used: 1, remaining: 1 },
    { start: '2026-12-08', end: '2026-12-08', used: 0, remaining: 2 },
    { start: '2026-12-09', end: '2026-12-09', used: 1, remaining: 1 },
  ]);
  assert.deepEqual(ready.bookings.map(item => item.id), ['前段调试', '后段测试']);
  assert.equal(ready.calibrations[0].end, '2026-12-09');
  assert.deepEqual(ready.calibrations[0].evidence.map(item => item.id), ['校准证书']);

  const conflict = resourceSchedule({ ...source, query: { ...query, capacity: 1, end: '2026-12-10' } });
  assert.equal(conflict.canConfirm, false);
  assert.deepEqual(conflict.issues, ['资源并发分配超出确认容量', '设备校准有效期未覆盖预约全期间']);
});

test('环境调配保留原草稿使用方，受限预约参与容量且不会显示原详情', () => {
  const draft = booking('待确认环境', '集成验证环境', '2026-12-08', '2026-12-09',
    { allocatedTo: '设备经办人', unitCode: '份', currentStatus: '待确认' });
  const source = context([
    row('ControlledConcept', '待确认'),
    draft,
    booking('受限排期标题', '集成验证环境', '2026-12-08', '2026-12-09', { allocatedTo: '受限任务', unitCode: '份', currentStatus: '使用中' }),
    booking('录入待补数量', '集成验证环境', '2026-12-08', '2026-12-09', { quantity: undefined, unitCode: '实例' }),
  ]);
  const options = resourceSchedulingOptions({ ...source, allocationId: draft.id });
  assert.equal(options.draft.end, '2026-12-08');
  assert.ok(options.uses.some(item => item.id === '设备经办人'));
  assert.ok(options.uses.some(item => item.id === '远程联调' && item.project.id === '采集系统改造'));
  assert.ok(!resourceSchedulingOptions(source).uses.some(item => item.id === '设备经办人'));
  const schedule = resourceSchedule({ ...source, query: { ...query, ...options.draft, allocationId: draft.id, capacity: 1 } });
  assert.deepEqual(schedule.resource.related.map(item => item.id), ['示波器']);
  assert.equal(schedule.hiddenBookings, 1);
  assert.equal(schedule.peak, null);
  assert.equal(schedule.canConfirm, false);
  assert.equal(schedule.slots[0].remaining, null);
  assert.deepEqual(schedule.issues, ['并发分配单位不一致，不能直接相加', '已有预约未登记有效数量，请核对原预约']);
  assert.ok(!JSON.stringify(schedule).includes('受限排期标题'));

  const comparison = resourceSchedule({ ...source, records: source.records.filter(item => item.id !== '录入待补数量'),
    query: { ...query, ...options.draft, allocationId: draft.id, capacity: 1 } });
  assert.equal(comparison.canConfirm, false);
  assert.equal(comparison.peak, 1);
  assert.deepEqual(comparison.issues, ['资源并发分配超出确认容量']);
  assert.throws(() => resourceSchedulingOptions({ ...source, user: { role: 'viewer' } }), { status: 403 });
});
