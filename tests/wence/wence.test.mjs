import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { passwordCredentials } from '../../server/storage/store.mjs';
import { financeView, personnelView } from '../../server/wence/wence-metrics.ts';
import { scopedRecordFields, wenceScope } from '../../server/wence/wence-scope.ts';
import { canViewWenceTurn, createWence, wenceRecords } from '../../server/wence/wence.ts';
import { staffingWeek } from '../fixtures/wence-staffing.mjs';

const row = (id, type, data) => ({ id, type, version: 1, frozen: data.currentStatus === 'confirmed', data: { nameZh: id, ...data } });
test('问策按类型查全量时不重复过滤类型名，明确的名称检索、岗位范围和翻页继续生效', async () => {
  const records = [
    row('center', 'OrganizationalUnit', { nameZh: '研发中心' }),
    ...Array.from({ length: 17 }, (_, i) => row('p-' + i, 'Project', {
      belongsToOrg: ['center'], nameZh: i ? '运维支持' + i : '年度专项项目',
    })),
    row('external', 'Project', { belongsToOrg: ['branch'], nameZh: '外部项目' }),
    { ...row('archived', 'Project', { belongsToOrg: ['center'], nameZh: '已封存项目' }), archived: true },
  ];
  const user = { id: 'admin', role: 'admin' };
  for (const [message, query, count, size, offset = 0] of [
    ['列出所有项目，包含所有状态，按项目类型查总数。', '项目', 17, 15],
    ['统计项目总数，名称包含项目两个字的有几项？', '项目', 1, 1],
    ['查全部项目的下一页', 'Project', 17, 2, 15],
    ['全部项目中名称含“项目”的有哪些？', '项目', 1, 1],
    ['在所有项目中找运维支持', '运维支持', 16, 15],
    ['搜索项目', '项目', 1, 1],
  ]) {
    let item;
    const service = createWence({
      user: () => ({ user, records, profile: { role: 'center' }, canRead: () => true }),
      store: { thread: () => item, saveThread: (_, value) => { item = value; } },
      run: async ({ tools }) => {
        const result = await tools.find(tool => tool.name === 'find_center_records').execute({ type: 'Project', query, offset }, { callId: randomUUID() });
        assert.equal(result.count, count, message);
        assert.equal(result.records.length, size);
        assert.ok(result.records.every(record => record.id.startsWith('p-')));
        return { value: { message: '查到 ' + result.count + ' 个', referenceIds: result.records.map(record => record.id) } };
      },
    });
    await service.chat({ requestId: randomUUID(), message });
  }
});

test('问策不复用引用归档知识的旧答复，同组织现行知识仍能查询', () => {
  const records = [
    row('center', 'OrganizationalUnit', { nameZh: '研发中心' }),
    row('current', 'KnowledgeItem', { belongsToOrg: ['center'] }),
    { ...row('past', 'KnowledgeItem', { belongsToOrg: ['center'] }), knowledgeLibrary: { archive: { at: '2026-12-01' } } },
  ];
  const context = { user: { role: 'admin' }, records, profile: { role: 'center' }, canRead: () => true };
  assert.deepEqual(wenceRecords(context).records.map(item => item.id), ['center', 'current']);
  assert.equal(canViewWenceTurn(context, { dependencies: ['past'] }), false);
  assert.equal(canViewWenceTurn(context, { dependencies: ['current'] }), true);
});

test('中心公共成本只将未分摊部分留在内部成本，直接归属的成本仍去重', () => {
  const posting = { currency: 'CNY', currentStatus: 'confirmed', confirmedDate: '2026-11-15' };
  const records = [
    row('confirmed', 'ControlledConcept', { nameZh: '已确认' }),
    row('project-a', 'Project', {}),
    row('project-b', 'Project', {}),
    row('center-cost', 'CostRecord', { ...posting, amountFor: 'center', amount: 100 }),
    row('part-a', 'CostAllocation', { ...posting, allocatedFromCost: 'center-cost', amountFor: 'project-a', amount: 60 }),
  ];
  const report = () => financeView(records, '2026-11-01', '2026-11-30').totals[0];
  assert.equal(report().actualCosts, '100.00');
  assert.equal(report().internalOrUnallocatedCosts, '40.00');
  assert.equal(report().projects[0].costs, '60.00');
  records.push(row('part-b', 'CostAllocation', { ...posting, allocatedFromCost: 'center-cost', amountFor: 'project-b', amount: 40 }));
  assert.equal(report().actualCosts, '100.00');
  assert.equal(report().internalOrUnallocatedCosts, '0.00');
  assert.deepEqual(report().projects.map(project => project.costs), ['60.00', '40.00']);
  records.push(row('direct', 'CostRecord', { ...posting, amountFor: 'project-a', amount: 50 }),
    row('part-direct', 'CostAllocation', { ...posting, allocatedFromCost: 'direct', amountFor: 'project-a', amount: 50 }));
  assert.equal(report().actualCosts, '150.00');
  assert.equal(report().internalOrUnallocatedCosts, '0.00');
  assert.equal(report().projects[0].costs, '110.00');
});
const seed = () => [
  row('org', 'Organization', {}),
  row('center', 'OrganizationalUnit', { nameZh: '研发中心', orgUnitOf: 'org' }),
  row('team', 'Team', { orgUnitOf: 'center' }),
  row('outside', 'OrganizationalUnit', { orgUnitOf: 'org' }),
  row('li', 'Person', { nameZh: '李鹏博', belongsToOrg: 'center' }),
  row('employee', 'Person', { nameZh: '内组员工', belongsToOrg: 'team' }),
  row('other', 'Person', { nameZh: '外部员工', belongsToOrg: 'outside' }),
  row('employment1', 'Employment', { assignmentAgent: 'employee', employmentUnit: 'team', effectiveFrom: '2026-01-01' }),
  row('employment2', 'Employment', { assignmentAgent: 'employee', employmentUnit: 'center', effectiveFrom: '2026-10-01' }),
  row('employment3', 'Employment', { assignmentAgent: 'other', employmentUnit: 'outside', effectiveFrom: '2026-01-01' }),
  row('employment4', 'Employment', { assignmentAgent: 'li', employmentUnit: 'center', effectiveFrom: '2025-01-01', effectiveTo: '2026-10-01' }),
  row('confirmed', 'ControlledConcept', { nameZh: '已确认' }),
  row('contract-active', 'ControlledConcept', { nameZh: '已生效' }),
  row('contract-draft', 'ControlledConcept', { nameZh: '草稿' }),
  row('project', 'Project', { nameZh: '客户项目', ownedBy: 'employee' }),
  row('outside-prj', 'Project', { nameZh: '外部项目', ownedBy: 'other' }),
  row('signed-customer', 'Organization', { nameZh: '已签客户', description: '客户内部资料' }),
  row('draft-customer', 'Organization', { nameZh: '拟签客户' }),
  row('vendor', 'Organization', { nameZh: '供货方' }),
  row('order', 'Contract', { ownedBy: 'employee', hasCustomer: ['signed-customer'], hasParty: ['signed-customer', 'vendor'], currentStatus: 'contract-active' }),
  row('vendor-order', 'Contract', { ownedBy: 'employee', hasParty: ['draft-customer', 'vendor'], currentStatus: 'contract-active' }),
  row('opportunity', 'Opportunity', { ownedBy: 'employee', hasCustomer: ['signed-customer', 'draft-customer'] }),
  row('from-opportunity', 'Contract', { ownedBy: 'employee', contractFrom: ['opportunity'],
    hasParty: ['signed-customer', 'vendor'], currentStatus: 'contract-active' }),
  row('outside-order', 'Contract', { ownedBy: 'other', hasCustomer: 'draft-customer', currentStatus: 'contract-active' }),
  row('draft-order', 'Contract', { ownedBy: 'employee', hasCustomer: 'draft-customer', currentStatus: 'contract-draft' }),
  row('pay', 'CompensationRecord', { amountFor: 'employee', amount: 13500, currency: 'CNY', currentStatus: 'confirmed' }),
  row('pending-release', 'ProductVersion', { ownedBy: 'employee', description: '仍在等待回归' }),
  row('test-blocker', 'TestRequest', { targetsVersion: 'pending-release' }),
  row('in', 'FinancialRecord', { amountFor: 'project', amountKind: '已确认收入', amount: 1000000, currency: 'CNY', currentStatus: 'confirmed', confirmedDate: '2026-11-15' }),
  row('out', 'CostRecord', { amountFor: 'project', amount: 700000, currency: 'CNY', currentStatus: 'confirmed', confirmedDate: '2026-11-15' }),
  row('out-repeated', 'CostAllocation', { amountFor: 'project', allocatedFromCost: 'out', amount: 700000, currency: 'CNY', currentStatus: 'confirmed', confirmedDate: '2026-11-15' }),
  row('rd-out', 'CostRecord', { amountFor: 'center', amount: 200000, currency: 'CNY', currentStatus: 'confirmed', confirmedDate: '2026-11-15' }),
  row('outside-cost', 'CostRecord', { amountFor: 'outside-prj', amount: 999999, currency: 'CNY', currentStatus: 'confirmed', confirmedDate: '2026-11-15' }),
  row('budget-period', 'TimePeriod', { periodStart: '2026-01-01', periodEnd: '2027-01-01' }),
  row('budget', 'Budget', { amountFor: 'project', inPeriod: 'budget-period', amount: 680000, currency: 'CNY', currentStatus: 'confirmed' }),
  row('plan1', 'WorkAllocation', { workAssignee: 'employee', workFor: 'project', plannedStart: '2026-11-25T01:00:00Z', plannedEnd: '2026-11-25T04:00:00Z' }),
  row('plan2', 'WorkAllocation', { workAssignee: 'employee', workFor: 'project', plannedStart: '2026-11-25T03:00:00Z', plannedEnd: '2026-11-25T05:00:00Z' }),
];

test('问策同一周换人时沿用上轮统计区间，明确延长时计入周末', async t => {
  const password = randomBytes(18).toString('base64url');
  let periodRequest, staffingResult, lastInput;
  const app = createApp({ filename: ':memory:', initialPassword: password, initialAdmin: { username: 'admin' },
    seed: () => [...seed(), ...staffingWeek('center').map(item => item.id === 'WENCE-STAFF-B-JOB'
      ? { ...item, data: { ...item.data, effectiveTo: '2026-11-30' } } : item), row('weekend-training', 'TrainingActivity', {
      ownedBy: 'WENCE-STAFF-B', participatedBy: ['WENCE-STAFF-B'], currentStatus: '已安排',
      plannedStart: '2026-11-29T09:00:00+08:00', plannedEnd: '2026-11-29T11:00:00+08:00',
    })],
    wenceRuntimeOptions: { run: async ({ input, tools }) => {
      lastInput = input;
      if (input.问题 === '整理成周会材料。') return { value: { message: '周会草案已整理。' } };
      const first = input.对话.length === 0;
      const staffing = tools.find(item => item.name === 'read_center_staffing');
      assert.ok(staffing.reportsProgress);
      assert.ok(staffing.parameters.required.includes('usePreviousPeriod'));
      const report = await staffing.execute({
        asOf: '2026-11-25', personId: first ? 'WENCE-STAFF-A' : 'WENCE-STAFF-B',
        ...(periodRequest ?? { from: '2026-11-23', through: first ? '2026-11-27' : '2026-11-29' }),
      }, { callId: 'staffing' });
      staffingResult = report;
      return { value: { message: report.error || (report.staffing.length
        ? `${report.from} 至 ${report.through}，占用 ${report.staffing[0].bookedHours} 人时。` : `${report.snapshot} 没有有效任职。`) } };
    } },
  });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const headers = { 'Content-Type': 'application/json' };
  const login = await fetch(base + '/login', { method: 'POST', headers, body: JSON.stringify({ username: 'admin', password }) });
  assert.equal(login.status, 200);
  headers.Cookie = login.headers.get('set-cookie').split(';')[0];
  async function ask(message, threadId) {
    const response = await fetch(base + '/wence/chat', {
      method: 'POST', headers, body: JSON.stringify({ message, threadId, requestId: randomUUID() }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result.thread;
  }
  const first = await ask('核对周宁 2026 年 11 月 23 日到 27 日的人员负荷。');
  assert.match(first.messages.at(-1).message, /2026-11-27.*24 人时/u);
  const lookups = first.messages.at(-1).replyMeta.trace.filter(step => step.message === '已核对这位同事的排期和关联项目');
  assert.equal(lookups.length, 1);
  assert.match(lookups[0].details.action, /2026-11-23 至 2026-11-27.*在「研发中心」核对「周宁」的排期（任职部门为「排期核对组」）/u);
  assert.match(lookups[0].details.path, /从工作安排查到工作「接口联验」，再查到所属项目「排期核对项目」/u);
  assert.match(lookups[0].details.result, /占用 24 人时.*应出勤 40 人时.*填报 6.5 人时.*空档为 16 人时/u);
  const checked = first.messages.at(-1).replyMeta.trace.at(-1);
  assert.equal(checked.message, '已复核答复所用资料');
  assert.match(checked.details.action, /核对了 1 次查询/u);
  assert.match(checked.details.result, new RegExp('答复附有 ' + first.messages.at(-1).references.length + ' 处可回查的出处。', 'u'));
  await t.test('旧版排期回执可从问策历史读取，不显示没有记录的步骤或时间', async () => {
    const old = app.store.thread('admin', first.id);
    old.id = randomUUID();
    delete old.messages.at(-1).replyMeta.trace;
    app.store.saveThread('admin', old);
    const response = await fetch(base + '/wence?threadId=' + old.id, { headers });
    assert.equal(response.status, 200);
    const history = (await response.json()).thread;
    assert.deepEqual(history.messages.at(-1).replyMeta.trace, [{ message: '已核对 2026-11-23 至 2026-11-27 的人员排期' }]);
    assert.equal(app.store.thread('admin', old.id).messages.at(-1).replyMeta.trace, undefined);
  });
  const follow = await ask('同一周再看排期核对组的赵晴，培训和客户支持合计多少人时？', first.id);
  assert.match(follow.messages.at(-1).message, /2026-11-27.*5 人时/u);
  const unverified = follow.messages.at(-1).replyMeta.trace.find(step => step.details?.source.includes('出勤日历'));
  assert.match(unverified.details.result, /占用 5 人时.*没有完整的应出勤工时.*空档暂不能确认/u);
  const extended = await ask('同一周也把截止日期延长到周日，再查赵晴。', first.id);
  assert.match(extended.messages.at(-1).message, /2026-11-29.*7 人时/u);

  await t.test('换种问法也能沿用刚核对的起止日期', async () => {
    periodRequest = { usePreviousPeriod: true, asOf: undefined };
    const same = await ask('赵晴这边呢？时间照刚才的算。', first.id);
    assert.equal(same.messages.at(-1).message, '2026-11-23 至 2026-11-29，占用 7 人时。');
    const step = same.messages.at(-1).replyMeta.trace.find(item => item.details?.source.includes('出勤日历'));
    assert.match(step.details.action, /2026-11-25.*任职.*2026-11-23 至 2026-11-29/u);
    periodRequest = { usePreviousPeriod: true, asOf: '2026-11-30' };
    const changed = await ask('统计周照旧，改看 11 月 30 日赵晴是否在岗。', first.id);
    assert.equal(changed.messages.at(-1).message, '2026-11-30 没有有效任职。');
  });
  await t.test('先提旧周期再明确改期时按新月份计算', async () => {
    periodRequest = { from: '2026-11-23', through: '2026-11-27' };
    const week = await ask('核对周宁所在周的工作日投入。');
    periodRequest = { usePreviousPeriod: false, from: '2026-11-01', through: '2026-11-30' };
    const month = await ask('同一周的结果先保留，改为该月整月汇总赵晴的投入。', week.id);
    assert.equal(month.messages.at(-1).message, '2026-11-01 至 2026-11-30，占用 7 人时。');
  });
  await t.test('新会话没有可沿用的统计区间', async () => {
    periodRequest = { usePreviousPeriod: true };
    const empty = await ask('照刚才的时间查一次。');
    assert.match(empty.messages.at(-1).message, /没有可沿用的人员统计区间/u);
  });
  await t.test('单日查询也可沿用，区间选项与新日期不能冲突', async () => {
    periodRequest = { from: '2026-11-29' };
    const single = await ask('请核对周日的投入。');
    periodRequest = { usePreviousPeriod: true };
    const repeated = await ask('按刚才那一天查赵晴。', single.id);
    assert.equal(repeated.messages.at(-1).message, '2026-11-29 至 2026-11-29，占用 2 人时。');
    periodRequest = { usePreviousPeriod: true, from: '2026-11-01' };
    assert.match((await ask('核对区间。', single.id)).messages.at(-1).message, /无需另填起止日期/u);
    periodRequest = { usePreviousPeriod: 'false' };
    assert.match((await ask('核对区间。', single.id)).messages.at(-1).message, /请明确是否沿用/u);
  });
  await t.test('同周新增支援先扣候选空档，空档不明时不推算缺口', async () => {
    periodRequest = { usePreviousPeriod: false, from: '2026-11-23', through: '2026-11-27' };
    const week = await ask('核对周宁 11 月 23 日到 27 日的排期。');
    assert.ok(!Object.hasOwn(staffingResult, 'supportImpact'));

    periodRequest = { usePreviousPeriod: true, asOf: undefined, personId: 'WENCE-STAFF-A', supportHours: 24 };
    const support = await ask('同一周让周宁再支援 24 人时，至少缺多少人时？', week.id);
    assert.deepEqual(staffingResult.supportImpact, { supportHours: 24, candidateGapHours: 16, shortfallHours: 8 });
    const step = support.messages.at(-1).replyMeta.trace.find(item => item.details?.source.includes('出勤日历'));
    assert.match(step.details.action, /2026-11-25.*任职.*2026-11-23 至 2026-11-27/u);
    assert.match(step.details.action + step.details.result, /支援 24 人时/u);
    assert.match(step.details.result, /缺口 8 人时/u);
    assert.match(step.details.result, /优先支援.*原任务 16 人时.*支援 24 人时.*原任务顺延 8 人时/u);
    assert.match(step.details.result, /保留原排期.*原任务 24 人时.*支援 16 人时.*支援顺延 8 人时/u);

    periodRequest = { ...periodRequest, supportHours: 8 };
    await ask('同一周改成支援 8 人时呢？', week.id);
    assert.deepEqual(staffingResult.supportImpact, { supportHours: 8, candidateGapHours: 16, shortfallHours: 0 });

    periodRequest = { ...periodRequest, personId: 'WENCE-STAFF-B' };
    await ask('同一周换赵晴支援 8 人时，能核算缺口吗？', week.id);
    assert.deepEqual(staffingResult.supportImpact, { supportHours: 8, candidateGapHours: null, shortfallHours: null });
    assert.equal(staffingResult.supportOptions, undefined);
    for (const change of [{ personId: undefined }, { supportHours: -1 }]) {
      periodRequest = { usePreviousPeriod: false, from: '2026-11-23', through: '2026-11-27',
        personId: 'WENCE-STAFF-A', supportHours: 8, ...change };
      await ask('复核这次追加支援。', week.id);
      assert.match(staffingResult.error, /指定人员和大于零的新增人时/u);
    }
  });
  await t.test('经过一轮未查询人员的周会草稿后，仍能按原人原周复核两案，改人后不沿用原测算', async () => {
    periodRequest = { from: '2026-11-23', through: '2026-11-27', supportHours: 24 };
    const measured = await ask('周宁抽调三天，每天八小时。');
    const expected = {
      fixedHours: 0,
      prioritizeSupport: { originalHours: 16, supportHours: 24, deferOriginal: 8, deferSupport: 0 },
      keepOriginal: { originalHours: 24, supportHours: 16, deferOriginal: 0, deferSupport: 8 },
    };
    assert.deepEqual(staffingResult.supportOptions, expected);
    await ask('整理成周会材料。', measured.id);
    assert.deepEqual(lastInput.上次支援测算.supportOptions, expected);
    periodRequest = { usePreviousPeriod: true, asOf: undefined, personId: 'WENCE-STAFF-A', supportHours: 24 };
    await ask('还是同一个人，请再比较两种安排。', measured.id);
    assert.deepEqual(lastInput.上轮人员统计区间, { from: '2026-11-23', through: '2026-11-27', asOf: '2026-11-25' });
    assert.equal(lastInput.上次支援测算.personId, 'WENCE-STAFF-A');
    assert.deepEqual(staffingResult.supportOptions, expected);
    periodRequest = { usePreviousPeriod: true, personId: 'WENCE-STAFF-B' };
    await ask('改查赵晴的已排工作。', measured.id);
    await ask('整理成周会材料。', measured.id);
    assert.equal(lastInput.上次支援测算, undefined);
  });
});

test('调配两案只挪生效工作，保留请假和重叠培训支持，超出可调整总量时仍有顺延', () => {
  const base = [...seed(), ...staffingWeek('center')];
  const person = 'WENCE-STAFF-A';
  const plan = (records, hours = 24) => personnelView(records, '2026-11-25', '2026-11-23', '2026-11-27',
    person, 'WENCE-STAFF-TEAM', hours).supportOptions;
  const leave = row('leave', 'LeaveRequest', { assignmentAgent: person, effectiveFrom: '2026-11-26', effectiveTo: '2026-11-27',
    currentStatus: '已批准', effortValue: 8, effortUnit: 'person-hour' });
  const busy = [...base, leave];
  assert.deepEqual(plan(busy), {
    fixedHours: 8,
    prioritizeSupport: { originalHours: 8, supportHours: 24, deferOriginal: 16, deferSupport: 0 },
    keepOriginal: { originalHours: 24, supportHours: 8, deferOriginal: 0, deferSupport: 16 },
  });
  assert.deepEqual(plan(busy, 37.5).prioritizeSupport, { originalHours: 0, supportHours: 32, deferOriginal: 24, deferSupport: 5.5 });
  assert.deepEqual(plan(base, 8).prioritizeSupport, plan(base, 8).keepOriginal);
  const mixed = base.map(item => ['WENCE-STAFF-TRAINING', 'WENCE-STAFF-SUPPORT'].includes(item.id)
    ? { ...item, data: { ...item.data, participatedBy: [person] } } : item);
  assert.equal(plan(mixed), undefined);
  const timed = mixed.filter(item => item.id !== 'WENCE-STAFF-ALLOCATION');
  assert.equal(plan(timed).fixedHours, 5);
  assert.deepEqual(plan(timed, 40).prioritizeSupport, { originalHours: 0, supportHours: 35, deferOriginal: 0, deferSupport: 5 });
  assert.equal(plan(base.map(item => item.type === 'AttendanceSummary'
    ? { ...item, data: { ...item.data, effortValue: 16 } } : item)), undefined);
});

test('问策按复核的应出勤、排期、实报分别核算本人负荷并追溯项目', () => {
  const week = '2026-11-23';
  const base = [...seed(), ...staffingWeek('center')];
  const person = 'WENCE-STAFF-A', colleague = 'WENCE-STAFF-B';
  const review = (data, id = person, start = week, end = '2026-11-27') =>
    personnelView(data, '2026-11-25', start, end, id, 'WENCE-STAFF-TEAM');
  const report = review(base);
  const [staff] = report.staffing;
  assert.deepEqual([staff.availableHours, staff.bookedHours, staff.candidateGapHours, staff.actualReportedHours], [40, 24, 16, 6.5]);
  assert.deepEqual(staff.affectedProjects.map(item => item.id), ['WENCE-STAFF-PROJECT']);
  for (const id of ['WENCE-STAFF-TASK', 'WENCE-STAFF-PROJECT', 'WENCE-STAFF-LOG', 'WENCE-STAFF-CALENDAR']) assert.ok(report.references.includes(id));
  assert.deepEqual(report.workload.map(item => item.id), ['WENCE-STAFF-ALLOCATION', 'WENCE-STAFF-LOG']);
  const training = review(base, colleague);
  assert.equal(training.availableHours, null);
  assert.equal(training.staffing[0].bookedHours, 5);
  assert.equal(training.staffing[0].candidateGapHours, null);
  assert.deepEqual(training.workload.map(item => item.type), ['TrainingActivity', 'SupportActivity']);
  assert.equal(review(base, person, '2026-11-26', '2026-11-26').workload.length, 0);
  assert.equal(review(base, person, '2026-11-24', '2026-11-25').staffing[0].bookedHours, null);

  const calendar = base.find(item => item.id === 'WENCE-STAFF-CALENDAR');
  for (const alternative of [{ recordBasis: '实到工时' }, { isComplete: false }, { currentStatus: '草稿' }, { aboutEntity: [person, colleague] }]) {
    const [partial] = review(base.map(item => item === calendar ? { ...item, data: { ...item.data, ...alternative } } : item)).staffing;
    assert.equal(partial.availableHours, null);
    assert.equal(partial.candidateGapHours, null);
    assert.equal(partial.bookedHours, 24);
  }
  assert.equal(review([...base, { ...calendar, id: 'duplicate' }]).availableHours, null);
  const overlap = row('假条', 'LeaveRequest', { ownedBy: person, effectiveFrom: week, effectiveTo: '2026-11-24',
    currentStatus: '已批准', effortValue: 4, effortUnit: 'person-hour' });
  assert.equal(review([...base, overlap]).staffing[0].bookedHours, null);
  const logged = base.find(item => item.id === 'WENCE-STAFF-LOG');
  const unsupported = review(base.map(item => item === logged ? { ...item, data: { ...item.data, effortUnit: '人天' } } : item));
  assert.equal(unsupported.staffing[0].actualReportedHours, null);
  assert.equal(unsupported.staffing[0].actualLogCount, 1);
  const draft = review(base.map(item => item === logged ? { ...item, data: { ...item.data, currentStatus: '草稿' } } : item));
  assert.equal(draft.staffing[0].actualLogCount, 0);
  const endOfContract = base.find(item => item.id === person + '-JOB');
  const departed = review(base.map(item => item === endOfContract ? { ...item, data: { ...item.data, effectiveTo: week } } : item));
  assert.equal(departed.confirmedPeople, 0);
  assert.deepEqual(departed.outsideEffectiveDates.map(item => item.id), [person]);
  assert.equal(review(base.filter(item => item !== endOfContract)).unverifiedPeople, 1);
});

test('问策排期的最后占用日与原件失效边界相差一天，日报仍是当天', () => {
  const rows = staffingWeek('center');
  const plan = rows.find(item => item.type === 'WorkAllocation');
  const review = personnelView(rows, '2026-11-25', '2026-11-23', '2026-11-27', 'WENCE-STAFF-A');
  assert.deepEqual(review.workload.map(item => [item.from, item.to]), [
    ['2026-11-23', '2026-11-25'], ['2026-11-23', '2026-11-23'],
  ]);
  assert.ok(review.workload.every(item => !Object.hasOwn(item, 'exclusiveTo')));
  assert.equal(scopedRecordFields(plan, new Map())['失效日期（不含当日）'], '2026-11-26');
  const next = row('next', 'WorkAllocation', { ...plan.data, effectiveFrom: '2026-11-26', effectiveTo: '2026-11-28', effortValue: 16 });
  const adjacent = personnelView([...rows, next], '2026-11-25', '2026-11-23', '2026-11-27', 'WENCE-STAFF-A');
  assert.equal(adjacent.staffing[0].bookedHours, 40);
  assert.equal(adjacent.staffing[0].candidateGapHours, 0);
  next.data.effectiveFrom = '2026-11-25';
  const overlap = personnelView([...rows, next], '2026-11-25', '2026-11-23', '2026-11-27', 'WENCE-STAFF-A');
  assert.equal(overlap.staffing[0].bookedHours, null);
});

test('问策区分团队应出勤合计缺失和个人完整应出勤', () => {
  const rows = staffingWeek('center');
  const report = personnelView(rows, '2026-11-25', '2026-11-23', '2026-11-27', undefined, 'WENCE-STAFF-TEAM');
  assert.equal(report.availableHours, null);
  assert.match(report.availability, /团队.*应出勤合计/u);
  const first = report.staffing.find(item => item.id === 'WENCE-STAFF-A');
  assert.deepEqual([first.availableHours, first.bookedHours, first.actualReportedHours, first.candidateGapHours], [40, 24, 6.5, 16]);
});

test('问策按本人的出勤对象取数，按工作安排实际结束时间核对历史和未来', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-25T12:00:00+08:00') });
  const person = 'WENCE-STAFF-A', calendarId = 'WENCE-STAFF-CALENDAR', allocationId = 'WENCE-STAFF-ALLOCATION';
  const base = [...seed(), ...staffingWeek('center')];
  const original = base.find(item => item.id === allocationId);
  const calendar = base.find(item => item.id === calendarId);
  const ended = row('ended', 'ControlledConcept', { nameZh: '已结束' });
  const summary = { ...calendar, data: { ...calendar.data, ownedBy: undefined } };
  const rest = base.filter(item => ![allocationId, calendarId].includes(item.id));
  const event = (time) => row('end-event', 'StateRecord', { stateOf: allocationId, stateValue: ended.id,
    stateDimension: '业务办理', recordedAt: time });
  function review(change, time, { attendance = summary, from = '2026-11-23', through = '2026-11-27', hidden = [] } = {}) {
    const allocation = { ...original, data: { ...original.data, currentStatus: ended.id, ...change } };
    const all = [...rest, allocation, attendance, ended, ...(time ? [event(time)] : [])];
    const { records } = wenceScope({ id: 'admin', role: 'admin' }, all, item => !hidden.includes(item.id));
    assert.ok(!records.some(item => item.type === 'StateRecord'));
    return personnelView(records, '2026-11-25', from, through, person, 'WENCE-STAFF-TEAM');
  }
  const endedBefore = review({}, '2026-11-20T15:00:00+08:00');
  assert.equal(endedBefore.staffing[0].availableHours, 40);
  assert.equal(endedBefore.staffing[0].bookedHours, 0);
  assert.deepEqual(endedBefore.staffing[0].affectedProjects, []);
  assert.equal(endedBefore.staffing[0].actualReportedHours, 6.5);
  const endedAfter = review({}, '2026-11-26T00:00:00+08:00');
  assert.equal(endedAfter.staffing[0].bookedHours, 24);
  assert.equal(endedAfter.staffing[0].affectedProjects[0].id, 'WENCE-STAFF-PROJECT');
  assert.equal(review({}, '2026-11-24T12:00:00+08:00').staffing[0].bookedHours, null);
  const timed = { plannedStart: '2026-11-23T09:00:00+08:00', plannedEnd: '2026-11-23T17:00:00+08:00' };
  assert.equal(review(timed, '2026-11-23T12:00:00+08:00').staffing[0].bookedHours, 3);
  assert.equal(review(timed, '2026-11-23T08:45:00+08:00').staffing[0].affectedProjects.length, 0);
  assert.equal(review({}, '2026-11-26T12:00:00+08:00', { hidden: ['end-event'] }).staffing[0].bookedHours, null);
  const future = review({ effectiveFrom: '2099-11-23', effectiveTo: '2099-11-26' }, undefined,
    { from: '2099-11-23', through: '2099-11-27' });
  assert.equal(future.staffing[0].affectedProjects.length, 0);
  for (const fields of [{ aboutEntity: 'other' }, { aboutEntity: [person, 'other'] }, { belongsToOrg: 'outside' }]) {
    const view = review({}, undefined, { attendance: { ...summary, data: { ...summary.data, ...fields } } });
    assert.ok(!view.references.includes(calendarId));
  }
  const restricted = review({}, undefined, { hidden: [calendarId] });
  assert.equal(restricted.staffing[0].availableHours, null);
  assert.equal(restricted.staffing[0].candidateGapHours, null);
  assert.ok(!JSON.stringify(restricted).includes(calendarId));
});

test('合同只带出可读客户的名称，不扩大到供应商、客户其他业务或被撤权的客户', () => {
  const scope = hidden => wenceScope({ id: 'admin', role: 'admin' }, seed(), row => row.id !== hidden).records;
  const view = scope();
  const customer = view.find(row => row.id === 'signed-customer');
  assert.deepEqual(customer?.data, { nameZh: '已签客户' });
  assert.equal(customer.wenceEvidence, 'limited');
  assert.ok(!view.some(row => ['vendor', 'outside-order'].includes(row.id)));
  assert.ok(!scope('signed-customer').some(row => row.id === 'signed-customer'));
  assert.ok(!wenceScope({ id: 'admin', role: 'admin' }, seed(), row => !['order', 'opportunity'].includes(row.id))
    .records.some(row => row.id === 'signed-customer'));
});

test('问策续问扩大和收窄签约名单，按本轮可见原件核对客户、合同与历史引用', async t => {
  const initialPassword = randomBytes(18).toString('base64url');
  const calls = [];
  let afterRead, omitReferences = false, explainExclusions = false, verifyContracts = false, selectSigned = false;
  let overExplain = false;
  const app = createApp({ filename: ':memory:', initialPassword, initialAdmin: { username: 'admin' },
    memoryBackend: null, weknoraClient: null, seed: () => [...seed().map(item => item.id === 'draft-order'
      ? { ...item, data: { ...item.data, nameZh: '试用合同' } } : item),
      row('renewal', 'Contract', { nameZh: '续期合同', ownedBy: 'employee', hasCustomer: 'signed-customer', currentStatus: 'contract-draft' })],
    wenceRuntimeOptions: { run: async ({ input, tools }) => {
      const signedOnly = selectSigned || Object.hasOwn(input, '当前签约范围');
      const tool = tools.find(item => item.name === 'read_customer_evidence');
      const { customers } = await tool.execute({ signedOnly }, { callId: randomUUID() });
      calls.push({ signedOnly, customers, history: input.对话.length });
      if (overExplain) {
        const { customers: withoutFlag } = await tool.execute({}, { callId: randomUUID() });
        calls.at(-1).sources = [input.当前签约范围, input.未计入的合同记录, withoutFlag];
        // 模拟模型自行解释排除原因并带回旧合同，即使如此也不能扩大用户限定的引用范围。
        return { value: { message: '已签约共1家，未计入试用合同和续期合同。',
          referenceIds: ['signed-customer', 'order', 'from-opportunity', 'draft-order', 'renewal'] } };
      }
      // 用工具实际返回的客户和合同状态组装答复，故意夹带旧轮出处和未读原件。
      const facts = customers.map(customer => ({ ...customer,
        contracts: customer.contracts.filter(item => !signedOnly || item.signed) }));
      const entries = facts.map(item => item.title + '（' + item.contracts.map(x => x.status).sort().join('、') + '）').sort();
      const ids = facts.flatMap(item => [item.id, ...item.contracts.map(contract => contract.id)]);
      let message = '共' + entries.length + '家：' + entries.join('，');
      if (verifyContracts) {
        const result = await tools.find(item => item.name === 'find_center_records').execute({ type: 'Contract' }, { callId: randomUUID() });
        ids.push(...result.records.map(record => record.id));
        message += '。本次已排除草稿。';
      } else if (explainExclusions) {
        const excluded = input.未计入的合同记录;
        message += '。未计入' + excluded.map(c => c.title + '（' + c.status + '）').sort().join('、');
        ids.push(...excluded.map(c => c.id));
      }
      afterRead?.();
      const previous = input.对话.at(-1)?.references ?? [];
      return { value: { message, referenceIds: omitReferences ? [] : [...ids, ...previous.map(ref => ref.id), 'outside-order', 'vendor-order'] } };
    } },
  });
  t.after(() => app.close());
  const { salt, hash } = await passwordCredentials(initialPassword);
  app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash) VALUES (?,?,?,?,?,?)').run('lipengbo','李鹏博','director','li',salt,hash);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const headers = { 'Content-Type': 'application/json' };
  const login = await fetch(base + '/login', { method: 'POST', headers, body: JSON.stringify({ username: 'lipengbo', password: initialPassword }) });
  assert.equal(login.status, 200);
  headers.Cookie = login.headers.get('set-cookie').split(';')[0];
  await login.arrayBuffer();
  async function request(path, body, status = 200) {
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    return result;
  }
  const ask = async (message, threadId, status) => (await request('/wence/chat', { message, threadId, requestId: randomUUID() }, status)).thread;
  const history = async id => (await request('/wence?threadId=' + id)).thread;
  const refs = thread => thread.messages.at(-1).references.map(item => item.id).sort();
  const signed = ['from-opportunity', 'order', 'signed-customer'];
  const all = ['draft-customer', 'draft-order', ...signed, 'renewal'].sort();
  function change(id, fields) {
    const item = app.store.records().find(record => record.id === id);
    app.store.save([{ ...item, version: item.version + 1, data: { ...item.data, ...fields } }]);
  }
  await t.test('上轮限定已签约，扩大后同时列出仅有草稿的客户', async () => {
    const first = await ask('只统计已签约的客户。');
    assert.deepEqual(refs(first), signed);
    const second = await ask('刚才只看已签约客户，这次把只有草稿合同的客户也列进来。', first.id);
    assert.equal(calls.at(-1).signedOnly, false);
    assert.equal(calls.at(-1).history, 2);
    assert.equal(second.messages.at(-1).message, '共2家：已签客户（已生效、已生效、草稿），拟签客户（草稿）');
    assert.deepEqual(refs(second), all);
    assert.deepEqual(refs(await history(first.id)), all);
  });
  await t.test('收窄后不把草稿、未签客户或上轮旧引用列为签约依据', async () => {
    const broad = await ask('请把已签约和只有草稿的客户都列出。');
    assert.deepEqual(refs(broad), all);
    const narrowed = await ask('现在只保留已签约客户，排除草稿。', broad.id);
    assert.equal(calls.at(-1).signedOnly, true);
    assert.equal(narrowed.messages.at(-1).message, '共1家：已签客户（已生效、已生效）');
    assert.deepEqual(refs(narrowed), signed);
    const restored = await history(broad.id);
    assert.deepEqual(refs(restored), signed);
    assert.deepEqual(restored.messages[1].references.map(item => item.id).sort(), all);
    const customer = restored.messages.at(-1).references.find(item => item.id === 'signed-customer');
    assert.equal(customer.route, 'wence?evidence=signed-customer');
    const { evidence } = await request('/wence?evidenceId=' + customer.id);
    assert.equal(evidence.title, '已签客户');
    assert.doesNotMatch(JSON.stringify(evidence), /客户内部资料/u);
    for (const id of ['order', 'from-opportunity']) assert.equal((await request('/records/' + id)).record.data.currentStatus, 'contract-active');
  });
  await t.test('省略签约词的追问按本轮实际查询范围过滤旧出处', async () => {
    const grouped = await ask('把已签约和拟签客户分成两组列出。');
    selectSigned = true;
    const selected = await ask('只保留第一组，附合同原件。', grouped.id);
    selectSigned = false;
    assert.equal(calls.at(-1).history, 2);
    assert.equal(selected.messages.at(-1).message, '共1家：已签客户（已生效、已生效）');
    assert.deepEqual(refs(selected), signed);
  });
  await t.test('另查全部合同时，供货方合同和老客户的续约草稿不能充当签约依据', async () => {
    verifyContracts = true;
    const summary = await ask('查合同，客户只统计已签约的。');
    verifyContracts = false;
    assert.deepEqual(refs(summary), signed);
  });
  await t.test('只要签约清单时预取、客户工具和引文都不带出未签明细，模型的额外说明不能扩大范围', async () => {
    overExplain = true;
    try {
      for (const question of ['客户统计以已签约为准。只列符合条件的客户和对应合同原件。', '只看已签约客户，排除草稿。',
        '仅列已签约客户，不需要说明哪些合同未计入。', '只列出已签约客户（排除草稿）',
        '只看已签约客户有哪些（排除草稿）？', '请只列已签约客户明细（排除草稿）',
        '请只列已签约客户明细并排除草稿。', '只看已签约客户，排除草稿后有哪些客户？']) {
        const answer = await ask(question);
        assert.deepEqual(refs(answer), signed);
        const { customers, sources: [prefetched, excluded, withoutFlag] } = calls.at(-1);
        assert.deepEqual(excluded, []);
        for (const items of [customers, prefetched, withoutFlag]) {
          assert.deepEqual(items.map(c => c.id), ['signed-customer']);
          assert.deepEqual(items[0].contracts.map(c => c.id).sort(), ['from-opportunity', 'order']);
        }
      }
    } finally { overExplain = false; }
  });
  await t.test('未指定出处时也只列签约依据，明确追问排除原因可回查草稿合同', async () => {
    omitReferences = true;
    const answer = await ask('客户统计以已签约为准。');
    omitReferences = false;
    assert.deepEqual(refs(answer), signed);
    explainExclusions = true;
    try {
      for (const question of ['只看已签约客户，另请说明哪些合同未计入。', '只看已签约客户，列出被排除的合同。',
        '只看已签约客户，排除了哪些合同？', '只看已签约客户，请解释排除草稿的原因。']) {
        const explanation = await ask(question, answer.id);
        assert.match(explanation.messages.at(-1).message, /未计入续期合同（草稿）、试用合同（草稿）/u);
        assert.deepEqual(refs(explanation), [...signed, 'draft-order', 'renewal'].sort());
      }
    } finally { explainExclusions = false; }
  });
  await t.test('办理中合同变化拒绝保存，重查按新状态引用，撤权后历史和续问不再带出原件', async () => {
    const first = await ask('列出已签约和拟签客户。');
    afterRead = () => change('order', { currentStatus: 'contract-draft' });
    await ask('只查已签约客户。', first.id, 409);
    afterRead = undefined;
    assert.equal(app.store.thread('lipengbo', first.id).messages.length, 2);
    assert.deepEqual((await history(first.id)).messages, []);
    const next = await ask('仅列已签约客户。', first.id);
    assert.deepEqual(refs(next), ['from-opportunity', 'signed-customer']);
    change('from-opportunity', { securityLevel: 'restricted', ownedBy: 'other' });
    await request('/records/from-opportunity', undefined, 404);
    assert.deepEqual((await history(first.id)).messages, []);
    const empty = await ask('现在仅限已签约客户。', first.id);
    assert.deepEqual(calls.at(-1), { signedOnly: true, customers: [], history: 0 });
    assert.deepEqual(refs(empty), []);
    assert.doesNotMatch(JSON.stringify(empty), /from-opportunity|客户内部资料/u);
  });
});

test('问策面向两个指定账号，统计按研发中心范围计算，历史只供本人查看', async t => {
  const initialPassword = randomBytes(18).toString('base64url');
  const calls = [];
  const scopes = new Map([
    ['只看已签约的客户', true], ['仅汇总已经签订合同的客户', true], ['客户统计以已签约为准', true],
    ['不只看已签约客户，还要列出待签客户', false], ['统计范围不限于已签约客户', false],
    ['只统计本月项目，另列已签约客户和草稿', false], ['范围包括已签约客户和意向客户', false],
    ['客户统计范围：已签约客户', true], ['把范围缩小到已签约客户', true], ['只看已签约客户（排除草稿）', true],
    ['不要局限于已签约客户', false], ['不再局限于已签约客户', false], ['只看已签约客户和意向客户', false],
    ['不必局限于已签约客户', false], ['不要求只看已经签订合同的客户', false],
    ['不应只看已签约客户', false], ['只统计已签约客户和潜在客户', false],
    ['只统计不是已签约的客户', false], ['只看除已签约客户以外的客户', false],
    ['只统计已签约客户，也要列出待签客户', false], ['先列草稿客户，再只列已签约客户', false],
    ['仅列已签客户，不列拟签客户', true], ['上轮包含拟签客户，这次只看已签约客户', true],
    ['客户只列已签约和草稿两类', false],
  ]);
  const app = createApp({ filename: ':memory:', seed, initialPassword, initialAdmin: { username: 'admin' },
    wenceRuntimeOptions: { run: async ({input, tools, systemPrompt}) => {
      calls.push(input);
      const tool = name => tools.find(item => item.name === name);
      if (['哪些交付需要协调？', '哪些交付需要复核？', '交付核对依据有更新'].includes(input.问题)) {
        if (input.已核对记录) {
          assert.equal(tools.length, 0);
          assert.match(systemPrompt, /根据已核对记录/u);
          assert.deepEqual(input.已核对记录[0].结果.records.map(item => item.id), ['project']);
          return { value: { message: '请先核对巡检项目的交付安排。', referenceIds: ['project', 'outside-prj'] } };
        }
        await tool('find_center_records').execute({ type: 'Project' }, { callId: 'project-search' });
        if (input.问题 === '交付核对依据有更新') {
          const project = app.store.records().find(item => item.id === 'project');
          app.store.save([{ ...project, version: project.version + 1, data: { ...project.data, nameZh: '更新后的巡检项目' } }]);
        }
        throw Object.assign(new Error('模型检索已结束'), { status: 502,
          code: input.问题 === '哪些交付需要协调？' ? 'budget_exceeded' : 'invalid_model_result' });
      }
      if (input.问题 === '没有业务依据时的格式错误') {
        assert.equal(input.已核对记录, undefined);
        throw Object.assign(new Error('模型输出格式错误'), { status: 502, code: 'invalid_model_result' });
      }
      if (input.问题.includes('薪酬')) {
        const pay = await tool('read_individual_compensation').execute({ personId: 'employee' }, { callId: 'pay' });
        if (input.问题.includes('内组员工')) assert.equal(pay.results[0].amount, 13500);
        else assert.equal(pay.found, false);
        return {value: {message: '已按提问范围核对薪酬。', referenceIds: ['pay']}};
      }
      assert.equal(tool('read_individual_compensation'), undefined);
      if (input.问题.startsWith('核对拟签客户的合同状态')) {
        const { customers } = await tool('read_customer_evidence').execute({ signedOnly: false }, { callId: 'customer-check' });
        const draft = customers.find(item => item.id === 'draft-customer').contracts[0];
        assert.equal(draft.signed, false);
        const restricted = input.问题.endsWith('，当前状态不可读');
        if (restricted) assert.equal(Object.hasOwn(draft, 'status'), false);
        else assert.equal(draft.status, '草稿');
        assert.match(tool('read_customer_evidence').description, /没有状态时说明当前无法核实/u);
        return { value: { message: restricted ? '当前无法核实具体状态。' : '当前为草稿。', referenceIds: ['draft-order'] } };
      }
      if (scopes.has(input.问题) && !input.当前签约范围) return { value: { message: '已按提问范围核对。', referenceIds: [] } };
      if (scopes.has(input.问题) || input.问题.includes('已签约')) {
        assert.deepEqual(input.当前签约范围.map(item => item.id), ['signed-customer']);
        assert.deepEqual(input.当前签约范围[0].contracts.map(item => item.id).sort(), ['from-opportunity', 'order']);
        assert.deepEqual(input.未计入的合同记录, []);
        if (input.问题 === '仅汇总已签约客户并附原件') {
          if (!Object.hasOwn(input, '已核对记录')) throw Object.assign(new Error('模型输出格式错误'), { status: 502, code: 'invalid_model_result' });
          assert.deepEqual(input.已核对记录, []);
          assert.equal(tools.length, 0);
        }
        return {value: {message: '仅找到一名已签客户。', referenceIds: ['order']}};
      }
      if (input.问题.includes('盈亏')) {
        const facts = await tool('read_center_finance').execute({ from: '2026-01-01', through: '2026-12-31' }, { callId: 'f' });
        assert.equal(facts.totals[0].recordedCenterBalance, '100000.00');
        assert.equal(facts.totals[0].projects[0].balance, '300000.00');
        assert.equal(facts.totals[0].projects[0].budgetDifference, '20000.00');
        assert.equal(facts.fullCoverageVerified, false);
        assert.ok(!facts.references.includes('outside-cost'));
        return { value: { message: '客户项目结余30万元，已覆盖的中心结余10万元。', referenceIds: ['in', 'out', 'rd-out', 'outside-cost'] } };
      }
      const people = await tool('read_center_staffing').execute({ asOf: '2026-11-25', from: '2026-11-25', through: '2026-11-25',
        organizationId: 'team' }, { callId: 'p' });
      assert.equal(people.confirmedPeople, 1);
      assert.equal(people.rosterPeople, 1);
      assert.equal(people.availableHours, null);
      assert.equal(people.staffing[0].totalReservedTimedHours, 4);
      return { value: { message: '当日在岗1人。', referenceIds: ['employee', 'outside-prj'] } };
    } },
  });
  t.after(() => app.close());
  const { salt, hash } = await passwordCredentials(initialPassword);
  app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash) VALUES (?,?,?,?,?,?)').run('lipengbo','李鹏博','director','li',salt,hash);
  app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash) VALUES (?,?,?,?,?,?)').run('new-admin','另一位管理员','admin','other',salt,hash);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function request(path, cookie, body, expected = 200, method = body ? 'POST' : 'GET') {
    const response = await fetch(base + path, { method, headers: { ...(cookie && { Cookie: cookie }), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return { result, session: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = async username => (await request('/login', null, { username, password: initialPassword })).session;
  const admin = await login('admin'), li = await login('lipengbo');
  for (const username of ['member', 'manager', 'new-admin']) {
    const cookie = await login(username);
    assert.equal((await request('/state', cookie)).result.canUseWence, false);
    await request('/wence', cookie, undefined, 403);
    await request('/wence/chat', cookie, { message: '查中心人数', requestId: randomUUID() }, 403);
  }
  assert.equal((await request('/state', li)).result.canUseWence, true);
  const { result: { thread } } = await request('/wence/chat', li, { message: '现在中心多少人？', requestId: randomUUID() });
  assert.deepEqual(thread.messages.at(-1).references.map(item => item.id), ['employee']);
  assert.deepEqual((await request('/wence', admin)).result.threads, []);
  await request('/wence?threadId=' + thread.id, admin, undefined, 404);
  await request('/assistant/history/' + thread.id, admin, {}, 404, 'DELETE');
  const reopened = await login('lipengbo');
  const payload = { message: '再核对今年盈亏', threadId: thread.id, requestId: randomUUID() };
  const { result: followed } = await request('/wence/chat', reopened, payload);
  assert.match(JSON.stringify(calls.at(-1).对话), /当日在岗1人/u);
  assert.deepEqual(followed.thread.messages.at(-1).references.map(item => item.id), ['in', 'out', 'rd-out']);
  const financeStep = followed.thread.messages.at(-1).replyMeta.trace.find(step => step.details?.source.includes('分摊'));
  assert.match(financeStep.details.result, /账面结余 100000.00 人民币元/u);
  assert.doesNotMatch(JSON.stringify(financeStep), /outside-cost|外部员工/u);
  assert.equal((await request('/wence/chat', reopened, payload)).result.thread.messages.length, 4);
  assert.equal(calls.length, 2);
  await request('/assistant/history/' + thread.id, reopened, {}, 200, 'DELETE');
  await request('/wence?threadId=' + thread.id, reopened, undefined, 404);
  const actualScopes = new Map();
  for (const message of scopes.keys()) {
    const signed = await request('/wence/chat', admin, { message, requestId: randomUUID() });
    actualScopes.set(message, Object.hasOwn(calls.at(-1), '当前签约范围'));
    if (actualScopes.get(message)) assert.equal(signed.result.thread.messages.at(-1).references[0].id, 'order');
  }
  assert.deepEqual(actualScopes, scopes);
  const grouped = await request('/wence/chat', admin, { message: '查中心薪酬汇总', requestId: randomUUID() });
  assert.equal(grouped.result.thread.messages.at(-1).references.length, 0);
  assert.match(JSON.stringify(grouped.result.thread.messages.at(-1).replyMeta.trace), /未能在本轮明确指定并获准的范围内核对/u);
  const detail = await request('/wence/chat', admin, { message: '查内组员工的个人薪酬', requestId: randomUUID() });
  assert.equal(detail.result.thread.messages.at(-1).references[0].id, 'pay');
  const compensation = detail.result.thread.messages.at(-1).replyMeta.trace.find(step => step.details?.source.includes('薪酬'));
  assert.match(compensation.details.result, /查到可核对的记录/u);
  assert.doesNotMatch(JSON.stringify(compensation), /内组员工|13500|employee|CNY/u);
  const broad = await request('/wence/chat', admin, { message: '哪些交付需要协调？', requestId: randomUUID() });
  assert.equal(broad.result.thread.messages.length, 2);
  assert.deepEqual(broad.result.thread.messages[1].references.map(item => item.id), ['project']);
  const repaired = await request('/wence/chat', admin, { message: '哪些交付需要复核？', requestId: randomUUID() });
  assert.equal(repaired.result.thread.messages.length, 2);
  assert.deepEqual(repaired.result.thread.messages[1].references.map(item => item.id), ['project']);
  const originalCalls = calls.length;
  await request('/wence/chat', admin, { message: '没有业务依据时的格式错误', requestId: randomUUID() }, 502);
  assert.equal(calls.length, originalCalls + 1);
  const signedRepair = await request('/wence/chat', admin, { message: '仅汇总已签约客户并附原件', requestId: randomUUID() });
  assert.equal(signedRepair.result.thread.messages.at(-1).references[0].id, 'order');
  assert.equal(calls.length, originalCalls + 3);
  await request('/wence/chat', admin, { message: '交付核对依据有更新', requestId: randomUUID() }, 409);
  assert.equal(calls.length, originalCalls + 4);
  const draft = await request('/wence/chat', reopened, { message: '核对拟签客户的合同状态', requestId: randomUUID() });
  assert.equal(draft.result.thread.messages.at(-1).message, '当前为草稿。');
  const state = app.store.records().find(item => item.id === 'contract-draft');
  app.store.save([{ ...state, version: state.version + 1, data: { ...state.data, securityLevel: 'restricted', ownedBy: 'other' } }]);
  const history = await request('/wence?threadId=' + draft.result.thread.id, reopened);
  assert.deepEqual(history.result.thread.messages, []);
  const restricted = await request('/wence/chat', reopened, { message: '核对拟签客户的合同状态，当前状态不可读', requestId: randomUUID() });
  assert.equal(restricted.result.thread.messages.at(-1).message, '当前无法核实具体状态。');
});
