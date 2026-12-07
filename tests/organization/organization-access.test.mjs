import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../../server/index.mjs';

test('正式库按中心总监和部门经理的管理组织办理业务', async () => {
  const password = randomBytes(18).toString('base64url');
  const initialAdmin = { username: 'rd.admin', name: '系统管理员' };
  const app = createApp({ filename: ':memory:', initialAdmin, initialPassword: password });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    async function login(username) {
      const response = await fetch(`${origin}/api/login`, {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(response.status, 200, username);
      const cookie = response.headers.get('set-cookie').split(';')[0];
      return async (path, expected = 200, method = 'GET', body) => {
        const result = await fetch(`${origin}${path}`, {
          method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const json = await result.json();
        assert.equal(result.status, expected, `${username} ${method} ${path}: ${json.error ?? result.status}`);
        return json;
      };
    }

    const admin = await login(initialAdmin.username);
    const create = async (type, data, client = admin) => (await client('/api/records', 201, 'POST', { type, data })).record;
    const center = await create('OrganizationalUnit', { nameZh: '研发中心' });
    const first = await create('OrganizationalUnit', { nameZh: '研发一部', orgUnitOf: center.id });
    const second = await create('OrganizationalUnit', { nameZh: '研发二部', orgUnitOf: center.id });
    const secondTeam = await create('Team', { nameZh: '研发二部交付组', orgUnitOf: second.id });
    const office = await create('OrganizationalUnit', { nameZh: '总监办', orgUnitOf: center.id });
    const otherCenter = await create('OrganizationalUnit', { nameZh: '另一个中心' });
    const otherDept = await create('OrganizationalUnit', { nameZh: '运营部', orgUnitOf: otherCenter.id });
    const open = async (username, name, role, organization, managementOrgId) => {
      const person = await create('Person', { nameZh: name, belongsToOrg: [organization.id] });
      const { account } = await admin('/api/accounts', 201, 'POST', {
        username, name, role, personId: person.id, password, ...(managementOrgId && { managementOrgId }),
      });
      if (managementOrgId) assert.equal(account.managementOrgId, managementOrgId);
      return { person, client: await login(username) };
    };
    let { client: lead } = await open('rd.lead', '研发一部经理', 'manager', first);
    let { person: leadBPerson, client: leadB } = await open('rd.lead-b', '研发二部经理', 'manager', second, secondTeam.id);
    const { person: directorPerson, client: originalOfficeLead } = await open('rd.director', '张明', 'manager', office);
    const position = await create('Position', { nameZh: '研发中心总监' });
    await create('Employment', {
      nameZh: '张明 · 研发中心总监', assignmentAgent: directorPerson.id, employmentUnit: office.id, holdsPosition: position.id,
    });
    const update = async (username, expected, values) => {
      const { accounts } = await admin('/api/accounts');
      const { version } = accounts.find(account => account.username === username);
      return admin('/api/accounts', expected, 'POST', { username, version, ...values });
    };
    for (const managementOrgId of [center.id, second.id]) {
      await update('rd.lead', 400, { managementOrgId });
    }
    for (const managementOrgId of [null, office.id, otherCenter.id]) {
      await update('rd.director', 400, { role: 'director', managementOrgId });
    }
    const { account: promoted } = await update('rd.director', 200, { role: 'director', managementOrgId: center.id });
    assert.equal(promoted.personId, directorPerson.id);
    assert.equal(promoted.role, 'director');
    assert.equal(promoted.managementOrgId, center.id);
    assert.equal((await originalOfficeLead('/api/session')).user, null);
    const director = await login('rd.director');
    assert.equal((await director('/api/session')).user.role, 'director');
    await director('/api/accounts', 403);
    await director('/api/accounts/password', 403, 'POST', { username: 'rd.lead' });
    await director('/api/import/preview', 403, 'POST', { records: [] });
    await director('/api/import', 403, 'POST', { records: [] });
    const { person: developerA, client: memberA } = await open('rd.dev-a', '研发一部工程师', 'member', first);
    const { person: developerB, client: memberB } = await open('rd.dev-b', '研发二部工程师', 'member', secondTeam);
    const outsideLead = await create('Person', { nameZh: '运营负责人', belongsToOrg: [otherDept.id] });
    const projectA = await create('Project', { nameZh: '研发一部项目' }, lead);
    const projectB = await create('Project', { nameZh: '研发二部项目', ownedBy: developerB.id });
    const outsideProject = await create('Project', { nameZh: '运营中心项目', ownedBy: outsideLead.id });
    const crossTask = await create('Task', { nameZh: '跨部门协作任务', taskInProject: projectA.id, ownedBy: developerB.id });
    const taskA = await create('Task', { nameZh: '研发一部任务', taskInProject: projectA.id, ownedBy: developerA.id });
    const taskB = await create('Task', { nameZh: '研发二部任务', taskInProject: projectB.id, ownedBy: developerB.id });
    const confidential = await create('Document', { nameZh: '部门方案资料', ownedBy: developerB.id, securityLevel: 'confidential' });
    const restricted = await create('Document', { nameZh: '个人受限记录', ownedBy: developerB.id, securityLevel: 'restricted' });

    const path = record => `/api/records/${record.id}`;
    const rename = (client, record, nameZh, expected = 200) => client(path(record), expected, 'PUT', {
      version: record.version, data: { ...record.data, nameZh },
    });
    const firstDepartmentRequirement = await create('Requirement', { nameZh: '一部范围决策', belongsToOrg: [first.id] });
    assert.equal((await lead(path(firstDepartmentRequirement))).record.canEdit, true);
    // 存量上级绑定需要重新授权，但账号仍可维护本人负责的项目。
    app.store.db.prepare('UPDATE users SET managementOrgId=? WHERE username=?').run(center.id, 'rd.lead');
    assert.equal((await lead(path(projectB))).record.canEdit, false);
    await rename(lead, projectB, '修改其他部门项目', 403);
    assert.equal((await lead(path(firstDepartmentRequirement))).record.canEdit, false);
    assert.equal((await lead(path(projectA))).record.canEdit, true);
    await update('rd.lead', 200, { managementOrgId: null });
    lead = await login('rd.lead');
    assert.equal((await lead(path(firstDepartmentRequirement))).record.canEdit, true);
    assert.equal((await director(path(outsideProject))).record.canEdit, false);
    await rename(director, outsideProject, '修改外部中心项目', 403);
    await rename(lead, developerA, '修改人员档案', 403);
    await lead('/api/records', 403, 'POST', { type: 'OrganizationalUnit', data: { nameZh: '未经授权创建部门' } });
    await director('/api/records', 403, 'POST', { type: 'OrganizationalUnit', data: { nameZh: '未经授权创建部门' } });
    assert.equal((await rename(memberB, crossTask, '整理跨部门协作任务')).record.data.nameZh, '整理跨部门协作任务');
    await lead(path(confidential), 404);
    await director(path(confidential));
    await director(path(restricted), 404);
    await memberB(path(restricted));

    const action = (client, record, id, expected = 200, input = {}) => client(`${path(record)}/actions/${id}`, expected, 'POST', {
      requestId: randomUUID(), version: record.version, input,
    });
    const { client: observer } = await open('rd.observer', '工作区访客', 'viewer', first);
    const personnelEvidence = await create('Document', { nameZh: '评价及奖励依据' });
    for (const [type, subjectFields] of [
      ['CompensationRecord', subject => ({ amountFor: subject, amount: 100, currency: 'CNY', amountKind: '专项奖励' })],
      ['PerformanceAssessment', subject => ({ assessesAgent: subject, assessedBy: [directorPerson.id] })],
      ['CultureAssessment', subject => ({ assessesAgent: subject, assessedBy: [directorPerson.id] })],
    ]) {
      // 经办人与被评价者可能属于不同组织，权限跟随评价对象。
      const inside = await create(type, { nameZh: '研发中心待复核', ...subjectFields(developerB.id), supportedBy: [personnelEvidence.id] });
      const outside = await create(type, { nameZh: '中心以外待复核', ...subjectFields(outsideLead.id), supportedBy: [personnelEvidence.id], ownedBy: directorPerson.id });
      const listed = (await director('/api/state')).records;
      assert.ok(listed.some(item => item.id === inside.id));
      assert.ok(!listed.some(item => item.id === outside.id));
      assert.equal((await director(path(inside))).record.canEdit, false);
      assert.ok((await director(`${path(inside)}/actions`)).actions.some(item => item.id === 'people.review' && item.enabled));
      await action(admin, inside, 'people.review', 403, { reason: '记录经办复核意见' });
      await lead(path(inside), 404);
      await memberB(path(inside), 404);
      await observer(path(inside), 404);
      await director(path(outside), 404);
      const reviewed = (await action(director, inside, 'people.review', 200, { reason: '已核对本中心评价和奖励依据' })).record;
      const final = (await director('/api/state')).records;
      assert.equal(final.find(item => item.id === reviewed.data.currentStatus).data.nameZh, '已确认');
      assert.ok(final.some(item => item.type === 'Decision' && item.data.decisionAbout.includes(reviewed.id)));
      assert.ok(!(await observer('/api/state')).records.some(item => item.data.nameZh === '复核人员评价与任命 · 1.0'));
    }
    const outsidePending = (await action(admin, outsideProject, 'project.submit', 200, { evidence: '运营中心立项依据' })).record;
    await action(director, outsidePending, 'project.approve', 403, { reason: '立项审核意见' });
    const assistantPath = project => `/api/assistant/project-execution/${project.id}`;
    assert.ok((await director('/api/assistant')).capabilities.some(capability => capability.id === 'project.execution'));
    assert.equal((await director(assistantPath(projectB))).project.id, projectB.id);
    assert.equal((await lead(assistantPath(projectA))).project.id, projectA.id);
    await director(assistantPath(outsideProject), 403);
    const requirementB = await create('Requirement', { nameZh: '研发二部：导出交付明细' }, memberB);
    const basis = await create('Document', { nameZh: '交付明细需求来源' }, memberB);
    const revisionB = await create('RequirementRevision', {
      nameZh: '交付明细需求 R1', revisionOfRequirement: requirementB.id, versionLabel: 'R1',
      acceptanceCriteria: '按批次导出交付明细', supportedBy: [basis.id],
    }, memberB);
    const { record: linkedProject } = await lead(path(projectA), 200, 'PUT', {
      version: projectA.version, data: { ...projectA.data, addressesRequirement: [requirementB.id] },
    });
    assert.deepEqual(linkedProject.data.addressesRequirement, [requirementB.id]);
    assert.equal((await leadB(path(requirementB))).record.canEdit, true);
    await rename(lead, requirementB, '修改其他部门需求', 403);
    await action(lead, revisionB, 'requirement.approve', 403, { reason: '需求评审意见' });
    await lead(path(linkedProject), 403, 'PUT', {
      version: linkedProject.version, data: { ...linkedProject.data, belongsToOrg: [second.id] },
    });

    const leave = await create('LeaveRequest', { nameZh: '研发一部员工请假', effectiveFrom: '2026-11-20', effectiveTo: '2026-11-21' }, memberA);
    const evidence = '请假申请说明';
    const { record: submittedLeave } = await action(memberA, leave, 'leave.submit', 200, { evidence });
    const [leaveEvidenceId] = submittedLeave.data.supportedBy;
    const { record: leaveEvidence } = await lead(`/api/records/${leaveEvidenceId}`);
    assert.equal(leaveEvidence.type, 'DocumentVersion');
    assert.equal(leaveEvidence.data.description, evidence);
    for (const other of [leadB, memberB]) {
      await other(path(leaveEvidence), 404);
      assert.ok(!(await other('/api/state')).records.some(record => record.id === leaveEvidenceId));
    }

    const submit = async (member, person, task) => {
      const log = await create('WorkLog', { nameZh: '研发日报', workFor: task.id, workAssignee: person.id,
        reportedDate: '2026-11-20', effortValue: 2, effortUnit: 'person-hour' }, member);
      return (await action(member, log, 'worklog.submit')).record;
    };
    const logA = await submit(memberA, developerA, taskA);
    const logB = await submit(memberB, developerB, taskB);
    const confirms = (state, log) => state.notifications.some(item => item.id === log.id && item.actionId === 'worklog.confirm');
    const leadState = await lead('/api/state');
    assert.equal(leadState.workDatabase, true);
    assert.ok(confirms(leadState, logA));
    assert.ok(!leadState.records.some(record => record.id === logB.id));
    assert.ok(!confirms(leadState, logB));
    assert.ok(confirms(await director('/api/state'), logB));

    const approval = { reason: '已核对当日工作与实际工时' };
    await action(admin, logA, 'worklog.confirm', 403, approval);
    await action(lead, logB, 'worklog.confirm', 404, approval);
    assert.equal((await action(lead, logA, 'worklog.confirm', 200, approval)).record.frozen, true);
    assert.equal((await action(director, logB, 'worklog.confirm', 200, approval)).record.frozen, true);

    await update('rd.director', 200, { role: 'manager', managementOrgId: null });
    assert.equal((await director('/api/session')).user, null);
    const officeLead = await login('rd.director');
    await officeLead(path(logB), 404);
    await update('rd.director', 200, { role: 'member' });
    assert.equal((await officeLead('/api/session')).user, null);

    const departmentRequirement = await create('Requirement', { nameZh: '二部交付需求', belongsToOrg: [second.id] });
    const ownRequirement = await create('Requirement', { nameZh: '经办人自己的需求', ownedBy: leadBPerson.id });
    const knowledge = (body, client = leadB) => client('/api/knowledge-library', 200, 'POST', body);
    const { item: draft } = await knowledge({ action: 'save', scope: 'department', organizationId: second.id,
      title: '二部交付核对说明', body: '交付前核对需求版本。' });
    const { item: submitted } = await knowledge({ action: 'submit', id: draft.id, version: draft.version });
    const knowledgePath = `/api/knowledge-library?entry=${submitted.id}`;
    const canHandleDepartment = async expected => {
      assert.equal((await leadB(path(departmentRequirement))).record.canEdit, expected);
      assert.equal((await leadB(knowledgePath)).item.canPublish, expected);
    };
    await canHandleDepartment(false);

    await admin(path(secondTeam), 200, 'PUT', {
      version: secondTeam.version, data: { ...secondTeam.data, orgUnitOf: first.id },
    });
    await canHandleDepartment(false);
    assert.equal((await leadB(path(requirementB))).record.canEdit, false);
    assert.equal((await leadB(path(ownRequirement))).record.canEdit, true);
    const { account: correctedName } = await update('rd.lead-b', 200, { name: '调整显示姓名' });
    assert.equal(correctedName.managementOrgId, secondTeam.id);
    leadB = await login('rd.lead-b');
    await canHandleDepartment(false);

    await update('rd.lead-b', 200, { managementOrgId: second.id });
    leadB = await login('rd.lead-b');
    await canHandleDepartment(true);
    await admin(path(leadBPerson), 200, 'PUT', {
      version: leadBPerson.version, data: { ...leadBPerson.data, belongsToOrg: [first.id] },
    });
    await canHandleDepartment(false);
    assert.equal((await leadB(path(firstDepartmentRequirement))).record.canEdit, false);
    assert.equal((await leadB(path(ownRequirement))).record.canEdit, true);

    const { audit, records } = await admin('/api/state');
    const accountActions = new Set(['account.create', 'account.update']);
    const directorAudit = item => item.subject === directorPerson.id && accountActions.has(item.action);
    assert.deepEqual(new Set(audit.filter(directorAudit).map(item => item.action)), accountActions);
    const executions = records.filter(record => record.type === 'ActionExecution'
      && ['ACTION-account-create', 'ACTION-account-update'].includes(record.data.executesAction)
      && record.data.aboutEntity.includes(directorPerson.id));
    assert.equal(executions.length, 4);
    for (const other of [leadB, memberB]) {
      const otherState = await other('/api/state');
      assert.ok(!otherState.audit.some(directorAudit));
      for (const execution of executions) await other(path(execution), 404);
    }
  } finally { await app.close(); }
});
