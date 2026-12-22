import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { generateProjectPlan, prepareProjectPlan } from '../../server/projects/project-planning.mjs';
import { createProjectPlanningWorkspace } from '../../server/projects/project-planning-workspace.mjs';
import { createProductVersionPlanningWorkspace } from '../../server/products/product-version-planning.mjs';
import { currentAssistantUsage, serveAssistantStream, withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { validateAll } from '../../server/ontology/validate.mjs';

test('版本规划只查询一次可见的最新方案，项目计划仍能接续方案', t => {
  const store = openStore(':memory:', seedRecords);
  t.after(() => store.close());
  const user = { id: 'manager', role: 'manager' };
  const requirementId = 'REQ-017';
  const records = store.records();
  const version = records.find(item => item.id === 'VER-012');
  const plan = { ...version, id: 'VersionPlan-shared', type: 'ProductPlan', data: { nameZh: '版本范围' } };
  records.push(plan);
  store.saveThread('member', { id: 'shared-plan', kind: 'product-version-planning', requirementId,
    selection: { productId: version.data.versionOf, targetVersionId: version.id, referenceVersionId: version.id },
    receipt: { recordId: plan.id }, items: [], updatedAt: '2026-01-01T00:00:00.000Z' });
  let readable = true;
  const canReadSkillHistory = t.mock.fn(() => readable);
  const canRead = t.mock.fn(() => true);
  const common = { store, canRead, canWrite: () => true, canReadSkillHistory, digest: JSON.stringify };
  const projects = createProjectPlanningWorkspace({ ...common,
    getVersionPlan: (...args) => versions.latestPlan(...args) });
  const versions = createProductVersionPlanningWorkspace({ ...common, requirementContext: projects.requirementContext });
  t.mock.method(store, 'records', () => assert.fail('已有本次请求的记录，不应重新读取工作库'));
  const result = versions.get(user, requirementId, null, null, records);
  assert.equal(result.latestPlan.id, plan.id);
  assert.equal(canReadSkillHistory.mock.callCount(), 1);
  assert.equal(canRead.mock.calls.filter(call => call.arguments[1].id === version.id).length, 1);
  assert.deepEqual(projects.get(user, requirementId, null, null, records).source.versionPlan, result.latestPlan);
  readable = false;
  assert.equal(versions.get(user, requirementId, null, null, records).latestPlan, null);
});

test('可用的已批准修订可独立开启项目计划和版本核对', async t => {
  const store = openStore(':memory:', seedRecords);
  t.after(() => store.close());
  const requirementId = 'REQ-017';
  const user = { id: 'manager', role: 'manager' };
  const records = store.records();
  const requirement = records.find(item => item.id === requirementId);
  const revision = records.find(item => item.id === 'REV-017-2');
  const version = records.find(item => item.id === 'VER-012');
  const targetId = version.id;
  const productId = version.data.versionOf;
  const privateText = '仅旧分析可用的历史材料';
  const approvedScope = '批准修订独立明确的交付范围';
  requirement.data.description = privateText;
  revision.data.description = approvedScope;
  const oldPlan = { ...requirement, id: 'VersionPlan-old-origin', type: 'ProductPlan',
    data: { entityId: 'VersionPlan-old-origin', nameZh: '旧规划', plansFor: [targetId] } };
  store.save([requirement, revision, oldPlan]);
  store.analysisOrigin = () => ({ customerText: privateText, assessment: { scope: privateText },
    materials: [{ id: 'old-material', name: privateText }] });
  const oldMessage = { id: 'old-message', role: 'assistant', content: privateText, createdAt: '2026-01-01T00:00:00.000Z' };
  const oldThread = { id: 'old-project-planning', kind: 'project-planning', requirementId, messages: [oldMessage],
    plan: { tasks: [{ title: privateText }] }, receipt: { taskTitles: [privateText] }, updatedAt: oldMessage.createdAt };
  const oldVersionThread = { id: 'old-version-planning', kind: 'product-version-planning', requirementId, messages: [oldMessage],
    selection: { productId, targetVersionId: targetId, referenceVersionId: targetId }, receipt: { recordId: oldPlan.id },
    items: [{ title: privateText, disposition: 'include', scope: privateText }], updatedAt: oldMessage.createdAt };
  store.saveThread(user.id, oldThread);
  store.saveThread(user.id, oldVersionThread);
  let allowRevision = true;
  const common = { store, canRead: (_, record) => record.id !== revision.id || allowRevision, canWrite: () => true,
    digest: value => createHash('sha256').update(JSON.stringify(value)).digest('hex') };
  const projects = createProjectPlanningWorkspace({ ...common, canReadOrigin: () => false,
    getVersionPlan: () => assert.fail('使用批准修订时不读取旧版本规划'), generate: async ({ source, thread }) => {
      assert.doesNotMatch(JSON.stringify({ source, thread }), new RegExp(privateText, 'u'));
      assert.equal(source.revision.description, approvedScope);
      return { reply: '基于批准范围推进', plan: { tasks: [], milestones: [] }, runtime: {} };
    } });
  const versions = createProductVersionPlanningWorkspace({ ...common, requirementContext: projects.requirementContext,
    run: async ({ input, systemPrompt }) => {
      assert.equal(input.source.scope, approvedScope);
      assert.doesNotMatch(JSON.stringify(input), new RegExp(privateText, 'u'));
      assert.match(systemPrompt, /"reply":\[\r?\n"[^"\n]+",\r?\n"[^"\n]+"\r?\n\]/u);
      return { value: { reply: '已按本次批准范围核对', items: [{ title: '交付范围', status: 'unknown' }] } };
    } });
  assert.equal(projects.get(user, requirementId).thread, null);
  assert.equal(versions.get(user, requirementId).thread, null);
  assert.equal(versions.get(user, requirementId).latestPlan, null);
  store.saveThread('member', { ...oldVersionThread, id: 'revision-only-plan', revisionOnly: true,
    messages: [], items: [{ title: '修订', disposition: 'include', scope: approvedScope, acceptanceCriteria: '按已批准的范围验收' }] });
  assert.equal(versions.get(user, requirementId).latestPlan.scope, '修订：' + approvedScope);
  assert.throws(() => projects.confirm(user, requirementId, { threadId: oldThread.id }), { status: 404 });
  assert.throws(() => versions.confirm(user, requirementId, { threadId: oldVersionThread.id }), { status: 404 });
  const draft = await withAssistantUsage(async () => {
    const reply = await projects.chat(user, requirementId, { message: '按独立修订拟订任务' });
    assert.match(currentAssistantUsage().trace[0].details.path, /需求 → 已批准修订 → 目标版本/u);
    return reply;
  });
  assert.notEqual(draft.id, oldThread.id);
  assert.deepEqual(projects.get(user, requirementId).thread, draft);
  const another = await projects.chat(user, requirementId, { message: '从当前修订另外安排测试工作' });
  assert.notEqual(another.id, draft.id);
  assert.equal(another.messages.length, 2);
  const continued = await projects.chat(user, requirementId, { threadId: draft.id, message: '原计划再核对交期' });
  assert.equal(continued.id, draft.id);
  assert.equal(continued.messages.length, 4);
  const response = Object.assign(new EventEmitter(), { writeHead() {}, write() {} });
  const versionDraft = await serveAssistantStream(response, '/api/product-version-planning/' + requirementId + '/chat', () => true,
    () => versions.chat(user, requirementId, { message: '按独立修订核对版本', productId, targetVersionId: targetId, referenceVersionId: targetId }));
  assert.notEqual(versionDraft.id, oldVersionThread.id);
  assert.equal(versions.get(user, requirementId).thread.id, versionDraft.id);
  assert.deepEqual(store.thread(user.id, oldThread.id), oldThread);
  assert.deepEqual(store.thread(user.id, oldVersionThread.id), oldVersionThread);
  allowRevision = false;
  assert.throws(() => projects.get(user, requirementId), { status: 403 });
  assert.throws(() => versions.get(user, requirementId), { status: 403 });
});

const seeded = seedRecords();
const revision = seeded.find(record => record.type === 'RequirementRevision' && record.data.revisionOfRequirement === 'REQ-017');
const source = {
  requirement: { id: 'REQ-017', title: '图像浏览', version: 3, description: '支持预览图像。', acceptanceCriteria: '展示当前图片。' },
  revision: { id: revision.id, title: '已确认修订', version: 2, versionLabel: 'R2', acceptanceCriteria: '展示当前图片并保留原尺寸。' },
  versions: [{ id: 'VER-012', title: '产品 1.2' }],
  assessment: { scope: '图像预览，不含编辑。', hours: '预计 8 人时。' },
  attachments: [{ id: 'a-1', title: '确认说明', excerpts: [{ id: 'e-1', location: '第 1 页', text: '验收仅涵盖原尺寸图像预览。' }] }],
};
const thread = { id: 'plan-1', messages: [{ id: 'm-1', role: 'user', content: '交付日期为 2026-12-01。' }] };

test('项目计划只记录本次实际查到的项目关系', async t => {
  const store = openStore(':memory:', seedRecords);
  t.after(() => store.close());
  const user = { id: 'manager', role: 'manager' };
  const projectId = 'PRJ-A';
  const visible = new Set([projectId]);
  const workspace = createProjectPlanningWorkspace({ store, canRead: (_, row) => visible.has(row.id), canWrite: () => true,
    digest: JSON.stringify, generate: async () => ({ reply: '已整理', plan: { tasks: [], milestones: [] } }) });
  const readPath = () => withAssistantUsage(async () => {
    await workspace.chat(user, projectId, { message: '按项目依据拟订安排' });
    return currentAssistantUsage().trace[0].details.path;
  });
  assert.equal(await readPath(), undefined);
  visible.add(store.records().find(row => row.type === 'Task' && row.data.taskInProject === projectId).id);
  assert.equal(await readPath(), '项目 → 所属任务');
});

test('同事更新需求后，项目计划助手拒绝保存过期答复', async t => {
  const store = openStore(':memory:', seedRecords);
  t.after(() => store.close());
  const requirementId = 'REQ-017';
  const user = { id: 'manager', role: 'manager' };
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const workspace = createProjectPlanningWorkspace({
    store, canRead: () => true, canWrite: () => true,
    digest: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    generate: async ({ source }) => {
      started.resolve();
      await finish.promise;
      return { reply: source.requirement.description, plan: { tasks: [], milestones: [] } };
    },
  });
  const running = workspace.chat(user, requirementId, { message: '按当前依据拟订计划' });
  await started.promise;
  const requirement = store.records().find(item => item.id === requirementId);
  const description = '重新确认后的需求说明';
  store.save([{ ...requirement, version: requirement.version + 1, data: { ...requirement.data, description } }]);
  finish.resolve();
  await assert.rejects(running, { status: 409, message: /需求依据已更新/u });
  assert.equal(workspace.get(user, requirementId).thread, null);
  const retry = await workspace.chat(user, requirementId, { message: '按修改后的需求拟订计划' });
  assert.equal(retry.messages.at(-1).content, description);
});

test('项目计划的实时答复使用分行的自然句示例', async () => {
  const response = Object.assign(new EventEmitter(), { writeHead() {}, write() {} });
  await serveAssistantStream(response, '/api/project-planning/REQ-017/chat', () => true, () => generateProjectPlan({ source, thread }, {
    async run({ systemPrompt }) {
      assert.match(systemPrompt, /"reply":\[\r?\n"[^"\n]+",\r?\n"[^"\n]+"\r?\n\]/u);
      return { value: { reply: '先核对验收资料。', plan: { tasks: [], milestones: [] } } };
    },
  }));
});

test('项目经办人按任务给出的中文交期、人时和共同负责人进入草稿，单项更名保留已核对字段', async () => {
  const source = { project: { id: 'P', title: '周报核对' }, records: [] };
  const people = [{ id: 'LEAD', title: '李鹏博' }];
  const messages = [{ id: 'm', role: 'user', content: '请拆成两项任务，交给李鹏博：第一项“盘点回执”计划11月23日至24日，2人时；第二项“核对口径”11月27日至30日，3人时。日期均为2026年。' }];
  const task = (key, title) => ({ key, title, plannedStart: '', plannedEnd: '', hours: null, evidence: [] });
  const run = async ({ input, tools }) => {
    assert.deepEqual(input.namedPeople, ['李鹏博']);
    const all = await tools[0].execute({});
    const missing = await tools[0].execute({ query: '没有这项资料' });
    assert.ok(all.availableCount > 0);
    assert.equal(missing.availableCount, all.availableCount);
    assert.equal(missing.matchedCount, 0);
    return { value: { reply: '请核对安排。', plan: { tasks: input.targetKey ? [task('b', '核对回执口径')]
      : [task('a', '盘点回执'), { ...task('b', '核对口径'), dependsOn: ['a'] }, { ...task('unknown', '检查其他材料'), plannedEnd: '2027-01-01', hours: 9, ownerName: '李鹏博' }], milestones: [] } } };
  };
  const first = await generateProjectPlan({ source, people, thread: { messages } }, { run });
  assert.deepEqual(first.plan.tasks.map(x => [x.plannedStart, x.plannedEnd, x.hours, x.ownerId]), [
    ['2026-11-23', '2026-11-24', 2, 'LEAD'], ['2026-11-27', '2026-11-30', 3, 'LEAD'], ['', '', null, ''],
  ]);
  const renamed = await generateProjectPlan({ source, people, targetKey: 'b', thread: { plan: first.plan, messages: [...messages,
    { id: 'edit', role: 'user', content: '只把第二项更名为“核对回执口径”。' }] } }, { run });
  assert.deepEqual(renamed.plan.tasks[0], first.plan.tasks[0]);
  const second = renamed.plan.tasks[1];
  assert.deepEqual([second.title, second.plannedStart, second.plannedEnd, second.hours, second.ownerId, second.dependsOn],
    ['核对回执口径', '2026-11-27', '2026-11-30', 3, 'LEAD', ['a']]);
});

test('项目计划通过受控工具读取交接资料，并只采纳可核验的引文、日期与人时', async () => {
  const output = await generateProjectPlan({ source, thread, sessionId: 'manager:plan-1' }, {
    run: async ({ assistantId, sessionId, tools, input }) => {
      assert.equal(assistantId, 'project-planning');
      assert.equal(sessionId, 'manager:plan-1');
      assert.equal(tools[0].name, 'read_requirement_source');
      const supplied = await tools[0].execute({});
      assert.equal(supplied.requirementId, source.requirement.id);
      assert.equal(supplied.revisionId, source.revision.id);
      assert.ok(supplied.documents.some(document => document.id === 'e-1' && document.text.includes('原尺寸')));
      assert.equal(input.turns[0].content, '交付日期为 2026-12-01。');
      return {
        value: {
          reply: '请确认测试负责人。',
          plan: {
            tasks: [
              { key: 'deliver', title: '实现图像预览', ownerId: '不应由模型分派', plannedEnd: '2026-12-01', hours: 8, evidence: [
                { sourceId: 'm-1', quote: '交付日期为 2026-12-01。' },
                { sourceId: 'confirmed-estimate', quote: '预计 8 人时。' },
                { sourceId: 'e-1', quote: '支持批量删除。' },
              ] },
              { key: 'test', title: '验收预览', dependsOn: ['deliver', '不存在'], plannedStart: '2026-11-27', hours: 12, evidence: [] },
            ],
            milestones: [],
          },
        },
        runtime: { framework: 'CoreMind', version: '1.4.0' },
      };
    },
  });
  assert.equal(output.runtime.version, '1.4.0');
  assert.equal(output.plan.tasks[0].evidence.length, 2);
  assert.equal(output.plan.tasks[0].ownerId, '');
  assert.equal(output.plan.tasks[0].plannedEnd, '2026-12-01');
  assert.equal(output.plan.tasks[0].hours, 8);
  assert.deepEqual(output.plan.tasks[1].dependsOn, ['deliver']);
  assert.equal(output.plan.tasks[1].plannedStart, '');
  assert.equal(output.plan.tasks[1].hours, null);
});

test('人工确认后生成真实项目任务和里程碑，并保留修订、产品版本及依赖', () => {
  const draft = {
    tasks: [{ key: 'design', evidence: [{ sourceId: 'e-1', sourceName: '确认说明', locator: '第 1 页', quote: '验收仅涵盖原尺寸图像预览。' }] }],
  };
  const plan = {
    tasks: [
      { key: 'test', title: '执行验收', dependsOn: ['design'], plannedEnd: '2026-12-01' },
      { key: 'design', title: '实现预览', hours: 8, ownerId: 'PERSON-CHEN', acceptanceCriteria: '原尺寸预览可复查。', evidence: [{ quote: '浏览器提交的伪造证据' }] },
    ],
    milestones: [{ key: 'finish', title: '验收通过', acceptanceCriteria: '三种图片均为原尺寸。' }],
  };
  const output = prepareProjectPlan({ source, plan, draft, projectId: 'PRJ-A', people: [{ id: 'PERSON-CHEN' }] });
  const [design, verify] = output.tasks.map(item => item.data);
  assert.ok(verify.dependsOn.includes(design.entityId));
  assert.deepEqual(design.addressesRequirement, ['REQ-017']);
  assert.deepEqual(design.supportedBy, ['REQ-017', revision.id]);
  assert.deepEqual(design.targetsVersion, ['VER-012']);
  assert.equal(design.effortUnit, 'person-hour');
  assert.equal(verify.ownedBy, undefined);
  assert.ok(design.description.includes('展示当前图片并保留原尺寸。'));
  assert.ok(design.description.includes('验收仅涵盖原尺寸图像预览。'));
  assert.ok(!design.description.includes('伪造证据'));
  assert.equal(output.milestones[0].data.milestoneOf, 'PRJ-A');

  const at = '2026-11-18T09:00:00Z';
  const created = [...output.tasks, ...output.milestones].map((item, index) => {
    const id = item.data.entityId || `NEW-${index}`;
    return { id, type: item.type, version: 1, createdAt: at, updatedAt: at, archived: false, frozen: false, data: { ...item.data, entityId: id, isSynthetic: true } };
  });
  assert.doesNotThrow(() => validateAll([...seeded, ...created]));
});

test('确认拒绝循环依赖、未授权负责人和无法成立的计划日期', () => {
  const save = tasks => prepareProjectPlan({ source, plan: { tasks, milestones: [] }, projectId: 'PRJ-A', people: [] });
  assert.throws(() => save([{ key: 'one', title: '工作项', dependsOn: ['one'] }]), { status: 400, message: /循环/ });
  assert.throws(() => save([{ key: 'one', title: '工作项', dependsOn: ['missing'] }]), { status: 400, message: /未纳入计划/ });
  assert.throws(() => save([{ key: 'one', title: '工作项', ownerId: '越权用户' }]), { status: 403 });
  assert.throws(() => save([{ key: 'one', title: '工作项', plannedEnd: '2026-02-31' }]), { status: 400 });
});

test('HTTP 确认写入修改后的计划，与需求修订关联并保存可重试的回执', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = (username) => {
    const token = app.store.createSession({ id: username });
    return async (path, body) => {
      const result = await fetch(base + path, {
        method: body ? 'POST' : 'GET', headers: { Cookie: `rd_session=${token}`, ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
      return { status: result.status, data: await result.json() };
    };
  };
  const manager = client('manager');
  const viewer = client('viewer');
  const endpoint = '/api/project-planning/REQ-017';
  const handoff = (await manager(endpoint)).data;
  assert.equal(handoff.source.requirement.id, 'REQ-017');
  assert.ok(handoff.source.revision?.id, '种子需求具备已批准修订');
  assert.ok(handoff.projects.some(item => item.id === 'PRJ-A'));
  const canonical = JSON.stringify(handoff.source, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  const draft = {
    id: 'project-plan-http-test', kind: 'project-planning', requirementId: 'REQ-017', messages: [],
    sourceFingerprint: createHash('sha256').update(canonical).digest('hex'), updatedAt: '2026-11-18T09:00:00.000Z',
    plan: { tasks: [{ key: 'deliver', title: '旧草稿标题' }], milestones: [] },
  };
  app.store.saveThread('manager', draft);
  const confirm = {
    threadId: draft.id, updatedAt: draft.updatedAt, projectId: 'PRJ-A',
    plan: { tasks: [{ key: 'deliver', title: '人工确认的实现任务' }], milestones: [{ key: 'delivery', title: '人工确认的交付里程碑' }] },
  };
  assert.equal((await viewer(endpoint + '/confirm', confirm)).status, 403);
  const saved = await manager(endpoint + '/confirm', confirm);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const receipt = saved.data.receipt;
  assert.deepEqual(receipt.taskTitles, ['人工确认的实现任务']);
  assert.deepEqual(receipt.milestoneTitles, ['人工确认的交付里程碑']);
  assert.equal(saved.data.thread.plan.tasks[0].title, '人工确认的实现任务');
  const task = (await manager(`/api/records/${receipt.taskIds[0]}`)).data.record;
  const milestone = (await manager(`/api/records/${receipt.milestoneIds[0]}`)).data.record;
  assert.deepEqual(task.data.addressesRequirement, ['REQ-017']);
  assert.ok(task.data.supportedBy.includes(handoff.source.revision.id));
  assert.ok(task.data.description.includes(handoff.source.revision.acceptanceCriteria));
  assert.equal(milestone.data.milestoneOf, 'PRJ-A');
  assert.deepEqual((await manager(endpoint + '/confirm', confirm)).data.receipt, receipt);
  const followup = await manager(endpoint + '/chat', { threadId: draft.id, message: '交付日期请调整到下月。' });
  assert.equal(followup.status, 409);
  assert.match(followup.data.error, /打开承接项目/);
  const reread = (await manager(endpoint)).data.thread;
  assert.deepEqual(reread.plan, saved.data.thread.plan);
  assert.deepEqual(reread.receipt, receipt);
  assert.equal(app.store.records().filter(record => record.data.nameZh === '人工确认的实现任务').length, 1);
});

test('从版本规划先拟任务，正式纳入后保存原草稿', async t => {
  const requirementId = 'REQ-017';
  const targetVersionId = 'VER-013';
  const versionPlanId = 'VersionPlan-release-handoff';
  const planningStarted = Promise.withResolvers(), finishPlanning = Promise.withResolvers();
  const run = async ({ tools }) => {
    await tools[0].execute({});
    planningStarted.resolve();
    await finishPlanning.promise;
    return { value: { reply: '已核对本版范围。', plan: { tasks: [], milestones: [] } } };
  };
  const app = createApp({ filename: ':memory:', projectPlanningRuntimeOptions: { run }, seed: () => {
    const records = seedRecords();
    const reference = records.find(record => record.id === 'VER-012');
    records.find(record => record.id === revision.id).data.targetsVersion.push(targetVersionId);
    records.push({
      ...reference, id: targetVersionId,
      data: { ...reference.data, entityId: targetVersionId, nameZh: '产品 V1.3', versionLabel: 'V1.3', currentStatus: 'STATUS-DRAFT' },
    }, {
      ...reference, id: versionPlanId, type: 'ProductPlan', frozen: true,
      data: { entityId: versionPlanId, nameZh: 'V1.3 范围规划', plansFor: [targetVersionId], aboutEntity: [requirementId, revision.id, reference.id] },
    });
    return records;
  } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const token = app.store.createSession({ id: 'manager' });
  const request = async (path, body) => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Cookie: 'rd_session=' + token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const endpoint = '/project-planning/' + requirementId;
  const time = '2026-11-18T09:00:00.000Z';
  app.store.saveThread('manager', {
    id: 'version-plan-receipt', kind: 'product-version-planning', requirementId, updatedAt: time, revisionId: revision.id,
    selection: { productId: 'PRODUCT-RD', referenceVersionId: 'VER-012', targetVersionId },
    items: [{ title: 'Excel 导出', scope: '提供 Excel 下载', acceptanceCriteria: '文件包含规定表头', disposition: 'include' }],
    receipt: { recordId: versionPlanId, targetVersionId, savedAt: time },
  });
  const { data: handoff } = await request(endpoint);
  assert.match(handoff.planningHold, /正式纳入/);
  assert.equal(handoff.source.versionPlan.targetVersionId, targetVersionId);
  const canonical = JSON.stringify(handoff.source.versionPlan, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  const plan = { tasks: [{ key: 'export', title: '实现 Excel 下载任务' }], milestones: [] };
  const draft = { id: 'draft-excel-task', kind: 'project-planning', requirementId, messages: [], updatedAt: time,
    sourceFingerprint: createHash('sha256').update(canonical).digest('hex'), plan };
  app.store.saveThread('manager', draft);
  const confirmation = { threadId: draft.id, updatedAt: time, projectId: 'PRJ-A', plan };
  assert.equal((await request(endpoint + '/confirm', confirmation)).status, 409);
  assert.ok(!app.store.records().some(record => record.data.nameZh === plan.tasks[0].title));

  const inProgress = request(endpoint + '/chat', { message: '核对本版待开发范围' });
  await Promise.race([planningStarted.promise, inProgress.then(reply => assert.fail(JSON.stringify(reply.data)))]);
  const { data: { record: requirement } } = await request('/records/' + requirementId);
  const approved = await request('/records/' + requirementId + '/actions/requirement.plan', {
    version: requirement.version, requestId: 'release-handoff-approval',
    input: { versionId: targetVersionId, reason: '批准 Excel 导出安排' },
  });
  finishPlanning.resolve();
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const reply = await inProgress;
  assert.equal(reply.status, 200, JSON.stringify(reply.data));
  assert.equal(reply.data.thread.messages.at(-1).content, '已核对本版范围。');
  const planSteps = reply.data.thread.messages.at(-1).replyMeta.trace;
  assert.ok(planSteps.some(step => step.details?.action === '核对适用的计划依据'));
  assert.match(planSteps.at(-1).details.result, /0 项任务、0 个里程碑/u);
  assert.equal((await request(endpoint)).data.planningHold, undefined);
  const saved = await request(endpoint + '/confirm', confirmation);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const task = app.store.records().find(record => record.id === saved.data.receipt.taskIds[0]);
  assert.deepEqual(task.data.targetsVersion, [targetVersionId]);
  assert.ok(task.data.supportedBy.includes(versionPlanId));
  assert.match(task.data.description, /文件包含规定表头/);
});
