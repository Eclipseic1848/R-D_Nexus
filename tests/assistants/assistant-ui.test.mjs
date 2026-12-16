import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createRequire } from 'node:module';
import { catalog } from '../../server/ontology/catalog.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { assistantCapabilities, assistantReply } from '../../server/assistants/assistant.mjs';
import { reviewProjectExecution } from '../../server/projects/project-execution.mjs';
import { reviewRequirementChange } from '../../server/requirements/requirement-change-impact.mjs';
import { generateTestDesign, prepareTestDesign } from '../../server/quality/test-design.mjs';
import { verifiedCaseEvidence } from '../../shared/quality/test-design-coverage.ts';
import { reviewInspectionRectification } from '../../server/quality/inspection-rectification.mjs';
import { reviewDelivery } from '../../server/quality/delivery-check.ts';
import { runAction } from '../../server/workflows/workflows.mjs';

const built = await build({ entryPoints: ['src/assistants/AssistantWorkspace.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react'], loader: { '.css': 'empty' } });
const module = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { AssistantWorkspace, AssistantProposal, AssistantMessage, assistantContexts, initialAssistantCapability, prepareAssistantRequest, proposalAdjustment, restoredCostPeriod } = module.exports;
const user = { id: 'manager', name: '研发经理', role: 'manager', personId: 'PERSON-MANAGER' };
const records = seedRecords().map(record => ({ ...record, canEdit: true }));
const capabilities = assistantCapabilities(user);
const capability = id => capabilities.find(item => item.id === id);
const record = id => records.find(item => item.id === id);
const render = (Component, props) => renderToString(createElement(Component, { catalog, records, user, open() {}, refresh() {}, notify() {}, ...props }));
const reply = (capabilityId, contextId, message, fields) => assistantReply({ records, user, capabilityId, contextId, message, fields, canRead: () => true, canWrite: () => true });
const taskProposal = () => reply('project.tasks', 'PRJ-A', '落实本周迭代', { taskTitles: '核对需求\n补充验收用例' }).proposal;
const find = (node, predicate) => {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) { const result = find(child, predicate); if (result) return result; }
};

const copied = message => find(AssistantMessage({ message, catalog, records, user, releaseOnly: true }),
  node => typeof node.props?.text === 'string' && Object.hasOwn(node.props, 'meta')).props.text;

test('复制结构化回复保留当轮草稿、发布核对结论与追问原文', () => {
  const draft = { title: '核对编号', quote: '编号不符应退回', steps: '上传不同编号的凭证', expected: '记录退回原因' };
  const recommendation = { title: '补齐工单登记', requirements: '填写设备编号', verification: '复核附件与工单一致' };
  for (const [message, values] of [
    [{ content: '已拟订用例', testDesign: { cases: [draft] } }, Object.values(draft)],
    [{ content: '已调整整改草稿', inspectionRectification: { recommendation } }, Object.values(recommendation)],
  ]) {
    const text = copied(message);
    for (const value of [message.content, ...values]) assert.ok(text.includes(value), value);
  }
  const release = reply('version.check', 'VER-012', '检查发布准备', {});
  const checklist = {
    ...release.versionRelease,
    baseline: { title: '发布冻结基线' }, plan: { title: '回归测试计划' }, report: { title: '冻结验证报告' },
    review: { decision: { title: '发布评审决定' }, activity: { title: '发布评审纪要' }, applicable: true },
    approval: { decision: { title: '发布批准决定' }, applicable: true },
  };
  for (const content of [release.content, '先跟进阻塞缺陷，再提交评审。']) {
    const text = copied({ ...release, content, versionRelease: checklist });
    for (const value of [content, '发布材料有缺项', ...release.versionRelease.issues.map(issue => issue.label)]) assert.ok(text.includes(value), value);
    for (const value of ['发布冻结基线', '回归测试计划', '冻结验证报告', '发布评审决定', '发布评审纪要', '发布批准决定']) assert.ok(text.includes(value), value);
    assert.ok(!text.includes('返回版本办理发布评审'));
  }
  assert.ok(copied({ operationsBrief: { overview: '当月经营概况', rows: [], goals: '研发质量目标' } }).includes('本月暂无指标观测。'));
});

test('工作助手显示业务任务入口和历史，不展示内部运行说明', () => {
  const html = render(AssistantWorkspace, { contextId: 'PRJ-A' });
  assert.match(html, /研发工作助手/);
  assert.match(html, /历史对话/);
  assert.match(html, /业务对象/);
  assert.doesNotMatch(html, /模型待接入|工作流模式|保存前再次校验/);
  const dailyHistory = render(AssistantWorkspace, { contextId: 'TASK-031', focusedCapability: 'daily.compose' });
  assert.match(dailyHistory, /日报整理记录/);
  assert.doesNotMatch(dailyHistory, /aw-composer|新日报/);
});

test('需求草稿可选关联项目，项目任务编排固定在当前项目', () => {
  const draft = render(AssistantWorkspace, { focusedCapability: 'requirement.draft' });
  assert.match(draft, /新需求草稿/);
  assert.match(draft, /关联项目/);
  const project = render(AssistantWorkspace, { contextId: 'PRJ-A', focusedCapability: 'project.tasks' });
  assert.match(project, /新任务编排/);
  assert.match(project, /当前项目/);
  assert.match(project, /PRJ-A/);
  assert.doesNotMatch(draft + project, /新日报|办理事项/);
});

test('合同与报价选择同客户对照单据，申报期限使用当前申报或列表范围', () => {
  const doc = (id, type, customer) => ({ id, type, data: { nameZh: id, hasCustomer: customer } });
  const quote = doc('报价甲', 'Quote', ['客户甲']);
  const contract = doc('合同甲', 'Contract', '客户甲');
  const other = doc('另一客户的合同', 'Contract', '客户乙');
  const pair = [quote, contract, other];
  const compare = (list, fields = {}) => prepareAssistantRequest(capability('contract.quote-diff'), quote.id, '', fields, list, catalog);
  assert.deepEqual(compare(pair).fields, { counterpartId: contract.id });
  assert.throws(() => compare(pair, { counterpartId: other.id }), /同一客户/u);
  pair.push(doc('合同乙', 'Contract', '客户甲'));
  assert.throws(() => compare(pair), /选择/u);
  assert.equal(compare(pair, { counterpartId: '合同乙' }).fields.counterpartId, '合同乙');
  const deadline = capability('application.deadlines');
  const app = records.find(item => item.type === 'ApplicationCase');
  assert.deepEqual(prepareAssistantRequest(deadline, '', '', {}, records, catalog), { capabilityId: deadline.id, message: '查询期限', fields: {} });
  assert.equal(prepareAssistantRequest(deadline, app.id, '', {}, records, catalog).contextId, app.id);
});

test('期间成本校验项目和起止日，经营简报直接使用本人可见范围', () => {
  const query = (id, project, fields) => prepareAssistantRequest(capability(id), project, '', fields, records, catalog);
  const days = { periodStart: '2026-11-01', periodEnd: '2026-11-30' };
  assert.deepEqual(query('cost.period', 'PRJ-A', days), { capabilityId: 'cost.period', contextId: 'PRJ-A', message: '查询期间成本', fields: days });
  assert.throws(() => query('cost.period', 'PRJ-A', { ...days, periodEnd: '2026-10-31' }), /开始日期不能晚于/u);
  assert.throws(() => query('cost.period', '', days), /选择业务对象/u);
  assert.deepEqual(query('ops.brief', '', {}), { capabilityId: 'ops.brief', message: '查看本月经营简报', fields: {} });
});

test('旧成本结果从可见项目的历史正文恢复原日期，撤权后清除期间', () => {
  const fields = { periodStart: '2025-03-01', periodEnd: '2025-03-31' };
  const source = { id: 'PRJ-A', name: '历史项目' };
  for (const content of ['「历史项目」2025-03-01 至 2025-03-31 的期间成本：\nCNY：已确认成本 80.00',
    '「历史项目」在 2025-03-01 至 2025-03-31 没有已确认的成本或预算记录。']) {
    const message = { content, references: [source] };
    assert.deepEqual(restoredCostPeriod(message, source.id), fields);
    assert.deepEqual(restoredCostPeriod({ ...message, costPeriod: { ...fields, periodStart: '2025-03-02' } }, source.id).periodStart, '2025-03-02');
    assert.equal(restoredCostPeriod({ ...message, references: [] }, source.id), undefined);
  }
});

test('上下文按继承类型、当前权限与存续状态过滤，默认能力对应业务对象', () => {
  const input = [...records, { ...record('PRJ-A'), id: 'ARCHIVED', archived: true }, { ...record('PRJ-A'), id: 'DENIED', canEdit: false }, { ...record('PRJ-A'), id: 'DELETED', deleted: true }];
  const contexts = assistantContexts(capability('project.tasks'), input, catalog);
  assert.ok(contexts.some(item => item.id === 'PRJ-A'));
  for (const id of ['ARCHIVED', 'DENIED', 'DELETED', 'REQ-017']) assert.ok(!contexts.some(item => item.id === id));
  const readOnly = assistantContexts(capability('requirement.impact'), [{ ...record('REQ-017'), canEdit: false }, record('REV-017-2')], catalog);
  assert.equal(readOnly.length, 2);
  for (const [id, expected] of [['PRJ-A', 'project.tasks'], ['TASK-031', 'daily.compose'], ['REQ-017', 'requirement.impact'], ['VER-012', 'version.check']]) assert.equal(initialAssistantCapability(capabilities, record(id), catalog).id, expected);
  assert.ok(assistantCapabilities({ role: 'viewer' }).every(item => item.readOnly));
});

test('发送前校验必填、业务范围和逐行任务，失败不改写输入', () => {
  const fields = { taskTitles: '核对需求\n补充验收用例' };
  const request = prepareAssistantRequest(capability('project.tasks'), 'PRJ-A', '  本周迭代  ', fields, records, catalog);
  assert.deepEqual(request, { capabilityId: 'project.tasks', contextId: 'PRJ-A', message: '本周迭代', fields });
  assert.throws(() => prepareAssistantRequest(capability('project.tasks'), '', '本周', fields, records, catalog), /选择.*业务对象/);
  assert.throws(() => prepareAssistantRequest(capability('project.tasks'), 'REQ-017', '本周', fields, records, catalog), /重新选择/);
  assert.equal(prepareAssistantRequest(capability('project.tasks'), 'PRJ-A', '', fields, records, catalog).message, '编排项目任务');
  assert.equal(prepareAssistantRequest(capability('version.check'), 'VER-012', '', {}, records, catalog).message, '检查发布准备');
  assert.equal(prepareAssistantRequest(capability('requirement.impact'), 'REQ-017', '', {}, records, catalog).message, '查看需求关联');
  assert.throws(() => prepareAssistantRequest(capability('project.tasks'), 'PRJ-A', '本周', { taskTitles: '1. 核对需求\n- 核对需求' }, records, catalog), /重复/);
  assert.throws(() => prepareAssistantRequest(capability('requirement.draft'), '', '建立需求', {}, records, catalog), /验收条件/);
  assert.deepEqual(fields, { taskTitles: '核对需求\n补充验收用例' });
});

test('日报字段规范化且拒绝越界工时和无效日期，需求允许不关联项目', () => {
  const fields = { effortValue: '2.5', reportedDate: '2026-11-11' };
  const request = prepareAssistantRequest(capability('daily.compose'), 'TASK-031', '完成文档整理', fields, records, catalog);
  assert.equal(request.fields.effortValue, 2.5); assert.equal(fields.effortValue, '2.5');
  assert.equal(request.compose, true);
  for (const effortValue of ['0', '-1', '25', 'NaN']) assert.throws(() => prepareAssistantRequest(capability('daily.compose'), 'TASK-031', '工作内容', { effortValue }, records, catalog));
  assert.throws(() => prepareAssistantRequest(capability('daily.compose'), 'TASK-031', '工作内容', { effortValue: 2, reportedDate: '2026-02-30' }, records, catalog), /有效日期/);
  const requirement = prepareAssistantRequest(capability('requirement.draft'), '', '明确需求', { acceptanceCriteria: '可核对关联链路' }, records, catalog);
  assert.equal(requirement.contextId, undefined);
  assert.throws(() => prepareAssistantRequest(capability('daily.compose'), 'TASK-031', '', fields, records, catalog), /填写工作进展或遇到的阻塞/);
  const fillable = { ...capability('daily.compose'), contextIds: ['TASK-032'] };
  assert.deepEqual(assistantContexts(fillable, records, catalog).map(item => item.id), ['TASK-032']);
  assert.deepEqual(prepareAssistantRequest(fillable, 'TASK-032', '', { ...fields, blockers: ' 等联调环境 ' }, records, catalog), {
    capabilityId: 'daily.compose', contextId: 'TASK-032', compose: true, message: '',
    fields: { effortValue: 2.5, reportedDate: '2026-11-11', blockers: '等联调环境' },
  });
});

test('工作助手对话和默认日报日期使用上海时间，手动日期优先', t => {
  const oldTimezone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  t.after(() => {
    if (oldTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = oldTimezone;
  });
  const createdAt = '2026-11-18T23:30:00Z';
  t.mock.timers.enable({ apis: ['Date'], now: new Date(createdAt) });
  const report = fields => prepareAssistantRequest(capability('daily.compose'), 'TASK-031', '晚间联调', { effortValue: 2, ...fields }, records, catalog).fields.reportedDate;
  assert.equal(report({ reportedDate: '' }), '2026-11-19');
  assert.equal(report({ reportedDate: '2026-11-17' }), '2026-11-17');
  const proposal = reply('daily.compose', 'TASK-031', '晚间联调', { effortValue: 2 }).proposal;
  assert.equal(proposal.operations[0].data.reportedDate, '2026-11-19');
  const html = render(AssistantMessage, { message: { id: 'LOCAL-DATE', role: 'user', content: '晚间联调', createdAt } });
  assert.match(html, /2026[/-]11[/-]19[^<]*0?7:30/);
});

test('真实后端提案显示中文业务字段和关联名称，待确认前不声明保存成功', () => {
  const proposal = taskProposal();
  const html = render(AssistantProposal, { proposal, confirm() {}, cancel() {}, adjust() {} });
  for (const text of ['待确认', '保存草稿', '调整内容', '取消', '所属项目', '负责人', '核对需求', '补充验收用例', record('PRJ-A').data.nameZh]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('taskInProject'));
  assert.doesNotMatch(html, /已保存|保存草稿不等于/);
  const viewer = render(AssistantProposal, { proposal, canConfirm: false, cancel() {} });
  assert.ok(!viewer.includes('data-confirm-proposal'));
});

test('提案确认和取消只由用户点击触发，保存及取消后不再显示确认入口', () => {
  const proposal = taskProposal(), calls = [];
  const tree = AssistantProposal({ proposal, catalog, records, open: id => calls.push(['open', id]), confirm: value => calls.push(['confirm', value.id]), cancel: value => calls.push(['cancel', value.id]), adjust() {} });
  assert.equal(calls.length, 0);
  find(tree, node => node.props?.['data-confirm-proposal'] === proposal.id).props.onClick();
  find(tree, node => node.props?.['data-cancel-proposal'] === proposal.id).props.onClick();
  assert.deepEqual(calls, [['confirm', proposal.id], ['cancel', proposal.id]]);
  const saved = { ...proposal, status: 'applied', recordIds: ['TASK-031'] };
  const html = render(AssistantProposal, { proposal: saved });
  assert.ok(html.includes('已保存')); assert.ok(!html.includes('data-confirm-proposal'));
  const savedTree = AssistantProposal({ proposal: saved, catalog, records, open: id => calls.push(['open', id]) });
  const savedList = find(savedTree, node => node.props?.className === 'aw-saved-records');
  find(savedList, node => node.type === 'button').props.onClick();
  assert.deepEqual(calls.at(-1), ['open', 'TASK-031']);
  const cancelled = render(AssistantProposal, { proposal: { ...proposal, status: 'cancelled' } });
  assert.ok(cancelled.includes('已取消')); assert.ok(!cancelled.includes('data-confirm-proposal'));
});

test('调整方案还原明确业务字段，不依赖自然语言推断或丢失原始条件', () => {
  const tasks = proposalAdjustment(taskProposal(), '本周迭代');
  assert.deepEqual(tasks, { capabilityId: 'project.tasks', contextId: 'PRJ-A', message: '', fields: { taskTitles: '核对需求\n补充验收用例' } });
  const requirement = reply('requirement.draft', 'PRJ-A', '原始需求内容', { nameZh: '验证链路', acceptanceCriteria: '关联均可追踪' }).proposal;
  const restored = proposalAdjustment(requirement);
  assert.equal(restored.message, '原始需求内容'); assert.deepEqual(restored.fields, { nameZh: '验证链路', acceptanceCriteria: '关联均可追踪' });
  const daily = reply('daily.compose', 'TASK-031', '整理证据', { effortValue: 3, reportedDate: '2026-11-11' }).proposal;
  assert.deepEqual(proposalAdjustment(daily).fields, { effortValue: 3, reportedDate: '2026-11-11' });
  const composed = { ...daily, original: { progress: '修复筛选', blockers: '等联调环境' } };
  assert.deepEqual(proposalAdjustment(composed), { capabilityId: 'daily.compose', contextId: 'TASK-031',
    message: '修复筛选', fields: { effortValue: 3, reportedDate: '2026-11-11', blockers: '等联调环境' } });
  const html = render(AssistantProposal, { proposal: composed });
  assert.match(html, /<textarea aria-label="日报正文"[^>]*>整理证据<\/textarea>/);
  assert.match(html, /<button type="submit" form="worklog-/);
});

test('三类草稿从登记的回填规则回到同一业务输入', () => {
  for (const [id, contextId, message, fields] of [
    ['project.tasks', 'PRJ-A', '1. 核对零件\n2. 登记批次', {}],
    ['requirement.draft', 'PRJ-A', '核对零件', { acceptanceCriteria: '可找到该批次' }],
    ['daily.compose', 'TASK-031', '核对零件', { effortValue: 2.25, reportedDate: '2024-02-29' }],
  ]) {
    const request = prepareAssistantRequest(capability(id), contextId, message, fields, records, catalog);
    const original = reply(id, contextId, request.message, request.fields).proposal;
    const restored = proposalAdjustment(original);
    const updated = prepareAssistantRequest(capability(id), restored.contextId, restored.message, restored.fields, records, catalog);
    const replacement = reply(id, contextId, updated.message, updated.fields).proposal;
    assert.equal(restored.capabilityId, id);
    assert.deepEqual(replacement.preconditions, original.preconditions);
    assert.deepEqual(replacement.operations.map(item => [item.type, item.data.nameZh, item.data.effortValue, item.data.acceptanceCriteria]),
      original.operations.map(item => [item.type, item.data.nameZh, item.data.effortValue, item.data.acceptanceCriteria]));
  }
});

test('消息展示业务结果和资料引用，历史处理步骤收录在记录中', () => {
  const result = reply('version.check', 'VER-012', '核对当前进展', {});
  const html = render(AssistantMessage, { message: { ...result, id: 'READ-1', role: 'assistant', createdAt: '2026-11-11T10:00:00Z' }, proposalHandlers: {} });
  assert.ok(html.includes('引用资料'));
  assert.match(html, /历次测试结果/);
  assert.doesNotMatch(html, /实际处理步骤|本次仅查询|不代表/);
  for (const step of result.steps) assert.ok(!html.includes(step.label));
  assert.ok(!html.includes('data-confirm-proposal'));
  const plain = render(AssistantMessage, { message: { id: 'USER-1', role: 'user', content: '<script>未经处理的输入</script>' }, proposalHandlers: {} });
  assert.ok(plain.includes('&lt;script&gt;')); assert.ok(!plain.includes('<script>'));
  assert.ok(!plain.includes('实际处理步骤'));
});

test('发布清单显示缺项并可打开证据和原评审入口，对不可打开的缺陷保留检查结论', () => {
  const result = reply('version.check', 'VER-012', '检查发布准备', {});
  const release = result.versionRelease;
  const defect = release.defects[0];
  const openIds = [];
  const open = id => openIds.push(id);
  const html = render(AssistantMessage, { message: result, releaseOnly: true, open, proposalHandlers: {} });
  for (const text of ['发布检查清单', '发布材料有缺项', '发布缺项', '基线与需求', '测试与验证',
    '缺陷与变更', '发布评审与批准', '返回版本办理发布评审', defect.title]) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /业务资料引用|data-confirm-proposal/u);
  const tree = AssistantMessage({ message: result, catalog, records, open, user, releaseOnly: true, proposalHandlers: {} });
  const view = find(tree, node => node.props?.release === release);
  const checklist = view.type(view.props);
  find(checklist, node => node.type === 'button' && node.props.children[0] === defect.title).props.onClick();
  find(checklist, node => node.type === 'button' && node.props.children[0] === '返回版本办理发布评审').props.onClick();
  assert.deepEqual(openIds, [defect.id, 'VER-012']);

  const hidden = assistantReply({ records, user, capabilityId: 'version.check', contextId: 'VER-012',
    message: '检查发布准备', fields: {}, canWrite: () => true, canRead: (_, item) => item.id !== defect.id });
  const hiddenHtml = render(AssistantMessage, { message: hidden, releaseOnly: true, proposalHandlers: {} });
  assert.match(hiddenHtml, /存在阻塞缺陷/u);
  assert.ok(!hiddenHtml.includes(defect.title));
  const testItem = release.tests[0];
  const outcomes = { ...result, versionRelease: { ...release, tests: [
    { ...testItem, result: { ...testItem.result, resultCode: 'FAIL' }, passed: false },
    { ...testItem, revisionId: 'ANOTHER', result: { ...testItem.result, resultCode: 'Blocked' }, passed: false },
    { ...testItem, revisionId: 'THIRD', result: null, passed: false },
  ] } };
  const outcomeHtml = render(AssistantMessage, { message: outcomes, releaseOnly: true, proposalHandlers: {} });
  for (const text of ['验证未通过', '验证受阻', '暂无有效验证结果']) assert.ok(outcomeHtml.includes(text), text);
});

test('发布清单和复制内容按测试计划对应报告与同一用例的不同执行结果', () => {
  const result = reply('version.check', 'VER-012', '检查发布准备', {});
  const release = result.versionRelease;
  const plans = [
    { plan: { id: 'PLAN-F', title: '功能测试计划' }, report: { id: 'REPORT-F', title: '功能验收报告' }, hasReport: true },
    { plan: { id: 'PLAN-A', title: '算法测试计划' }, report: { id: 'REPORT-A', title: '算法验证报告' }, hasReport: true },
  ];
  const shared = { revisionId: release.revisions[0].id, case: { id: 'SHARED', title: '识别工单编号' } };
  const tests = [
    { ...shared, planId: 'PLAN-A', passed: false, result: { id: 'FAIL', title: '算法漏检', resultCode: 'FAIL' } },
    { ...shared, planId: 'PLAN-F', passed: true, result: { id: 'PASS', title: '正常登记', resultCode: 'Pass' } },
  ];
  const message = { ...result, versionRelease: { ...release, ...plans[1], plans, tests } };
  const outputs = item => [render(AssistantMessage, { message: item, releaseOnly: true }), copied(item)];
  for (const text of outputs(message)) {
    assert.match(text, /功能测试计划.*功能验收报告.*识别工单编号.*验证通过.*正常登记.*算法测试计划.*算法验证报告.*识别工单编号.*验证未通过.*算法漏检/su);
    assert.equal(text.match(/识别工单编号/gu).length, 2);
  }
  const opened = [];
  const tree = AssistantMessage({ message, releaseOnly: true, open: id => opened.push(id) });
  const view = find(tree, node => node.props?.release === message.versionRelease);
  const checklist = view.type(view.props);
  for (const { plan, report } of plans) {
    for (const item of [plan, report]) find(checklist, node => node.type === 'button' && node.props.children[0] === item.title).props.onClick();
  }
  assert.deepEqual(opened, ['PLAN-F', 'REPORT-F', 'PLAN-A', 'REPORT-A']);
  for (const hasReport of [false, true]) {
    const visible = [{ plan: plans[0].plan, report: null, hasReport }];
    const limited = { ...message, versionRelease: { ...message.versionRelease, plans: visible, tests: [tests[1]] } };
    for (const text of outputs(limited)) {
      assert.match(text, hasReport ? /冻结测试报告.*已关联/su : /冻结测试报告.*未齐备/su);
      assert.doesNotMatch(text, /算法测试计划|算法漏检|算法验证报告|功能验收报告/u);
    }
  }
  const noPlans = { ...message, versionRelease: { ...message.versionRelease, plans: [], tests: [] } };
  for (const text of outputs(noPlans)) assert.doesNotMatch(text, /算法测试计划|算法验证报告|识别工单编号/u);
});

test('交付助手区分未选用的签收原件和正式验收，并链接原件与原办理', () => {
  const batch = records.find(item => item.type === 'DeliveryBatch');
  const obligation = records.find(item => item.type === 'ContractObligation');
  const source = records.map(item => item.id === obligation.id
    ? { ...item, data: { ...item.data, clauseText: '按八项功能清单逐项签收。' } } : item);
  const file = { id: 'receipt-file', name: '客户签收回执.pdf' };
  const args = { records: source, user, contextId: batch.id, canRead: () => true, canWrite: () => true,
    filesForRecord: id => id === batch.id ? [file] : [] };
  const delivery = capability('delivery.check');
  const request = fields => prepareAssistantRequest(delivery, batch.id, '', fields, source, catalog);
  assert.deepEqual(request({ obligationId: '', receiptFileId: '' }), { capabilityId: delivery.id,
    contextId: batch.id, message: '核对交付验收', fields: {} });
  const noReceipt = render(AssistantMessage, { message: reviewDelivery({ ...args, fields: {} }) });
  assert.match(noReceipt, /待补资料.*选择客户签收原件/u);
  assert.match(noReceipt, /暂无正式验收记录/u);
  assert.doesNotMatch(noReceipt, /打开签收原件/u);

  const submitted = runAction(source, batch.id, 'delivery.submit', { evidence: '提交八项功能清单。' }, user);
  const accepted = runAction(submitted.records, batch.id, 'delivery.accept',
    { quantity: 3, scopeKey: '首批三项', reason: '按清单确认三项功能通过。' }, user);
  const fields = { obligationId: obligation.id, receiptFileId: file.id };
  assert.deepEqual(request(fields).fields, fields);
  const message = reviewDelivery({ ...args, records: accepted.records, fields });
  assert.match(copied(message), /正式通过数量 3 项\n剩余数量 5 项/u);
  for (const value of [file.name, '首批三项', message.deliveryCheck.acceptances[0].title]) {
    assert.ok(copied(message).includes(value), value);
  }
  const openIds = [];
  const open = id => openIds.push(id);
  const html = render(AssistantMessage, { message, open });
  for (const content of ['本批验收与结算依据', '按八项功能清单逐项签收。', '正式通过数量</dt><dd>3 项',
    '剩余数量</dt><dd>5 项', '部分通过', '正式验收记录', '首批三项', file.name, '返回交付批次办理', '确认交付验收数量']) {
    assert.ok(html.includes(content), content);
  }
  assert.match(html, /href="\/api\/files\/receipt-file" download="">打开签收原件/u);
  assert.doesNotMatch(html, /选择客户签收原件|暂无正式验收记录|进入结算/u);
  const tree = AssistantMessage({ message, catalog, user, open });
  const card = find(tree, node => node.props?.check === message.deliveryCheck);
  find(card.type(card.props), node => node.type === 'button' && node.props.children[0] === '返回交付批次办理').props.onClick();
  assert.deepEqual(openIds, [batch.id]);
});

test('大量引用默认折叠以优先显示正文，少量引用可直接核对', () => {
  const references = Array.from({ length: 5 }, (_, index) => ({ id: `REF-${index}`, name: `证据${index}`, type: 'Task' }));
  for (const count of [1, 4, 5]) {
    const tree = AssistantMessage({ message: { id: 'REFERENCES', role: 'assistant', content: '核对结果', references: references.slice(0, count) }, catalog, records, open() {}, user, proposalHandlers: {} });
    const section = find(tree, node => node.props?.className === 'aw-references');
    assert.equal(section.type, 'details'); assert.equal(section.props.open, count <= 4);
    const html = render(AssistantMessage, { message: { id: 'REFERENCES', role: 'assistant', content: '核对结果', references: references.slice(0, count) }, proposalHandlers: {} });
    assert.ok(html.includes(`>${count}<!-- -->项`));
  }
});

test('投入成本核对展示预算差额、日报与费率版本，并回查保存结果', () => {
  const scope = { ...record('PRJ-A'), canEdit: false };
  const scoped = { id: 'cost.check', label: '投入成本核对', contextTypes: ['Project'], contextIds: [scope.id] };
  const budget = { id: 'BUDGET-HOUR', title: '项目人工预算', amount: 1200, currency: 'CNY', taxBasis: '不含税', accountingBasis: '权责发生制' };
  const rate = { id: 'RATE-02', title: '研发人工费率', revisionId: '费率 V2', unitPrice: 150, currency: 'CNY', unitCode: 'person-hour' };
  assert.deepEqual(prepareAssistantRequest(scoped, scope.id, '', { budgetId: budget.id }, [scope], catalog), {
    capabilityId: 'cost.check', contextId: scope.id, message: '核对投入成本', fields: { budgetId: budget.id },
  });
  const report = { id: 'COST-REPORT', type: 'Report', data: { nameZh: '项目人工成本核对' } };
  const costCheck = {
    budget, period: { id: 'PERIOD-11', title: '十一月', start: '2026-11-01', end: '2026-12-01' },
    hours: 5, actualAmount: 750, difference: -450, canSave: true, issues: [],
    rows: [{ log: { id: 'LOG-01', title: '开发日报' }, task: null, effortUnit: 'person-hour', reportedDate: '2026-11-19', hours: 5, rate, amount: 750 }],
  };
  const proposal = { id: 'COST-PROPOSAL', kind: 'cost.check', status: 'pending' };
  const message = { id: 'COST-MESSAGE', role: 'assistant', content: '已核对项目人工成本。', costCheck, proposal };
  assert.match(copied(message), /折算人工成本 750 CNY\n成本差额（折算人工成本 − 预算） -450 CNY/u);
  const opened = [];
  const options = { catalog, records: [report], user, open: id => opened.push(id) };
  const html = render(AssistantMessage, { ...options, message });
  for (const label of ['项目人工预算', '1,200.00 CNY', '折算人工成本', '750.00 CNY', '-450.00 CNY', '开发日报', '费率 V2', '保存核对结果']) {
    assert.ok(html.includes(label), label);
  }
  assert.match(html, /核对结果<\/b><span>待确认/u);
  const tree = AssistantMessage({ ...options, message });
  const card = find(tree, node => node.props?.check === costCheck);
  const rateLink = find(card.type(card.props), node => node.props?.item === rate);
  rateLink.type(rateLink.props).props.onClick();
  const applied = { ...message, proposal: { ...proposal, status: 'applied', recordIds: [report.id] } };
  const savedHtml = render(AssistantMessage, { ...options, message: applied });
  assert.match(savedHtml, /核对结果<\/b><span>已保存/u);
  assert.match(savedHtml, /查看核对结果/u);
  assert.doesNotMatch(savedHtml, /业务草稿/u);
  const saved = AssistantProposal({ ...options, proposal: applied.proposal });
  find(saved, node => node.type === 'button' && node.props.children[0] === report.data.nameZh).props.onClick();
  assert.deepEqual(opened, [rate.id, report.id]);
  const incomplete = { ...message, costCheck: { ...costCheck, actualAmount: null, difference: null, canSave: false } };
  assert.doesNotMatch(render(AssistantMessage, { ...options, message: incomplete }), /保存核对结果/u);
});

test('项目风险核对使用选定任务，跟进表单保留该任务并可回查证据', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-19T09:00:00Z') });
  const findingId = 'REC-INSPECTION-FINDING-001';
  const projectRecords = records.map(item => {
    if (item.id === findingId) return { ...item, data: { ...item.data, resolvedBy: ['TASK-033'] } };
    return item.type === 'Milestone' ? { ...item, data: { ...item.data, milestoneOf: 'PRJ-A' } } : item;
  });
  const fields = { taskId: 'TASK-033' };
  const result = await reviewProjectExecution({ records: projectRecords, user, contextId: 'PRJ-A', fields, canRead: () => true, canWrite: () => true }, {
    run: async ({ input }) => {
      assert.equal(input.task.id, fields.taskId);
      assert.deepEqual(input.task.logs.map(log => log.id), ['LOG-LI-1110']);
      return { value: { assessment: '联调问题阻塞回归，请先核对开发进度。', suggestion: '和研发、测试对齐复测范围。' } };
    },
  });
  assert.deepEqual(result.execution.risks.map(item => item.id), ['TASK-033']);
  assert.ok(copied(result).includes(result.execution.risks[0].suggestion));
  assert.throws(() => prepareAssistantRequest(capability('project.execution'), 'PRJ-A', '', {}, records, catalog), /请选择要核对的风险任务/u);
  assert.deepEqual(prepareAssistantRequest(capability('project.execution'), 'PRJ-A', '', fields, records, catalog),
    { capabilityId: 'project.execution', contextId: 'PRJ-A', message: '核对项目进展', fields });
  const clicked = [];
  const open = id => clicked.push(id);
  const props = { message: result, catalog, records, open, user, proposalHandlers: {} };
  const html = render(AssistantMessage, props);
  for (const text of ['项目进展与风险', '实际进展', '项目里程碑', '风险任务', '跟进措施', '跟进负责人', '完成期限', '确认跟进措施']) assert.ok(html.includes(text), text);
  assert.match(html, /和研发、测试对齐复测范围。/u);
  assert.match(html, /type="submit" form="follow-up-/u);
  assert.doesNotMatch(html, /<select aria-label="风险任务"/u);
  const detail = find(AssistantMessage(props), node => node.props?.execution === result.execution && !node.props?.proposal);
  const evidence = detail.type(detail.props);
  const evidenceIds = ['TASK-033', 'LOG-LI-1110', findingId, result.execution.milestones[0].id];
  for (const id of evidenceIds) find(evidence, node => node.type === 'button' && node.props.children[0] === record(id).data.nameZh).props.onClick();
  assert.deepEqual(clicked, evidenceIds);
  const applied = { ...result.proposal, status: 'applied', recordIds: ['TASK-033'] };
  assert.match(render(AssistantProposal, { proposal: applied }), /查看跟进任务/u);
  assert.doesNotMatch(render(AssistantProposal, { proposal: applied }), /data-confirm-proposal/u);
  const noRiskContent = '当前没有延期或受阻任务。';
  const noRisk = render(AssistantMessage, { message: { ...result, content: noRiskContent, execution: { ...result.execution, risks: [] }, proposal: null } });
  assert.equal(noRisk.split(noRiskContent).length - 1, 1);
  assert.match(noRisk, /项目里程碑/u);
  assert.doesNotMatch(noRisk, /延期与受阻任务/u);
});

test('需求变更展示两版验收条件与关系，原草稿经批准后才可确认跟进', async () => {
  const baseline = record('REV-017-2');
  const acceptanceCriteria = '历史修订查询在一秒内返回可定位的验收证据。';
  const linked = records.map(item => item.type === 'Deliverable'
    ? { ...item, data: { ...item.data, aboutEntity: [...item.data.aboutEntity, 'TASK-031'] } } : item);
  const request = runAction(linked, 'REQ-017', 'requirement.change', { acceptanceCriteria, reason: '客户要求收紧证据查询时限。' }, user);
  const changeId = request.details.createdId;
  const reviewed = await reviewRequirementChange({ records: request.records, user, contextId: changeId,
    canRead: () => true, canWrite: () => true }, {
    run: async ({ input }) => ({ value: { summary: '增加一秒响应时限。',
      suggestions: Object.fromEntries(input.impactTypes.map(type => [type, '核对变更后的验收时限。'])) } }),
  });
  const args = { changeImpact: reviewed.changeImpact, proposal: reviewed.proposal, records: request.records };
  for (const value of [reviewed.changeImpact.summary, ...Object.values(reviewed.changeImpact.suggestions)]) assert.ok(copied(reviewed).includes(value), value);
  const html = render(AssistantMessage, { message: reviewed, records: request.records, proposalHandlers: {} });
  for (const text of ['修订对照', '变更前修订', '拟变更修订', baseline.data.acceptanceCriteria, acceptanceCriteria,
    '影响对象与依据', '交付项', '合同义务', '跟进建议', '核对变更后的验收时限。']) assert.ok(html.includes(text), text);
  assert.deepEqual(new Set(reviewed.changeImpact.impacts.map(item => item.type)), new Set(['Task', 'TestCase', 'Deliverable', 'ContractObligation']));
  assert.doesNotMatch(html, /data-confirm-proposal/u);
  const opened = [];
  const proposal = AssistantProposal({ ...args, catalog, open: id => opened.push(id), cancel() {} });
  find(proposal, node => node.type === 'button' && node.props.children[0] === '查看变更审批').props.onClick();
  assert.deepEqual(opened, [changeId]);
  const approved = runAction(request.records, changeId, 'change.approve', { reason: '已核对修订及影响范围。' }, user).records;
  const ready = render(AssistantProposal, { ...args, records: approved, cancel() {} });
  assert.doesNotMatch(ready, /查看变更审批/u);
  assert.match(ready, /aria-label="关联项目"/u);
  assert.match(ready, /aria-label="跟进依据"/u);
  assert.match(ready, /确认跟进措施/u);
  assert.match(ready, /type="submit" form="follow-up-/u);
});

test('测试设计可从冻结修订拟订用例，引文只读，每条草稿可单独纳入和编辑', async () => {
  const revision = { ...record('REV-017-2'), canEdit: false };
  const criteria = revision.data.acceptanceCriteria.split('；');
  const draft = await generateTestDesign({ records, user, contextId: revision.id, canRead: () => true, canWrite: () => true }, {
    run: async () => ({ value: { cases: criteria.map((quote, index) => ({
      title: '验证条件' + (index + 1), quote, steps: '打开需求详情。', expected: '可读取相关记录。',
    })) } }),
  });
  const scope = { ...capability('test.design'), contextIds: [revision.id] };
  assert.deepEqual(assistantContexts(scope, [revision], catalog).map(item => item.id), [revision.id]);
  assert.deepEqual(prepareAssistantRequest(scope, revision.id, '', {}, [revision], catalog), {
    capabilityId: 'test.design', contextId: revision.id, fields: {}, message: '拟订测试用例',
  });
  const html = render(AssistantMessage, { message: draft, proposalHandlers: {} });
  for (const text of [...criteria, '验收用例草稿', '纳入用例', '用例名称', '操作步骤', '预期结果', '确认并保存用例']) assert.ok(html.includes(text), text);
  assert.equal(html.match(/type="checkbox"/gu).length, criteria.length);
  assert.equal(html.match(/<dt>验收条件原文<\/dt>/gu).length, criteria.length);
  assert.doesNotMatch(html, /<textarea[^>]*aria-label="验收条件原文"/u);
  assert.match(html, /type="submit" form="test-cases-/u);
  const applied = { ...draft.proposal, status: 'applied', recordIds: draft.testDesign.cases.map(item => item.id) };
  assert.match(render(AssistantProposal, { proposal: applied }), /查看测试用例/u);
});

test('测试设计对照实际步骤列出并列验收情形，补写和改动步骤后重新核对', async () => {
  const criteria = '凭证看不清编号、缺编号或编号与工单登记不一致时均退回';
  const revision = record('REV-017-2');
  const adjusted = records.map(item => item.id === revision.id
    ? { ...item, data: { ...item.data, acceptanceCriteria: criteria } } : item);
  const args = { records: adjusted, user, contextId: revision.id, canRead: () => true, canWrite: () => true };
  const draft = await generateTestDesign(args, { run: async ({ input }) => {
    assert.deepEqual(input.scenarios.map(scenario => scenario.quote), ['凭证看不清编号', '缺编号', '编号与工单登记不一致时均退回']);
    return { value: { cases: [{
      title: '检查补件退回', quote: criteria, steps: '上传模糊凭证\n上传无编号凭证', expected: '显示退回原因',
      coverage: [
        { scenarioId: 1, step: '上传模糊凭证', expected: '显示退回原因' },
        { scenarioId: 2, step: '上传无编号凭证', expected: '显示退回原因' },
        { scenarioId: 3, step: '上传其他设备的凭证', expected: '显示退回原因' },
      ],
    }] } };
  } });
  const { scenarios, cases: [draftCase] } = draft.testDesign;
  assert.deepEqual(draftCase.coverage.map(entry => entry.scenarioId), [1, 2]);
  assert.match(render(AssistantMessage, { message: draft, records: adjusted, proposalHandlers: {} }), /编号与工单登记不一致时均退回<\/p><div><span class="badge amber">待补/u);
  const revised = { ...draftCase, steps: '上传模糊凭证' };
  assert.deepEqual(verifiedCaseEvidence(draftCase.coverage, revised.steps, revised.expected, scenarios).map(entry => entry.scenarioId), [1]);
  const supplement = { id: 'scenario-3', title: '凭证编号不匹配', steps: '工单 SB-001 上传带 SB-002 的凭证', expected: '显示退回原因，实际关单日仍为空' };
  const saved = prepareTestDesign(args, draft.testDesign, [revised, supplement]);
  assert.deepEqual(saved.cases.flatMap(item => item.coverage.map(entry => entry.scenarioId)), [1, 3]);
  assert.match(saved.operations[1].data.description, /编号与工单登记不一致时均退回[\s\S]*工单 SB-001 上传带 SB-002 的凭证/u);
  assert.deepEqual(prepareTestDesign(args, draft.testDesign, [supplement]).cases.map(item => item.quote), [scenarios[2].quote]);
  assert.throws(() => prepareTestDesign(args, draft.testDesign, [{ ...supplement, id: 'scenario-4' }]), { status: 400 });
});

test('测试设计只用原草稿的操作整行和预期片段修复摘录', async () => {
  const acceptanceCriteria = '离线登记温区时显示待同步；恢复联网后只提交一次。';
  const revision = record('REV-017-2');
  const adjusted = records.map(row => row.id === revision.id ? { ...row, data: { ...row.data, acceptanceCriteria } } : row);
  const args = { records: adjusted, user, contextId: revision.id, canRead: () => true, canWrite: () => true };
  const cases = [
    { title: '离线登记温区', quote: '离线登记温区时显示待同步', steps: '关闭终端网络。\n登记温区。',
      expected: '温区登记记录保存成功并显示待同步，待联网后再提交同步。',
      coverage: [{ scenarioId: 1, step: '登记温区。', expected: '温区登记记录保存成功并显示待同步和待联网后再提交同步。' }] },
    { title: '联网后单次提交', quote: '恢复联网后只提交一次', steps: '恢复网络连接。\n查看提交记录。',
      expected: '待同步温区登记自动同步成功，且提交次数仅一次。',
      coverage: [{ scenarioId: 2, step: '检查后台是否收到登记。', expected: '提交次数仅一次。' }] },
    { title: '联网后核对界面', quote: '恢复联网后只提交一次', steps: '恢复终端网络。\n核对登记状态。',
      expected: '后台只收到一次提交。',
      coverage: [{ scenarioId: 2, step: '核对后台结果。', expected: '后台只收到一次提交' }] },
  ];
  let repairs = 0;
  const draft = await generateTestDesign(args, { run: async ({ assistantId, input }) => {
    if (assistantId === 'test-design') return { value: { cases } };
    assert.equal(assistantId, 'test-design-coverage');
    assert.deepEqual(input.map(item => item.expected), cases.map(item => item.expected));
    assert.equal(input[0].verifiedStep, '登记温区。');
    assert.equal(input[1].verifiedExpected, '提交次数仅一次。');
    assert.deepEqual(input[1].steps, [{ line: 1, text: '恢复网络连接。' }, { line: 2, text: '查看提交记录。' }]);
    repairs++;
    return { value: { quotes: [
      { index: 0, stepLine: 1, expected: '显示待同步，待联网后再提交同步。' },
      { index: 1, stepLine: 2, expected: '替换已经核对的预期' },
      { index: 2, stepLine: 0, expected: cases[2].expected },
      { index: 2, stepLine: 99, expected: cases[2].expected },
    ] } };
  } });
  assert.equal(repairs, 1);
  assert.deepEqual(draft.testDesign.cases.map(item => item.expected), cases.map(item => item.expected));
  assert.deepEqual(draft.testDesign.cases[0].coverage, [{ scenarioId: 1, step: '登记温区。', expected: '显示待同步，待联网后再提交同步。' }]);
  assert.deepEqual(draft.testDesign.cases[1].coverage, [{ scenarioId: 2, step: '查看提交记录。', expected: '提交次数仅一次。' }]);
  assert.deepEqual(draft.testDesign.cases[2].coverage, []);
});

test('巡检整改保留发现和原证据，项目经理可编辑要求、复验事项后安排任务', async () => {
  const inspection = records.find(item => item.type === 'Inspection');
  const source = runAction(records, inspection.id, 'inspection.finish', {
    finding: '部署回执缺签收信息', affectedId: 'PRJ-A', evidence: '原回执没有签收日期及签收人。',
  }, user);
  const finding = source.records.find(item => item.id === source.details.findingId);
  const result = await reviewInspectionRectification({ records: source.records, user, contextId: finding.id, canRead: () => true, canWrite: () => true }, {
    run: async () => ({ value: { title: '补齐签收回执', requirements: '补录签收人及日期。', verification: '复验时打开回执核对两项信息。' } }),
  });
  assert.equal(prepareAssistantRequest(capability('inspection.rectify'), finding.id, '', {}, source.records, catalog).message, '拟订整改与复验');
  const opened = [];
  const open = id => opened.push(id);
  const props = { message: result, records: source.records, open, proposalHandlers: {} };
  const html = render(AssistantMessage, props);
  for (const text of ['巡检发现与依据', '原巡检证据', '原回执没有签收日期及签收人。', '整改任务名称',
    '整改要求', '复验事项', '承接项目', '整改负责人', '完成期限', '确认并安排整改']) assert.ok(html.includes(text), text);
  assert.match(html, /type="submit" form="rectify-/u);
  const tree = AssistantMessage({ ...props, catalog, user });
  const evidence = find(tree, node => node.props?.rectification === result.inspectionRectification);
  const evidenceRecord = result.inspectionRectification.evidence[0];
  find(evidence.type(evidence.props), node => node.type === 'button' && node.props.children[0] === evidenceRecord.title).props.onClick();
  assert.deepEqual(opened, [evidenceRecord.id]);
  const saved = { ...result.proposal, status: 'applied', recordIds: ['TASK-032'] };
  assert.match(render(AssistantProposal, { proposal: saved }), /查看整改任务/u);
  assert.doesNotMatch(render(AssistantMessage, { ...props, canStartRectification: false }), /data-confirm-proposal|data-cancel-proposal/u);
  assert.match(render(AssistantMessage, { ...props, canStartRectification: false, message: { ...result, proposal: saved } }), /查看整改任务/u);
});

test('编排项目任务保留数字版本号并移除明确列表编号', () => {
  const projectTasks = assistantCapabilities(user, catalog).find(item => item.id === 'project.tasks');
  const fields = { taskTitles: '2.4 版本联调\n3.4 版本联调\n1. 核对 4.2.1 交付\n2、留存记录' };
  assert.equal(prepareAssistantRequest(projectTasks, 'PRJ-A', '整理版本联调任务', fields, records, catalog).fields.taskTitles, fields.taskTitles);
  const { proposal } = reply('project.tasks', 'PRJ-A', '整理版本联调任务', fields);
  assert.deepEqual(proposal.operations.map(item => item.data.nameZh), [
    '2.4 版本联调', '3.4 版本联调', '核对 4.2.1 交付', '留存记录',
  ]);
});
