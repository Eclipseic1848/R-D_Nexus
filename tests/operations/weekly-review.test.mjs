import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createApp } from '../../server/index.mjs';
import { departmentWeeklyView } from '../../server/operations/weekly-review.ts';
import { nextCalendarDate, shanghaiDate } from '../../shared/time/time.mjs';
import { createSkillScopes } from '../../server/skills/skill-scopes.mjs';

test('部门周投入仅在未选组织时默认管理部门，错型值不能扩大查询范围', () => {
  const args = {
    records: [{ id: 'dept', type: 'OrganizationalUnit', version: 1, data: { nameZh: '开发部' } },
      { id: 'person', type: 'Person', version: 1, data: { belongsToOrg: 'dept' } }],
    user: { role: 'manager', personId: 'person', managementOrgId: 'dept' }, canRead: () => true, canWrite: () => true, date: '2024-02-29',
  };
  const query = organizationId => departmentWeeklyView({ ...args, organizationId });
  for (const value of [undefined, null, '', 'dept']) assert.equal(query(value).organization.id, 'dept');
  for (const value of [false, true, 0, {}, ['dept']]) assert.throws(() => query(value), { status: 400 });
  assert.throws(() => query('other'), { status: 403 });
});

test('项目周报沿用验收和日报依据，部门及中心投入按权限和状态独立计算', async t => {
  const password = randomBytes(18).toString('base64url');
  const initialAdmin = { username: 'weekly.admin', name: '隔离管理员' };
  let modelCalls = 0, skillReads = 0;
  const market = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const skill = { id: 75, namespace: 'delivery', slug: 'weekly-facts', displayName: '当周事实核对',
      summary: '按周报核对项目事实', status: 'ACTIVE', hidden: false,
      publishedVersion: { id: 81, version: '1.0.0', status: 'PUBLISHED' } };
    if (pathname.endsWith('/file')) {
      skillReads++;
      return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('按本周验收事实和原件整理。');
    }
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0,
      data: pathname === '/api/web/skills' ? { items: [skill], total: 1 } : skill }));
  });
  await new Promise(resolve => market.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + market.address().port;
  const app = createApp({ filename: ':memory:', initialAdmin, initialPassword: password,
    skillHub: { url, namespace: 'delivery', readToken: 'fixture-read' }, weeklyReportRuntimeOptions: {
    run: async ({ input, skills }) => {
      modelCalls++;
      assert.ok(input.facts.some(item => item.category === '已验收产出'));
      const selected = skills?.[0];
      if (selected) assert.equal(await selected.loadBody(), '按本周验收事实和原件整理。');
      const milestone = input.facts.find(item => item.category === '里程碑偏差');
      return { value: { rows: [{ index: 0, text: selected ? '已对照本周验收原件核对接口联调。' : '已按验收记录完成接口联调。' },
        ...(milestone ? [{ index: milestone.index, text: '复核阶段已完成，台账已经验收。' }] : [])] },
        ...(selected && { runtime: { skillLoads: [{ id: selected.id, name: selected.name, version: selected.version }] } }) };
    },
  } });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    async function login(username) {
      const response = await fetch(origin + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }) });
      assert.equal(response.status, 200, username);
      const cookie = response.headers.get('set-cookie').split(';')[0];
      return async (path, expected = 200, body, method = body ? 'POST' : 'GET') => {
        const result = await fetch(origin + path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: body ? JSON.stringify(body) : undefined });
        const json = await result.json();
        assert.equal(result.status, expected, path + '：' + (json.error || result.status));
        return json;
      };
    }
    const admin = await login(initialAdmin.username);
    const create = async (type, data, client = admin) => (await client('/api/records', 201, { type, data })).record;
    const center = await create('OrganizationalUnit', { nameZh: '研发中心' });
    const first = await create('OrganizationalUnit', { nameZh: '研发一部', orgUnitOf: center.id });
    const second = await create('OrganizationalUnit', { nameZh: '研发二部', orgUnitOf: center.id });
    const account = async (username, name, role, organization, managementOrgId) => {
      const person = await create('Person', { nameZh: name, belongsToOrg: [organization.id] });
      await admin('/api/accounts', 201, { username, name, role, personId: person.id, password, ...(managementOrgId && { managementOrgId }) });
      return { person, client: await login(username) };
    };
    const a = await account('weekly.lead-a', '研发一部经理', 'manager', first);
    const b = await account('weekly.lead-b', '研发二部经理', 'manager', second);
    const director = await account('weekly.director', '研发中心总监', 'director', first, center.id);
    const engineer = await account('weekly.dev', '跨项目研发工程师', 'member', first);
    const projectA = await create('Project', { nameZh: '接口项目', ownedBy: a.person.id, belongsToOrg: [first.id] });
    const projectB = await create('Project', { nameZh: '交付项目', ownedBy: b.person.id, belongsToOrg: [second.id] });
    const task = (project, title) => create('Task', { nameZh: title, taskInProject: project.id, ownedBy: engineer.person.id });
    const { client: member, person: { id: personId } } = engineer;
    const action = async (client, item, id, input = {}) => (await client('/api/records/' + item.id + '/actions/' + id, 200, {
      requestId: randomUUID(), version: item.version, input,
    })).record;
    const accepted = await action(member, await task(projectA, '接口联调'), 'task.start');
    await action(a.client, await action(member, accepted, 'task.complete', { evidence: '已提交联调回执' }),
      'task.accept', { reason: '已核对回执' });
    const waiting = await action(member, await task(projectA, '验证待协调'), 'task.start');
    await action(member, waiting, 'task.block', { evidence: '等待验证环境开通' });
    const external = await task(projectB, '现场交付');
    const current = shanghaiDate();
    const yesterday = new Date(Date.parse(current) - 86_400_000).toISOString().slice(0, 10);
    const milestone = await create('Milestone', { nameZh: '接口通过验证', milestoneOf: projectA.id, plannedEnd: yesterday });
    const issue = await create('Issue', { nameZh: '现场鉴权问题', description: '待项目组与运维协调', affects: [projectA.id] });
    const deliver = async (project, lead) => {
      const owner = { ownedBy: lead.person.id };
      const document = await create('Document', { nameZh: '交付文件', aboutEntity: [project.id], ...owner });
      const artifact = await create('DocumentVersion', { nameZh: '交付文件版本', documentVersionOf: document.id, ...owner });
      const deliverable = await create('Deliverable', { nameZh: '交付项', deliverableOf: [project.id], hasArtifact: [artifact.id], ...owner });
      const batch = await create('DeliveryBatch', { nameZh: '交付批次', batchOf: deliverable.id, scopeKey: '首批', quantity: 1, unitCode: 'each', hasArtifact: [artifact.id], ...owner });
      await action(lead.client, await action(lead.client, batch, 'delivery.submit', { evidence: '已提交验收文件版本。' }),
        'delivery.accept', { quantity: 1, scopeKey: '首批全部', reason: '已据回执验收。' });
      return [deliverable.id, batch.id];
    };
    const outputA = await deliver(projectA, a);
    const outputB = await deliver(projectB, b);
    const base = '/api/weekly-review/project/' + projectA.id;
    const department = '/api/weekly-review/department';
    const initial = await a.client(base);
    const other = await b.client('/api/weekly-review/project/' + projectB.id);
    assert.deepEqual(other.facts.map(item => item.category), ['已验收产出', '已验收产出']);
    assert.deepEqual(other.facts.map(item => item.references[0].id).sort(), outputB.slice().sort());
    assert.ok(other.facts.every(item => item.references.some(link => link.type === 'StateRecord')
      && item.references.some(link => link.type === 'AcceptanceRecord') && item.references.some(link => link.type === 'DocumentVersion')));
    for (const id of outputA) assert.ok(initial.facts.some(item => item.category === '已验收产出' && item.references[0].id === id));
    assert.ok(!initial.facts.some(item => item.references.some(link => outputB.includes(link.id))));
    assert.deepEqual(new Set(initial.facts.map(item => item.category)), new Set(['已验收产出', '里程碑偏差', '阻塞事项', '待协调事项']));
    assert.ok(initial.facts.some(item => item.references.some(link => link.id === milestone.id)));
    assert.ok(initial.facts.some(item => item.references.some(link => link.id === issue.id)));
    assert.ok(initial.facts.some(item => item.references.some(link => link.type === 'DocumentVersion')));
    await member(base, 403);
    await b.client(base, 403);
    await b.client(department + '?organizationId=' + first.id, 403);

    const assign = async (job, client, from, end, hours) => {
      const item = await create('WorkAllocation', { nameZh: '工作安排', workFor: job.id, workAssignee: personId,
        effectiveFrom: from, effectiveTo: end, effortValue: hours, effortUnit: 'person-hour' });
      return action(client, item, 'work.assign', { reason: '确认安排' });
    };
    const { start, exclusiveEnd } = initial.period;
    const plan = await assign(waiting, a.client, start, exclusiveEnd, 8);
    const cross = await assign(external, b.client, start, nextCalendarDate(exclusiveEnd), 15);
    const report = async (job, hours, name) => create('WorkLog', {
      nameZh: name, workFor: job.id, workAssignee: personId, effortValue: hours, effortUnit: 'person-hour', reportedDate: current,
      description: '对应工作进展',
    }, member);
    const actual = await action(member, await report(accepted, 3, '接口实际投入'), 'worklog.submit');
    await action(a.client, actual, 'worklog.confirm', { reason: '核对投入' });
    const review = await action(member, await report(external, 2.5, '交付实际投入'), 'worklog.submit');
    const returning = await action(member, await report(waiting, 1, '需核对工时'), 'worklog.submit');
    await action(a.client, returning, 'worklog.return', { reason: '补充工作说明' });
    await report(accepted, 4, '未提交草稿');

    const data = await director.client(department);
    const row = data.people.find(item => item.id === personId);
    assert.deepEqual([row.planned, row.submitted, row.confirmed, row.returned], [8, 2.5, 3, 1]);
    assert.equal(row.entries.find(item => item.id === review.id).project.id, projectB.id);
    assert.equal(row.entries.find(item => item.id === actual.id).project.id, projectA.id);
    assert.equal(row.entries.find(item => item.id === cross.id).kind, 'crossWeek');
    assert.equal(row.missing[0].id, plan.id);
    assert.equal(new Set(row.entries.map(item => item.id)).size, row.entries.length);
    const local = (await a.client(department)).people.find(item => item.id === personId);
    assert.equal(local.submitted, 0);
    assert.equal(local.confirmed, 3);
    assert.equal((await b.client(department)).people.some(item => item.id === personId), false);

    await a.client(base + '/save', 409, { date: current, basisToken: '旧依据', description: '不应保存' });
    const fresh = await a.client(base);
    const organized = await a.client(base + '/organize', 200, { date: current, basisToken: fresh.basisToken });
    assert.match(organized.description, /已按验收记录完成接口联调/);
    const milestoneFact = fresh.facts.find(item => item.category === '里程碑偏差');
    assert.match(milestoneFact.text, /^里程碑「.+」计划于/u);
    assert.ok(organized.description.includes(milestoneFact.text));
    assert.doesNotMatch(organized.description, /复核阶段已完成，台账已经验收/u);
    const trace = organized.replyMeta.trace.filter(step => step.details);
    assert.ok(trace.some(step => step.details.source.includes(fresh.period.start)
      && step.details.result === `有 ${fresh.facts.length} 条事实可用于本周报告。`));
    assert.match(trace.at(-1).details.result, /\d+ 条采用整理后的表述，\d+ 条沿用原文/u);
    assert.equal(modelCalls, 1);
    const modelAudits = app.store.audits().filter(audit => audit.action === 'assistant.model.run');
    assert.deepEqual(modelAudits.map(({ actor, subject, result }) => [actor, subject, result]),
      [['weekly.lead-a', 'project-weekly-review', '成功']]);
    assert.equal(skillReads, 0);
    assert.equal(organized.skillLoads, undefined);
    const scopes = createSkillScopes(app.store.db, url);
    scopes.prepare(75, 81, { assistantScopes: ['project-weekly-review'],
      assistantScenarios: { 'project-weekly-review': '按本周原件核对是否已验收。' }, capabilityChanges: '' });
    const method = '75/delivery/weekly-facts';
    await a.client(base + '/organize', 409, { date: current, basisToken: fresh.basisToken, skillMode: 'manual', skill: method });
    assert.equal(skillReads, 0);
    await a.client('/api/skill-center/star', 200, { skill: method }, 'PUT');
    const picker = '/api/skill-center?favorite=1&assistant=project-weekly-review&view=picker';
    const recentReads = t.mock.method(app.store, 'skillTurns');
    assert.deepEqual(await a.client(picker), { skills: [{ id: 75, namespace: 'delivery',
      slug: 'weekly-facts', displayName: '当周事实核对', version: '1.0.0' }] });
    assert.deepEqual(await b.client(picker), { skills: [] });
    assert.equal((await a.client('/api/skill-center?favorite=1&recent=0')).recent, undefined);
    assert.equal(recentReads.mock.callCount(), 0);
    assert.equal(skillReads, 0);
    const applied = await a.client(base + '/organize', 200, { date: current, basisToken: fresh.basisToken, skillMode: 'manual', skill: method });
    assert.match(applied.description, /已对照本周验收原件核对接口联调/u);
    assert.equal(applied.skillLoads[0].version, '1.0.0');
    assert.equal(skillReads, 1);
    await a.client('/api/skill-center/star', 200, { skill: method }, 'DELETE');
    assert.deepEqual(await a.client(picker), { skills: [] });
    const skipped = await a.client(base + '/organize', 200, { date: current, basisToken: fresh.basisToken, skillMode: 'none' });
    assert.equal(skipped.skillLoads, undefined);
    assert.equal(skillReads, 1);
    const recent = (await a.client('/api/skill-center?favorite=1')).recent;
    assert.equal(recentReads.mock.callCount(), 1);
    assert.equal(recent.length, 1);
    assert.equal(recent[0].version, '1.0.0');
    assert.match(recent[0].route, /^project-weekly-review\/[^?]+\?.*conversation=/u);
    const params = new URLSearchParams({ capabilityId: 'project-weekly-review', contextId: projectA.id + ':' + fresh.period.start,
      includeId: recent[0].threadId });
    const history = await a.client('/api/assistant/run-history?' + params);
    assert.deepEqual(history.threads.find(item => item.id === recent[0].threadId).result.skillLoads, applied.skillLoads);
    const saved = await a.client(base + '/save', 200, { date: current, basisToken: fresh.basisToken, description: organized.description });
    assert.ok(saved.saved.references.length);
    const changed = await a.client(base + '/save', 200, { date: current, basisToken: saved.basisToken, description: organized.description + '\n负责人已复核。' });
    assert.equal(changed.recordId, saved.recordId);
    assert.match(changed.saved.description, /负责人已复核/);
    await member('/api/records/' + changed.recordId, 404);
    await a.client('/api/records/' + changed.recordId);
  } finally {
    await app.close();
    market.closeAllConnections();
    await new Promise(resolve => market.close(resolve));
  }
});
