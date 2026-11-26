import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../server/index.mjs';
import { passwordCredentials } from '../server/store.mjs';

const row = (id, type, data) => ({ id, type, version: 1, frozen: data.currentStatus === 'confirmed', data: { nameZh: id, ...data } });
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
  row('signed-customer', 'Customer', { nameZh: '已签客户' }),
  row('draft-customer', 'Customer', { nameZh: '拟签客户' }),
  row('order', 'Contract', { ownedBy: 'employee', hasCustomer: 'signed-customer', currentStatus: 'contract-active' }),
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

test('问策面向两个指定账号，统计按研发中心范围计算，历史只供本人查看', async t => {
  const initialPassword = randomBytes(18).toString('base64url');
  const calls = [];
  const app = createApp({ filename: ':memory:', seed, initialPassword, initialAdmin: { username: 'admin' },
    wenceRuntimeOptions: { run: async ({input, tools}) => {
      calls.push(input);
      const tool = name => tools.find(item => item.name === name);
      if (input.问题.includes('薪酬')) {
        const pay = await tool('read_individual_compensation').execute({ personId: 'employee' }, { callId: 'pay' });
        if (input.问题.includes('内组员工')) assert.equal(pay.results[0].amount, 13500);
        else assert.equal(pay.found, false);
        return {value: {message: '已按提问范围核对薪酬。', referenceIds: ['pay']}};
      }
      assert.equal(tool('read_individual_compensation'), undefined);
      if (input.问题.includes('已签约')) {
        assert.deepEqual(input.当前签约范围.map(item => item.id), ['signed-customer']);
        assert.deepEqual(input.未计入的合同记录.map(item => item.id), ['draft-order']);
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
  assert.equal((await request('/wence/chat', reopened, payload)).result.thread.messages.length, 4);
  assert.equal(calls.length, 2);
  await request('/assistant/history/' + thread.id, reopened, {}, 200, 'DELETE');
  await request('/wence?threadId=' + thread.id, reopened, undefined, 404);
  const signed = await request('/wence/chat', admin, { message: '只看已签约的客户', requestId: randomUUID() });
  assert.equal(signed.result.thread.messages.at(-1).references[0].id, 'order');
  const grouped = await request('/wence/chat', admin, { message: '查中心薪酬汇总', requestId: randomUUID() });
  assert.equal(grouped.result.thread.messages.at(-1).references.length, 0);
  const detail = await request('/wence/chat', admin, { message: '查内组员工的个人薪酬', requestId: randomUUID() });
  assert.equal(detail.result.thread.messages.at(-1).references[0].id, 'pay');
});
