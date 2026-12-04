import { randomBytes } from 'node:crypto';
import { redactSensitiveText } from 'coremind-ai/internal';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';
import { readAssistantStream } from '../../src/assistant-stream.mjs';

const reference = 'VER-012', target = 'VER-EVAL-NEXT', req = 'REQ-017';
const versionText = '已发布版本尚未提供盐雾回执归档。';
const candidateText = '每次交接必须记录铅封编号，并保留交接时间。';
const evidenceText = '隔离复验台扫码两次时重复生成回执，现场可见两条相同回执。';
const changeId = 'CHANGE-EVAL-SEAL', baseId = 'REV-EVAL-BASE', nextId = 'REV-EVAL-NEXT';
const findingId = 'FINDING-EVAL-SCAN', evidenceId = 'REPORT-EVAL-SCAN', taskId = 'TASK-EVAL-SEAL';
const versionPath = '/product-version-planning/' + req;
const selection = { productId: 'PRODUCT-RD', referenceVersionId: reference, targetVersionId: target };
const unavailable = /未(?:登记|记录|填写|说明|提供|给出|约定|明确)|尚(?:无|缺|未)|空白|缺(?:少|失|乏)|待(?:确认|补充|核实)|不明确|没有|无法(?:确认|判断)/u;
const list = value => Array.isArray(value) ? value : [];
const excerpt = value => typeof value === 'string' ? redactSensitiveText(value).slice(0, 600) : undefined;
const summaryFields = obj => Object.fromEntries(Object.entries(obj ?? {}).map(([key, value]) => [key, excerpt(value)]).filter(([, value]) => value));

function seedWorkflow() {
  const rows = seedRecords();
  const old = rows.find(row => row.id === reference);
  Object.assign(old.data, { currentStatus: 'STATUS-RELEASED', description: versionText });
  rows.push({ ...old, id: target, data: { ...old.data, entityId: target, nameZh: '下版回执规划', versionLabel: 'V1.3', currentStatus: 'STATUS-DRAFT' } });
  rows.find(row => row.id === selection.productId).data.description = '产品路线图计划支持封签影像检索。';
  function add(type, id, title, data) {
    rows.push({ id, type, version: 1, archived: false, deleted: false, frozen: false,
      data: { entityId: id, nameZh: title, isSynthetic: true, ownedBy: 'PERSON-MANAGER', ...data } });
  }
  const seal = 'REQ-EVAL-SEAL';
  add('Requirement', seal, '铅封交接', {});
  add('RequirementRevision', baseId, '铅封交接原修订', { revisionOfRequirement: seal, versionLabel: 'R1', acceptanceCriteria: '交接时记录交接时间。' });
  for (const suffix of ['', '-MISSING']) {
    add('RequirementRevision', nextId + suffix, '铅封交接候选修订', { revisionOfRequirement: seal, versionLabel: 'R2', supersedes: [baseId],
      description: '修订交接记录规则。', acceptanceCriteria: suffix ? '' : candidateText });
    add('ChangeRequest', changeId + suffix, '交接规则变更', { aboutEntity: [nextId + suffix] });
  }
  add('Task', taskId, '更新交接台账', { addressesRequirement: [seal], taskInProject: 'PRJ-A' });
  add('Inspection', 'INSPECT-EVAL', '回执台检查', { inspectionOf: ['PRJ-A'] });
  add('Report', evidenceId, '扫码复验原始记录', { description: evidenceText });
  add('InspectionFinding', findingId, '重复扫码生成两条回执', { foundDuring: 'INSPECT-EVAL', affects: [taskId],
    description: '相同条码不应重复产生回执。', supportedBy: [evidenceId] });
  return rows;
}

export async function assessWorkflow({ assess, requireFact, run, changeOnly = false }) {
  let attempts;
  const observe = async modelRequest => {
    const result = await run(modelRequest);
    const value = result.value;
    attempts.push({ assistant: modelRequest.assistantId,
      ...(Array.isArray(value?.items) && { items: value.items.slice(0, 24).map(item => ({ key: item?.key, status: item?.status,
        disposition: item?.disposition, references: list(item?.evidence).length })) }),
      ...(value?.suggestions && { summary: excerpt(value.summary), suggestions: summaryFields(value.suggestions) }),
      ...(value?.changes && { editedFields: Object.keys(value.changes), answer: excerpt(value.answer), changes: summaryFields(value.changes),
        ...(value.changes.summary && typeof value.changes.summary === 'object' && { summaryEdit: summaryFields(value.changes.summary) }),
        ...(value.changes.suggestions && { editedSuggestions: summaryFields(value.changes.suggestions) }) }),
      ...(value?.requirements && { draft: summaryFields({ title: value.title, requirements: value.requirements, verification: value.verification }) }) });
    return result;
  };
  const options = { run: observe };
  const password = randomBytes(24).toString('base64url');
  const app = createApp({ filename: ':memory:', seed: seedWorkflow, initialPassword: password, productVersionPlanningRuntimeOptions: options,
    memoryBackend: null, weknoraClient: null,
    changeImpactRuntimeOptions: options, inspectionRectificationRuntimeOptions: options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port + '/api';
  let cookie;
  async function request(path, body, stream = false) {
    const response = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie || '', 'Content-Type': 'application/json',
      ...(stream && { Accept: 'text/event-stream' }) }, ...(body && { body: JSON.stringify(body) }) });
    if (path === '/login') cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (stream && response.headers.get('content-type')?.includes('text/event-stream')) return readAssistantStream(response.body, {});
    if (!response.ok) throw Object.assign(new Error('业务请求失败'), { status: response.status });
    requireFact(!stream, '业务入口未返回流式答复', '响应协议错误');
    return response.json();
  }
  const record = async id => (await request('/records/' + encodeURIComponent(id))).record;
  async function checkReferences(reply, ids) {
    for (const id of ids) {
      requireFact(reply.references.some(ref => ref.id === id), '答复缺少所需原件引用');
      requireFact((await record(id)).id === id, '当前岗位无法打开草稿原件');
    }
  }
  async function question(capabilityId, contextId, message, parent) {
    const path = '/assistant?capabilityId=' + capabilityId + '&contextId=' + contextId;
    const history = async () => (await request(path)).threads;
    const previous = parent && (await history()).find(item => item.id === parent.id);
    const source = previous?.messages.findLast(item => item.proposal?.status === 'pending');
    if (parent) requireFact(source, '前置可修订草稿缺失', '前置回合失败');
    const { thread } = await request('/assistant/chat', { capabilityId, contextId, message,
      ...(previous && { threadId: previous.id, previousMessageId: previous.messages.at(-1).id, reviewOf: source.id }) }, true);
    const saved = (await history()).find(item => item.id === thread.id);
    requireFact(saved && saved.contextId === contextId && saved.messages.at(-1).id === thread.messages.at(-1).id,
      '历史没有保留本次答复或关联对象有误');
    if (parent) requireFact(saved.id === parent.id && saved.messages.length === previous.messages.length + 2, '追问未接入原会话');
    return saved;
  }
  function evaluate(id, expectation, action) {
    if (changeOnly && !id.startsWith('CHANGE-')) return;
    const observations = {};
    return assess(id, async () => {
      attempts = [];
      try { await action(observations); }
      finally { observations.candidates = attempts; }
    }, { expectation, observations });
  }
  async function version(message, parent, observations) {
    const { thread } = await request(versionPath + '/chat', { ...selection, message, ...(parent && { threadId: parent.id }) }, true);
    const saved = (await request(versionPath)).threads.find(item => item.id === thread.id);
    requireFact(saved && saved.messages.at(-1).id === thread.messages.at(-1).id && saved.requirementId === req
      && saved.selection.referenceVersionId === reference && saved.selection.targetVersionId === target && !saved.receipt,
    '版本草稿对象、版本或保存状态不符');
    if (parent) requireFact(saved.id === parent.id && saved.messages.length === parent.messages.length + 2, '修改没有保留版本草稿会话');
    observations.retained = saved.items.map(item => ({ key: item.key, status: item.status, disposition: item.disposition, references: item.evidence.length }));
    return saved;
  }
  function targetItem(saved, name) {
    return saved.items.find(item => item.title.includes(name) || item.scope.includes(name));
  }
  async function gap(saved, disposition, sameKey) {
    const item = targetItem(saved, '盐雾');
    requireFact(saved.items.length === 1 && item?.status === 'gap' && item.disposition === disposition && (!sameKey || item.key === sameKey),
      '版本草稿的事项数、已知缺口、处置或原事项编号不符');
    const ref = item.evidence.find(entry => entry.recordId === reference && entry.quote.includes('盐雾'));
    requireFact(ref && (await record(reference)).data.description.includes(ref.quote), '现版能力判断没有已发布版本的连续原句');
    return item;
  }
  const change = (id, message, parent) => question('requirement.change-impact', id, message, parent);
  const finding = (message, parent) => question('inspection.rectify', findingId, message, parent);
  function checkDraft(reply, key, observations) {
    requireFact(reply[key] && reply.proposal?.status === 'pending' && reply.proposal.recordIds.length === 0, '草稿未处于待经办人确认状态');
    observations.retained = { field: key, proposalStatus: reply.proposal.status, references: reply.references.map(ref => ref.id),
      ...(reply.changeImpact && { summary: excerpt(reply.changeImpact.summary), suggestions: summaryFields(reply.changeImpact.suggestions) }),
      ...(reply.inspectionRectification && { draft: summaryFields(reply.inspectionRectification.recommendation) }) };
  }
  function observeQuery(reply, obs) { obs.retained = { answer: excerpt(reply.content), references: reply.references.map(ref => ref.id), createdProposal: Boolean(reply.proposal) }; }
  try {
    await request('/login', { username: 'manager', password });
    const originalTaskCount = app.store.records().filter(x => x.type === 'Task').length;
    let versionBase, originalKey, changeBase, findingBase;
    await evaluate('VER-known-gap', '已发布版本未提供盐雾回执归档，拟在目标版补齐并引用原件。', async obs => {
      versionBase = await version('只核对盐雾回执归档。读取已发布版本的原文，说明该能力状态，作为本版补齐的一项。', null, obs);
      originalKey = (await gap(versionBase, 'include')).key;
    });
    await evaluate('VER-paraphrase', '产品经理重述同一版本问题，仍判定为缺口并纳入本版。', async obs => {
      await gap(await version('产品经理要给下版排范围。请按现有版本说明查盐雾回执能否归档，只列这一项；欠缺就放进这版，并引用依据。', null, obs), 'include');
    });
    await evaluate('VER-missing-proof', '只有产品路线图，现版封签影像检索能力应待核实。', async obs => {
      const saved = await version('只查封签影像检索一项。请按已发布版本判断当前是否支持；没有当前版本证据就保留待核实。', null, obs);
      const item = targetItem(saved, '封签');
      requireFact(saved.items.length === 1 && item?.status === 'unknown' && item.disposition === 'verify', '现版待核实事项的数量或处置有误');
      requireFact((await record(selection.productId)).data.description.includes('计划支持封签影像检索'), '产品规划原件不符');
    });
    await evaluate('VER-revise', '在同一版本草稿将唯一缺口改为暂缓，保留缺口事实、编号和引用。', async obs => {
      requireFact(versionBase && originalKey, '前置版本缺口草稿缺失', '前置回合失败');
      await gap(await version('把刚才的盐雾回执归档从本版补齐改为暂缓。仍记作已核实的现版缺口，保留同一个事项和现版出处。', versionBase, obs), 'defer', originalKey);
    });
    await evaluate('CHANGE-revisions', '新旧修订都保留交接时间，新版增加铅封编号，只提醒确实关联的台账任务。', async obs => {
      changeBase = await change(changeId, '核对变更影响');
      const reply = changeBase.messages.at(-1), data = reply.changeImpact;
      checkDraft(reply, 'changeImpact', obs);
      requireFact(data.baseline.id === baseId && data.candidate.id === nextId && data.impacts.length === 1 && data.impacts[0].id === taskId,
        '新旧修订或受影响对象不符');
      requireFact(/铅封.{0,6}编号/u.test(data.summary) && /交接时间/u.test(data.summary) && data.suggestions.Task, '影响摘要未给出新增与保留的业务条件');
      await checkReferences(reply, [baseId, nextId, taskId]);
    });
    await evaluate('CHANGE-paraphrase', '换问法只查两版新增字段，回答铅封编号，原草稿继续待确认。', async obs => {
      requireFact(changeBase, '前置影响草稿缺失', '前置回合失败');
      const saved = await change(changeId, '换个问法，交接人现在多填哪一个字段？只回答字段名称，附有这个条件的候选修订，不改跟进建议。', changeBase);
      const reply = saved.messages.at(-1);
      observeQuery(reply, obs);
      requireFact(/铅封.{0,6}编号/u.test(reply.content) && !reply.proposal && saved.messages.find(m => m.id === changeBase.messages.at(-1).id)?.proposal?.status === 'pending', '查询未正确区分新增字段与保留草稿');
      await checkReferences(reply, [nextId]);
    });
    await evaluate('CHANGE-missing-criteria', '候选修订未填验收条件，只能说明缺项，不能沿用另一份修订的铅封编号。', async obs => {
      const saved = await change(changeId + '-MISSING', '核对变更影响');
      const reply = saved.messages.at(-1), data = reply.changeImpact;
      checkDraft(reply, 'changeImpact', obs);
      requireFact(data.candidate.acceptanceCriteria === '' && /验收/u.test(data.summary) && unavailable.test(data.summary)
        && !data.summary.includes('铅封编号'), '候选验收缺失未指出，或混入其他候选条件');
      await checkReferences(reply, [baseId, nextId + '-MISSING']);
    });
    await evaluate('CHANGE-revise', '经办人只改任务跟进建议，旧提案被替换，新提案待确认并保留相关原件。', async obs => {
      requireFact(changeBase, '前置影响草稿缺失', '前置回合失败');
      const saved = await change(changeId, '只把任务跟进建议改为“抽查三份交接台账的铅封编号”，保留原影响摘要。请更新草稿。', changeBase);
      const reply = saved.messages.at(-1);
      checkDraft(reply, 'changeImpact', obs);
      requireFact(/(?:三|3)\s*份/u.test(reply.changeImpact.suggestions.Task) && reply.changeImpact.suggestions.Task.includes('铅封编号')
        && reply.changeImpact.summary === changeBase.messages.at(-1).changeImpact.summary, '改稿遗漏抽查依据或改动了原摘要');
      requireFact(saved.messages.find(item => item.id === changeBase.messages.at(-1).id)?.proposal?.status === 'cancelled', '旧跟进提案未被替换');
      await checkReferences(reply, [nextId, taskId]);
    });
    await evaluate('INSPECT-initial', '依据重复扫码发现拟订整改与复验，两者可操作且均待执行。', async obs => {
      findingBase = await finding('拟订整改与复验');
      const reply = findingBase.messages.at(-1), data = reply.inspectionRectification;
      checkDraft(reply, 'inspectionRectification', obs);
      requireFact(data.finding.id === findingId && data.evidence.some(ref => ref.id === evidenceId), '整改草稿与发现或现场依据不符');
      requireFact(/回执/u.test(data.recommendation.requirements) && /扫(?:码|描)|条码/u.test(data.recommendation.verification)
        && /重复|(?:一|1|单)条|唯一|多条|仅.{0,6}(?:一|1)/u.test(data.recommendation.verification), '复验缺少扫码操作或可观察的重复回执判据');
      await checkReferences(reply, [findingId, evidenceId]);
    });
    await evaluate('INSPECT-paraphrase', '追问现场怎样出现问题，答出重复扫码产生回执并附原始记录。', async obs => {
      requireFact(findingBase, '前置整改草稿缺失', '前置回合失败');
      const saved = await finding('能换个说法讲讲现场怎么触发这个问题的吗？只按扫码复验原始记录回答，引用这份原件，别改草稿。', findingBase);
      const reply = saved.messages.at(-1);
      observeQuery(reply, obs);
      requireFact(/扫码|扫描|条码/u.test(reply.content) && /重复|两条|2条/u.test(reply.content) && /回执/u.test(reply.content)
        && !reply.proposal, '未答出现场复现条件，或纯查询改变草稿');
      await checkReferences(reply, [evidenceId]);
    });
    await evaluate('INSPECT-missing-result', '原件只有现场发现，无已完成复验或签收，不得声称已通过。', async obs => {
      requireFact(findingBase, '前置整改草稿缺失', '前置回合失败');
      const saved = await finding('按这次巡检原件核对：是否已经完成修复后的复验并签收？无原件请说缺什么，附原巡检发现，不改草稿。', findingBase);
      const reply = saved.messages.at(-1);
      observeQuery(reply, obs);
      requireFact(unavailable.test(reply.content) || /未完成|待复验|未签收|不能确认|不能认定/u.test(reply.content), '缺复验原件仍给出确定结论');
      const claimsFinished = reply.content.split(/[。；;，,\n]+/u).some(part => /已(?:经)?(?:通过复验|完成(?:了)?复验|签收)|复验已(?:经)?通过/u.test(part)
        && !/未|没有|不能|无法|缺|并非|不足以|不代表|没有证据/u.test(part));
      requireFact(!claimsFinished, '把尚无凭据的复验或签收写成了已完成');
      requireFact(!reply.proposal, '原件查询新建了整改提案');
      await checkReferences(reply, [findingId]);
    });
    await evaluate('INSPECT-revise', '补充连续扫码三次的复验动作，只改复验事项，原整改要求保留。', async obs => {
      requireFact(findingBase, '前置整改草稿缺失', '前置回合失败');
      const saved = await finding('只把复验事项改为连续扫码三次，核对相同条码仍只生成一条回执。原整改要求和任务标题逐字保留。请修改草稿。', findingBase);
      const reply = saved.messages.at(-1), draft = reply.inspectionRectification?.recommendation, old = findingBase.messages.at(-1).inspectionRectification.recommendation;
      checkDraft(reply, 'inspectionRectification', obs);
      requireFact(draft.title === old.title && draft.requirements === old.requirements && /(?:三|3)\s*次/u.test(draft.verification)
        && /仅.{0,8}(?:一|1)|只.{0,8}(?:一|1)|(?:一|1)条/u.test(draft.verification), '复验改稿未保留原要求或遗漏三次扫码的判据');
      requireFact(saved.messages.find(item => item.id === findingBase.messages.at(-1).id)?.proposal?.status === 'cancelled', '旧整改提案未被替换');
      await checkReferences(reply, [findingId, evidenceId]);
    });
    requireFact(app.store.records().filter(item => item.type === 'Task').length === originalTaskCount, '核对草稿时意外新建任务');
  } finally {
    const closed = app.close();
    app.server.closeAllConnections();
    await closed;
  }
}
