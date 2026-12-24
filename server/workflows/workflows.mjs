import { catalog, isA } from '../ontology/catalog.mjs';
import { releaseSignature } from './release-signature.mjs';
import { nextCalendarDate, shanghaiDate as today, validCalendarDate } from '../../shared/time/time.mjs';
import { testCaseDescriptionForRevision } from '../quality/test-design.mjs';
import { isRegisteredRecordSource } from '../records/provenance.ts';
import { knowledgeReadGrant } from '../knowledge/knowledge-access.ts';
import { resourceReservationCheck } from '../organization/resource-scheduling.ts';
import { isApplicationFollowUp } from '../applications/application-preparation.ts';
import { managementRoles } from '../../shared/organization/account-roles.mjs';
import { isSignedPrice, signedPriceScope } from '../sales/signed-price.ts';
import { amountInCents, decimalNumber, decimalProduct, decimalSum, quoteLineAmount, quoteNumber } from '../finance/money.ts';
import { valueCalculationOutputs, valueCalculationSources } from '../../shared/finance/value-calculation.ts';
import { testRequestMaterials, testRequestProgress } from '../../shared/quality/test-request.ts';
import { directorCanReviewPersonnel, isSensitivePersonnelRecord } from '../organization/organization-access.ts';
import { effortHours, isExpectedAttendance } from '../wence/wence-metrics.ts';

const manage = managementRoles;
const work = ['admin', ...managementRoles, 'member'];
const f = (key, label, type = 'text', extra = {}) => ({ key, label, type, required: true, ...extra });
const ref = (key, label, targetType, extra = {}) => f(key, label, 'reference', { targetType, ...extra });
const note = f('evidence', '办理说明与证据', 'textarea');
const approval = f('reason', '审批意见', 'textarea');
const options = (key, label, values) => f(key, label, 'select', { options: values });
const definitions = [];
const handlers = new Map();
function define(id, label, types, from, to, fields, rules, handler, roles = manage, description = '') {
  definitions.push({ id, label, types: types.split(','), roles, from: from ? from.split('|') : [], to, fields, rules: rules.split(',').filter(Boolean), description: description || label });
  handlers.set(id, handler);
}
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const has = (record, key, id) => list(record?.data[key]).includes(id);
const name = record => record?.data.nameZh || record?.id || '';
const assert = (condition, message) => { if (!condition) throw Object.assign(new Error(message), { status: 422 }); };
const inboxIndexes = new WeakMap();
const active = records => records.filter(record => !record.archived);
function get(records, id) {
  if (id == null) return undefined;
  const index = inboxIndexes.get(records);
  return index ? index.byId.get(id) : records.find(record => record.id === id && !record.archived);
}
function typed(records, type) {
  const index = inboxIndexes.get(records);
  if (!index) return active(records).filter(record => isA(record.type, type));
  if (!index.byType.has(type)) index.byType.set(type, index.active.filter(record => isA(record.type, type)));
  return index.byType.get(type);
}
const hasEvidence = (record, records) => [...list(record.data.supportedBy), ...list(record.data.sourcedFrom)]
  .some(id => !isRegisteredRecordSource(records.find(item => item.id === id)));
const status = (record, records) => name(get(records, record?.data.currentStatus)) || '草稿';
const done = (record, records) => ['已完成', '已关闭', '已验收', '已确认', '已结项', '已通过', '通过'].includes(status(record, records));
const now = () => new Date().toISOString();
const latest = records => records.at(-1);
const properties = type => catalog.schema.$defs[type]?.properties || {};
const number = (value, label, minimum = 0) => {
  assert(value !== '' && value != null && Number.isFinite(Number(value)) && Number(value) >= minimum, `${label}必须为有效数字，且不小于${minimum}`);
  return Number(value);
};
function settlementCents(amount, label) {
  const cents = amountInCents(amount);
  assert(cents > 0n && Number(cents) / 100 === amount, `${label}须为正数，最多保留两位小数`);
  return cents;
}
function add(records, type, label, fields = {}) {
  if (!catalog.classes[type]) throw new Error(`本体中不存在类型：${type}`);
  let index = records.length + 1;
  let id = `WF-${type}-${String(index).padStart(5, '0')}`;
  while (records.some(record => record.id === id)) id = `WF-${type}-${String(++index).padStart(5, '0')}`;
  const data = { entityId: id, nameZh: label };
  const schema = properties(type);
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    if (!schema[key]) throw new Error(`${type}不支持本体字段${key}`);
    data[key] = list(schema[key].type).includes('array') ? list(value) : Array.isArray(value) ? value[0] : value;
  }
  const record = { id, type, data, version: 1, archived: false, frozen: false, createdAt: now(), updatedAt: now() };
  records.push(record);
  return record;
}
function requireRecord(records, id, type, label = '关联对象') {
  const record = list(id).map(value => get(records, value)).find(value => value && (!type || isA(value.type, type)));
  assert(record && (!type || isA(record.type, type)), `${label}不存在或类型不匹配`);
  return record;
}
function concept(records, label) {
  return typed(records, 'ControlledConcept').find(record => name(record) === label) || add(records, 'ControlledConcept', label);
}
function transition(records, record, label, user, evidence = []) {
  if (!label || label === '保持当前状态') return;
  const previous = status(record, records);
  const value = concept(records, label);
  const recordedAt = now();
  const businessDay = today(recordedAt);
  record.data.currentStatus = value.id;
  record.updatedAt = recordedAt;
  const history = typed(records, 'StateRecord').filter(item => item.data.stateOf === record.id && item.data.stateDimension === '业务办理' && !item.data.effectiveTo);
  // 助手办理使用浅拷贝，结束旧状态时替换记录以保留办理前的值。
  for (const item of history) {
    records[records.indexOf(item)] = { ...item, data: { ...item.data, effectiveTo: businessDay } };
  }
  add(records, 'StateRecord', `${name(record)}：${previous} → ${label}`, {
    stateOf: record.id, stateValue: value.id, stateDimension: '业务办理', originalStateText: previous,
    effectiveFrom: businessDay, recordedAt, supportedBy: evidence.filter(id => { const item = get(records, id); return item && (isA(item.type, 'InformationObject') || isA(item.type, 'Resource')); }), aboutEntity: evidence, ownedBy: get(records, user.personId)?.id,
  });
}
function documentEvidence(records, label, text, about = []) {
  assert(typeof text === 'string' && text.trim(), '请填写可核对的办理说明与证据');
  const document = add(records, 'Document', label, { aboutEntity: about });
  const version = add(records, 'DocumentVersion', `${label} · 1.0`, { documentVersionOf: document.id, versionLabel: '1.0', description: text.trim(), aboutEntity: about });
  version.frozen = true;
  return version;
}
function decision(records, record, kind, user, reason, evidence = [], result = 'Approved') {
  assert(typeof reason === 'string' && reason.trim(), '请填写审批意见');
  const conclusion = add(records, 'Decision', `${kind}：${name(record)}`, {
    decisionAbout: record.id, decisionReason: reason.trim(), resultCode: result, recordBasis: kind,
    supportedBy: evidence, recordedAt: now(), ownedBy: get(records, user.personId)?.id,
  });
  const activity = add(records, kind.includes('评审') ? 'Review' : 'Approval', `${kind}记录`, {
    reviews: record.id, hasDecision: conclusion.id, participatedBy: get(records, user.personId)?.id, actualEnd: today(),
  });
  conclusion.frozen = true;
  activity.frozen = true;
  return conclusion;
}
function saveEvidence(context, label = context.action.label) {
  const evidence = documentEvidence(context.records, label, context.input.evidence || context.input.reason, [context.record.id]);
  context.record.data.supportedBy = [...list(context.record.data.supportedBy), evidence.id];
  return evidence;
}
function dateRange(start, end) {
  assert(validCalendarDate(start) && validCalendarDate(end) && start < end, '起止日期须有效，结束日期必须晚于开始日期（结束边界不含当日）');
}
function overlaps(a, b) { return a.effectiveFrom < b.effectiveTo && b.effectiveFrom < a.effectiveTo; }
function revisions(records, requirement) {
  return typed(records, 'RequirementRevision').filter(record => record.data.revisionOfRequirement === requirement.id);
}
function currentRevision(records, requirement) {
  return latest(revisions(records, requirement).filter(record => !['草稿', '待评审', '已驳回', '已取消'].includes(status(record, records)))) || latest(revisions(records, requirement));
}
function resultsFor(records, testCase, plan, version) {
  return typed(records, 'TestResult').filter(result => {
    const execution = get(records, result.data.resultOfExecution);
    return result.frozen && execution?.frozen && has(execution, 'produces', result.id) && result.data.resultForCase === testCase.id && execution.data.actualEnd && execution.data.executionPlan === plan.id
      && has(execution, 'executesCase', testCase.id) && has(execution, 'targetsVersion', version.id)
      && list(plan.data.plannedEnvironment).includes(execution.data.testedIn);
  });
}
function releasePlan(records, version, plan, required, issues) {
  const missing = (code, label, sources, subject) => issues.push({ code, label, sources: [...sources, plan], subject, plan });
  const cases = list(plan.data.planCase).map(id => get(records, id)).filter(Boolean);
  if (!cases.length) missing('cases', '缺少计划用例', []);
  if (!list(plan.data.plannedEnvironment).length) missing('environment', '缺少计划环境', []);
  const tests = [];
  const evidence = [];
  for (const testCase of cases) {
    const result = latest(resultsFor(records, testCase, plan, version));
    const execution = result && get(records, result.data.resultOfExecution);
    const passed = !!result && String(result.data.resultCode).toLowerCase() === 'pass';
    if (!passed) missing('testResult', result ? '未通过' : '缺少有效测试证据', [testCase, result, execution], testCase);
    else evidence.push(result.id);
    for (const revision of required.filter(item => has(testCase, 'coversRequirement', item.id))) {
      tests.push({ plan, revision, testCase, result, execution, passed });
    }
  }
  const reports = typed(records, 'DocumentVersion').filter(item => item.data.reportPlan === plan.id);
  const report = latest(reports.filter(item => {
    const cutoff = Date.parse(item.data.reportCutoff);
    return item.frozen && Number.isFinite(cutoff) && evidence.length
      && list(item.data.reportEvidence).length === evidence.length
      && evidence.every(id => {
        const recordedAt = get(records, id).data.recordedAt;
        return has(item, 'reportEvidence', id) && (!recordedAt || Date.parse(recordedAt) <= cutoff);
      });
  }));
  return { plan, cases, report, reports, tests, evidence };
}
function releaseContext(records, version) {
  const baselines = typed(records, 'Baseline').filter(item => has(item, 'baselineFor', version.id));
  const baseline = latest(baselines.filter(item => item.frozen));
  const plans = typed(records, 'TestPlan').filter(item => has(item, 'targetsVersion', version.id));
  const selected = baseline ? plans.filter(item => has(baseline, 'baselineContains', item.id)) : plans.slice(-1);
  const required = baseline ? list(baseline.data.baselineContains).map(id => get(records, id)).filter(item => item && isA(item.type, 'RequirementRevision')) : typed(records, 'RequirementRevision').filter(item => has(item, 'targetsVersion', version.id) && !['草稿', '待评审'].includes(status(item, records)));
  const issues = [];
  const missing = (code, label, sources, subject) => issues.push({ code, label, sources, subject });
  if (!baseline) missing('baseline', '缺少冻结基线', baselines);
  if (!selected.length) missing('plan', '缺少适用测试计划', [baseline, ...plans]);
  if (!required.length) missing('revisions', '缺少需求修订范围', [baseline, ...selected]);
  // 每份入基线的计划独立核对执行与报告，需求修订按全部计划合并检查覆盖。
  const groups = selected.map(plan => releasePlan(records, version, plan, required, issues));
  const tests = groups.flatMap(group => group.tests);
  for (const revision of required) {
    if (!tests.some(test => test.revision.id === revision.id)) missing('coverage', '缺少覆盖用例', [revision, ...selected], revision);
  }
  const defects = typed(records, 'Defect').filter(item => (has(item, 'blocks', version.id) || has(item, 'affects', version.id)) && !done(item, records));
  if (defects.length) missing('defects', `${defects.length}个阻塞缺陷未关闭`, defects);
  const pending = typed(records, 'ChangeRequest').filter(item => status(item, records) === '待审批' && list(item.data.affects).some(id => [version.id, ...required.map(rev => rev.id), ...required.map(rev => rev.data.revisionOfRequirement)].includes(id)));
  if (pending.length) missing('changes', '存在待审批变更', pending);
  for (const { plan, report, reports } of groups) {
    if (!report) issues.push({ code: 'report', label: '缺少与当前计划及有效证据一致的冻结测试报告', sources: [...reports, plan], plan });
  }
  const evidence = [...new Set(groups.flatMap(group => group.evidence))];
  // 单计划沿用原序列化顺序，历史评审不因部署失效。
  const signedData = key => groups.length > 1 ? groups.map(group => group[key]?.data) : groups[0]?.[key]?.data;
  return { baseline, groups, required, tests, defects, pending, issues, evidence,
    missing: groups.length > 1 ? [...new Set(issues.map(({ label }) => label))]
      : issues.map(({ subject, label }) => `${subject ? name(subject) : ''}${label}`),
    signature: releaseSignature(JSON.stringify({ baseline: baseline?.data, plan: signedData('plan'), report: signedData('report'),
      revisions: required.map(item => item.data), cases: groups.flatMap(group => group.cases.map(item => item.data)),
      evidence: [...evidence].sort().map(id => get(records, id).data) })) };
}
function readiness(records, version) {
  const context = releaseContext(records, version);
  assert(!context.missing.length, `尚不具备条件：${context.missing.join('；')}`);
  return context;
}
function decisionActivity(records, decisionId) {
  return latest(active(records).filter(activity => ['Review', 'Approval'].includes(activity.type) && activity.frozen && has(activity, 'hasDecision', decisionId)));
}
function approved(records, target, kind) {
  return latest(typed(records, 'Decision').filter(item => item.frozen && has(item, 'decisionAbout', target.id) && item.data.recordBasis === kind && item.data.resultCode === 'Approved' && decisionActivity(records, item.id)));
}
function approvedById(records, decisionId, target, kind) {
  const item = get(records, decisionId);
  return item?.frozen && has(item, 'decisionAbout', target.id) && item.data.recordBasis === kind && item.data.resultCode === 'Approved'
    && !!decisionActivity(records, item.id);
}
const matchesReleaseSignature = (decision, context) => decision?.data.description === context.signature;

export function versionReleaseCheck(version, records, user, canRead, canWrite) {
  const live = records.filter(record => !record.deleted);
  const context = releaseContext(live, version);
  const ready = !context.missing.length;
  const references = new Map();
  const readable = record => record && canRead(user, record, records);
  const show = (record, fields = {}) => {
    if (!readable(record)) return null;
    references.set(record.id, { id: record.id, name: name(record), type: record.type });
    const recordedStatus = name(get(live, record.data.currentStatus));
    return { id: record.id, title: name(record), status: recordedStatus || (record.frozen ? '已冻结' : ''), ...fields };
  };
  const sourcesOf = sources => {
    const ids = [...new Set(sources.map(record => show(record)?.id).filter(Boolean))];
    return ids.length ? ids : [version.id];
  };
  const decisionStatus = decision => {
    const activity = decision && decisionActivity(live, decision.id);
    return { decision: show(decision), activity: show(activity), applicable: ready && matchesReleaseSignature(decision, context) };
  };
  const reviewDecision = approved(live, version, '发布评审'), approvalDecision = approved(live, version, '发布批准');
  const review = decisionStatus(reviewDecision), approval = decisionStatus(approvalDecision);
  const multiple = context.groups.length > 1;
  const visiblePlans = context.groups.filter(group => readable(group.plan));
  const issues = context.issues.filter(item => !item.plan || readable(item.plan)).map(({ code, label, sources, subject, plan }) => ({
    code, label: `${multiple && plan ? name(plan) + ' · ' : ''}${readable(subject) ? name(subject) : ''}${label}`, sourceIds: sourcesOf(sources),
  }));
  if (issues.length < context.issues.length) issues.push({ code: 'plan', label: '另有测试计划的验证材料未齐备', sourceIds: [version.id] });
  const mayOperate = canWrite(user, version, records);
  const actions = getActions(version, live, user).map(({ id, label, applicable, enabled, reason }) => ({
    id, label, applicable: mayOperate && applicable, enabled: mayOperate && enabled,
    reason: !mayOperate ? '无此对象的办理权限' : (applicable && !enabled && !ready ? issues.map(issue => issue.label).join('；') : reason),
  }));
  const blockedAction = ready && actions.find(action => action.applicable && !action.enabled);
  if (blockedAction) {
    const state = blockedAction.id === 'version.approve' ? review : approval;
    issues.push({ code: blockedAction.id, label: blockedAction.reason, sourceIds: [state.decision?.id, state.activity?.id, version.id].filter(Boolean) });
  }
  const versionRelease = {
    version: show(version, { versionLabel: version.data.versionLabel || '' }), ready,
    checks: { baseline: !!context.baseline, plan: context.groups.length > 0,
      report: context.groups.length > 0 && context.groups.every(group => group.report),
      revisions: context.required.length > 0, tests: context.tests.length > 0, defects: context.defects.length > 0,
      changes: context.pending.length > 0, review: !!reviewDecision, approval: !!approvalDecision },
    baseline: show(context.baseline), revisions: context.required.filter(readable).map(record => show(record, { versionLabel: record.data.versionLabel || '' })),
    ...(multiple ? { plans: visiblePlans.map(({ plan, report }) => ({ plan: show(plan), report: show(report), hasReport: !!report })) }
      : { plan: show(visiblePlans[0]?.plan), report: show(visiblePlans[0]?.report) }),
    tests: visiblePlans.flatMap(group => group.tests).filter(({ revision, testCase }) => readable(revision) && readable(testCase))
      .map(({ plan, revision, testCase, result, execution, passed }) => ({
        ...(multiple && { planId: plan.id }), revisionId: revision.id, case: show(testCase),
        result: show(result, { resultCode: result?.data.resultCode || '' }), execution: show(execution), passed,
      })),
    defects: context.defects.map(item => show(item)).filter(Boolean), changes: context.pending.map(item => show(item)).filter(Boolean),
    review, approval, issues, actions,
  };
  return { versionRelease, references: [...references.values()] };
}
function signedDecision(context, kind) {
  const ready = readiness(context.records, context.record);
  const result = decision(context.records, context.record, kind, context.user, context.input.reason,
    [ready.baseline.id, ...ready.groups.map(group => group.report.id), ...ready.evidence]);
  result.data.description = ready.signature;
  return ready;
}
function pendingRelease(records, version) {
  const state = latest(typed(records, 'StateRecord').filter(item => item.data.stateOf === version.id
    && item.data.stateDimension === '业务办理' && !item.data.effectiveTo && item.data.stateValue === version.data.currentStatus));
  return list(state?.data.aboutEntity).map(id => get(records, id))
    .find(item => item?.type === 'Release' && has(item, 'targetsVersion', version.id) && status(item, records) === '待核实');
}

const releaseStatus = { 成功: '已发布', 失败: '发布失败', 待核实: '结果待核实' };
function simpleApproval(context) {
  const evidence = saveEvidence(context);
  decision(context.records, context.record, context.action.label, context.user, context.input.reason || context.input.evidence, [evidence.id]);
}
function checkLicense(records, license, targetId) {
  const validity = typed(records, 'StateRecord').filter(item => item.data.stateOf === license.id && item.data.stateDimension === '许可有效性');
  const businessDay = today();
  assert(status(license, records) === '已生效' && validity.some(item => item.data.effectiveFrom <= businessDay && item.data.effectiveTo > businessDay), '许可尚未核对生效或不在有效期间');
  if (targetId) assert(has(license, 'aboutEntity', targetId), '许可范围未包含所选产品版本');
}

define('requirement.revise', '建立需求初始修订', 'Requirement', '草稿|待完善', '草稿', [f('acceptanceCriteria', '验收条件', 'textarea'), ref('versionId', '拟纳入产品版本', 'ProductVersion'), note], 'R01,R03', context => {
  requireRecord(context.records, context.input.versionId, 'ProductVersion');
  const evidence = saveEvidence(context, '需求来源与验收依据');
  const revision = add(context.records, 'RequirementRevision', `${name(context.record)} · R1`, { revisionOfRequirement: context.record.id, acceptanceCriteria: context.input.acceptanceCriteria, targetsVersion: context.input.versionId, versionLabel: 'R1', supportedBy: evidence.id, ownedBy: context.record.data.ownedBy });
  transition(context.records, revision, '草稿', context.user); context.details = { revisionId: revision.id };
}, work);

define('requirement.submit', '提交需求评审', 'Requirement,RequirementRevision', '草稿|已驳回|待完善', '待评审', [note], 'R01,R17', context => {
  const revision = context.record.type === 'RequirementRevision' ? context.record : currentRevision(context.records, context.record);
  assert(revision?.data.acceptanceCriteria?.trim(), '请先建立具有明确验收条件的需求修订');
  assert(!revision.frozen, '已确认修订不能重新送审，请建立正式变更');
  const evidence = saveEvidence(context);
  if (revision.id !== context.record.id) {
    revision.data.supportedBy = [...list(revision.data.supportedBy), evidence.id];
    transition(context.records, revision, '待评审', context.user, [evidence.id]);
  }
}, work);
define('requirement.approve', '批准需求修订', 'RequirementRevision', '待评审|草稿', '已批准', [approval], 'R01,R17', context => {
  assert(context.record.data.acceptanceCriteria?.trim(), '验收条件不能为空');
  assert(hasEvidence(context.record, context.records), '请先补充需求来源或评审证据');
  simpleApproval(context); context.record.frozen = true;
  const requirement = requireRecord(context.records, context.record.data.revisionOfRequirement, 'Requirement');
  transition(context.records, requirement, '已批准', context.user, [context.record.id]);
});
define('requirement.plan', '纳入产品版本', 'Requirement', '已批准|已纳入版本', '已纳入版本', [ref('versionId', '目标产品版本', 'ProductVersion'), approval], 'R01,R03', context => {
  const version = requireRecord(context.records, context.input.versionId, 'ProductVersion');
  assert(!['已发布', '停止维护'].includes(status(version, context.records)), '已发布或停止维护版本不能扩大需求范围');
  const revision = currentRevision(context.records, context.record);
  assert(revision && ['已批准', '已纳入版本'].includes(status(revision, context.records)), '请先批准需求修订');
  context.record.data.targetsVersion = [...new Set([...list(context.record.data.targetsVersion), version.id])];
  if (!has(revision, 'targetsVersion', version.id)) {
    assert(!revision.frozen, '修订已冻结且未指定该版本，请通过变更生成新修订后安排版本');
    revision.data.targetsVersion = [...list(revision.data.targetsVersion), version.id];
  }
  simpleApproval(context);
});
define('requirement.accept', '确认需求验收', 'Requirement', '已纳入版本|待验收|已批准', '已验收', [ref('versionId', '验收版本', 'ProductVersion'), approval], 'R02,R03,R17', context => {
  const version = requireRecord(context.records, context.input.versionId, 'ProductVersion');
  const revision = currentRevision(context.records, context.record);
  assert(revision && has(revision, 'targetsVersion', version.id), '需求修订与验收版本不匹配');
  const ready = readiness(context.records, version);
  assert(ready.required.some(item => item.id === revision.id), '当前基线未包含该需求修订');
  decision(context.records, context.record, '需求验收', context.user, context.input.reason, [revision.id, ...ready.evidence]);
});
define('requirement.change', '申请需求变更', 'Requirement', '已批准|已纳入版本|已验收', '保持当前状态', [f('acceptanceCriteria', '新的验收条件', 'textarea'), f('reason', '变更原因', 'textarea')], 'R01,R03', context => {
  const old = currentRevision(context.records, context.record);
  assert(old, '当前需求尚无可变更的修订');
  assert(context.input.acceptanceCriteria.trim() !== old.data.acceptanceCriteria, '验收条件没有变化');
  assert(!typed(context.records, 'ChangeRequest').some(item => has(item, 'affects', context.record.id) && status(item, context.records) === '待审批'), '该需求已有待审批变更');
  const history = revisions(context.records, context.record);
  const serials = history.flatMap(item => [item.data.versionLabel, item.data.revisionId])
    .map(label => Number(/^r?(\d+)$/iu.exec(label ?? '')?.[1])).filter(Number.isSafeInteger);
  const revisionId = String(Math.max(history.length, ...serials) + 1);
  const revision = add(context.records, 'RequirementRevision', `${name(context.record)} · 候选修订`, {
    revisionOfRequirement: context.record.id, description: old.data.description, acceptanceCriteria: context.input.acceptanceCriteria,
    targetsVersion: old.data.targetsVersion, supersedes: old.id, versionLabel: `R${revisionId}`, revisionId,
  });
  const impact = active(context.records).filter(item => Object.values(item.data).some(value => list(value).includes(old.id) || list(value).includes(context.record.id))).map(item => item.id);
  const change = add(context.records, 'ChangeRequest', `${name(context.record)} · 变更申请`, { affects: [...new Set([context.record.id, old.id, ...list(old.data.targetsVersion), ...impact])], aboutEntity: revision.id, description: context.input.reason });
  transition(context.records, revision, '草稿', context.user);
  transition(context.records, change, '待审批', context.user);
  context.details = { createdId: change.id, impact: change.data.affects };
}, work);
define('change.approve', '批准变更并重建验证范围', 'ChangeRequest', '待审批', '已批准', [approval], 'R01,R03,R17', context => {
  const revision = list(context.record.data.aboutEntity).map(id => get(context.records, id)).find(item => item?.type === 'RequirementRevision');
  assert(revision, '缺少拟生效的需求修订');
  const oldId = list(revision.data.supersedes)[0];
  const replacedCases = new Map();
  for (const testCase of [...typed(context.records, 'TestCase')].filter(item => has(item, 'coversRequirement', oldId))) {
    const description = testCaseDescriptionForRevision(testCase.data.description, revision.data.acceptanceCriteria);
    const replacement = add(context.records, 'TestCase', `${name(testCase)} · 变更后`, { ...testCase.data, entityId: undefined, description, coversRequirement: list(testCase.data.coversRequirement).map(id => id === oldId ? revision.id : id), supersedes: testCase.id, testCaseKey: `${testCase.data.testCaseKey}-${revision.id}`, versionLabel: revision.data.versionLabel });
    replacedCases.set(testCase.id, replacement.id);
  }
  const newPlans = new Map();
  for (const plan of [...typed(context.records, 'TestPlan')].filter(item => has(item, 'planRequirement', oldId))) {
    const replacement = add(context.records, 'TestPlan', `${name(plan)} · 变更后`, { ...plan.data, entityId: undefined, planRequirement: list(plan.data.planRequirement).map(id => id === oldId ? revision.id : id), planCase: list(plan.data.planCase).map(id => replacedCases.get(id) || id), supersedes: plan.id, versionLabel: revision.data.versionLabel });
    newPlans.set(plan.id, replacement.id);
  }
  for (const base of [...typed(context.records, 'Baseline')].filter(item => item.frozen && has(item, 'baselineContains', oldId))) {
    const replacement = add(context.records, 'Baseline', `${name(base)} · 变更后`, { baselineFor: base.data.baselineFor, baselineContains: list(base.data.baselineContains).map(id => id === oldId ? revision.id : newPlans.get(id) || id), supersedes: base.id, versionLabel: revision.data.versionLabel });
    replacement.frozen = true;
    for (const id of replacement.data.baselineContains) {
      const item = requireRecord(context.records, id); item.frozen = true;
      if (item.type === 'TestPlan') for (const caseId of list(item.data.planCase)) requireRecord(context.records, caseId, 'TestCase').frozen = true;
    }
  }
  revision.frozen = true;
  transition(context.records, revision, '已批准', context.user);
  const requirement = requireRecord(context.records, revision.data.revisionOfRequirement, 'Requirement');
  transition(context.records, requirement, '已纳入版本', context.user, [revision.id]);
  for (const versionId of list(revision.data.targetsVersion)) transition(context.records, requireRecord(context.records, versionId, 'ProductVersion'), '验证中', context.user, [revision.id]);
  simpleApproval(context);
  context.details = { revisionId: revision.id, newCases: [...replacedCases.values()], newPlans: [...newPlans.values()] };
});
define('change.reject', '驳回变更申请', 'ChangeRequest', '待审批', '已驳回', [approval], 'R03,R17', context => { decision(context.records, context.record, '变更审批', context.user, context.input.reason, [], 'Rejected'); });

define('project.submit', '提交项目立项', 'Project,POCProject', '草稿', '待立项', [note], 'R17', context => { assert(context.record.data.ownedBy, '请先指定项目负责人'); saveEvidence(context); }, work);
define('project.approve', '批准立项', 'Project,POCProject', '待立项', '执行中', [approval], 'R17', simpleApproval);
function projectCloseIssues(project, records) {
  const tasks = typed(records, 'Task').filter(item => item.data.taskInProject === project.id);
  const deliverables = typed(records, 'Deliverable').filter(item => has(item, 'deliverableOf', project.id));
  const pendingTasks = tasks.filter(item => !done(item, records));
  const pendingDeliverables = deliverables.filter(item => status(item, records) !== '已验收');
  const issues = [];
  if (!tasks.length || pendingTasks.length) issues.push({
    label: tasks.length ? '项目仍有未完成任务' : '项目尚无执行任务', recordIds: pendingTasks.map(item => item.id),
  });
  if (!deliverables.length || pendingDeliverables.length) issues.push({
    label: deliverables.length ? '项目必交成果尚未全部验收' : '项目尚未登记必交成果', recordIds: pendingDeliverables.map(item => item.id),
  });
  return issues;
}
define('project.close', '确认项目结项', 'Project,POCProject', '执行中|暂停', '已结项', [approval], 'R17', context => {
  simpleApproval(context); context.record.data.actualEnd = today();
});
define('task.start', '开始任务', 'Task', '草稿|待处理|已安排|待返工|已阻塞|受阻', '进行中', [], '', context => {
  assert(context.record.data.ownedBy, '任务尚未指定负责人');
  assert(list(context.record.data.dependsOn).every(id => done(get(context.records, id), context.records)), '前置任务尚未完成');
  context.record.data.actualStart = today(); delete context.record.data.actualEnd;
}, work);
define('task.complete', '提交任务成果验收', 'Task', '进行中|待处理|待返工', '待验收', [note], 'R03,R14', context => {
  const evidence = saveEvidence(context);
  context.record.data.produces = [...list(context.record.data.produces), evidence.id];
  context.details = { explanation: '任务成果已提交，等待负责人验收。' };
}, work);
define('task.accept', '确认任务成果验收', 'Task', '待验收', '已完成', [approval], 'R17', context => {
  assert(list(context.record.data.produces).length, '任务尚无可验收成果');
  for (const id of list(context.record.data.produces)) {
    const item = requireRecord(context.records, id);
    if (['DocumentVersion', 'SourceCodeArtifact', 'DatasetVersion', 'Deliverable'].includes(item.type)) item.frozen = true;
  }
  simpleApproval(context); context.record.data.actualEnd = today();
});
define('task.return', '退回任务成果返工', 'Task', '待验收', '待返工', [approval], 'R17', context => {
  decision(context.records, context.record, '任务成果验收', context.user, context.input.reason, [], 'Rejected'); delete context.record.data.actualEnd;
});
define('task.block', '登记阻塞', 'Task', '进行中|待处理', '已阻塞', [note], '', context => {
  add(context.records, 'Issue', `${name(context.record)} · 阻塞问题`, { affects: [context.record.id], description: context.input.evidence });
}, work);
export function openFollowUp(records, task, user) {
  transition(records, task, '待处理', user);
}
export function linkInspectionRectification(records, findingId, task, user) {
  const index = records.findIndex(item => item.id === findingId);
  const current = records[index];
  const finding = { ...current, data: { ...current.data, resolvedBy: [...list(current.data.resolvedBy), task.id] } };
  records[index] = finding;
  transition(records, finding, '处理中', user, [task.id]);
}
define('risk.respond', '确认风险应对', 'Risk', '', '应对中', [ref('taskId', '应对任务', 'Task'), note], '', context => { const task = requireRecord(context.records, context.input.taskId, 'Task'); task.data.supportedBy = [...list(task.data.supportedBy), context.record.id]; context.record.data.aboutEntity = [...list(context.record.data.aboutEntity), task.id]; saveEvidence(context); });
const rectificationCompleted = (record, records) => {
  const tasks = list(record.data.resolvedBy);
  return tasks.length > 0 && tasks.every(id => done(get(records, id), records));
};
const rectificationPending = '请先关联并完成整改任务';
define('issue.close', '复核问题关闭', 'Issue,InspectionFinding', '草稿|待处理|处理中|应对中|待复核|进行中', '已关闭', [note], 'R05', context => {
  assert(rectificationCompleted(context.record, context.records), rectificationPending); saveEvidence(context);
});
const testResultField = options('resultCode', '结果', ['Pass', 'Fail', 'Blocked']);
const sameMaterials = (request, ids) => {
  const snapshot = list(request.data.aboutEntity);
  return snapshot.length === ids.length && ids.every(id => snapshot.includes(id));
};
const requestMaterials = (records, request) => testRequestMaterials(records, list(request.data.targetsVersion)[0],
  request.data.requestPlan, list(request.data.plannedEnvironment)[0]);
const openTestRequests = (records, planId, versionId, environmentId) => typed(records, 'TestRequest')
  .filter(item => item.data.requestPlan === planId && has(item, 'targetsVersion', versionId)
    && has(item, 'plannedEnvironment', environmentId) && ['待受理', '已受理'].includes(status(item, records)));

define('test.request.submit', '提交提测', 'ProductVersion', '', '保持当前状态',
  [ref('planId', '测试计划', 'TestPlan'), ref('environmentId', '测试环境', 'Environment'), f('evidence', '提测说明', 'textarea')],
  'R02,R03,R04', context => {
    const { records, record, input, user } = context;
    const materials = testRequestMaterials(records, record.id, input.planId, input.environmentId);
    assert(!materials.missing.length, materials.missing.join('；'));
    const duplicate = openTestRequests(records, input.planId, record.id, input.environmentId)
      .find(item => sameMaterials(item, materials.materialIds));
    if (duplicate) throw Object.assign(new Error(`同一版本、环境和范围已有提测单「${name(duplicate)}」`), { status: 409 });
    const request = add(records, 'TestRequest', `${name(record)} · ${name(materials.environment)}提测`, {
      requestPlan: materials.plan.id, targetsVersion: [record.id], plannedEnvironment: [input.environmentId],
      aboutEntity: materials.materialIds, ownedBy: materials.plan.data.ownedBy,
      reportedDate: today(), description: input.evidence,
    });
    transition(records, request, '待受理', user);
    request.frozen = true;
    context.details = { requestId: request.id };
  }, work);
define('test.request.accept', '受理提测', 'TestRequest', '待受理', '已受理', [f('reason', '受理意见', 'textarea')],
  'R02,R03,R04', context => {
    const { records, record, user, input } = context;
    const materials = requestMaterials(records, record);
    assert(!materials.missing.length, materials.missing.join('；'));
    assert(sameMaterials(record, materials.materialIds), '测试计划的修订或用例已变更，请从版本重新提交提测');
    decision(records, record, '提测受理', user, input.reason);
  });
define('test.request.complete', '确认本轮提测完成', 'TestRequest', '已受理', '已完成', [], 'R02,R03,R04', () => {});
define('test.request.execute', '登记测试执行', 'TestRequest', '已受理', '保持当前状态',
  [ref('caseId', '本次执行用例', 'TestCase'), testResultField, note], 'R02,R03,R04', context => {
    const { records, record, input } = context;
    const materials = requestMaterials(records, record);
    assert(!materials.missing.length, materials.missing.join('；'));
    assert(sameMaterials(record, materials.materialIds), '测试计划的修订或用例已变更，请从版本重新提交提测');
    assert(input.versionId == null || input.versionId === materials.version.id, '执行版本与提测版本不匹配');
    assert(input.environmentId == null || input.environmentId === materials.environment.id, '执行环境与提测环境不匹配');
    assert(input.planId == null || input.planId === materials.plan.id, '执行计划与提测计划不匹配');
    const testCase = materials.cases.find(item => item.id === input.caseId);
    assert(testCase, '请选择本提测单范围内的用例');
    context.details = registerTestExecution(context, testCase, materials.plan, materials.version.id, materials.environment.id, record);
  }, work);
define('test.request.return', '退回提测', 'TestRequest', '待受理|已受理', '已退回', [f('reason', '退回原因', 'textarea')],
  'R02,R03,R04', context => {
    decision(context.records, context.record, '退回提测', context.user, context.input.reason, [], 'Rejected');
  });
define('test.request.withdraw', '撤回提测', 'TestRequest', '待受理', '已撤回', [f('evidence', '撤回原因', 'textarea')],
  'R02,R03,R04', context => { saveEvidence(context, '提测撤回说明'); }, work);

function registerTestExecution(context, testCase, plan, versionId, environmentId, request) {
  assert(has(plan, 'planCase', testCase.id), '该用例不属于所选测试计划');
  assert(has(plan, 'targetsVersion', versionId), '测试计划与被测版本不匹配');
  assert(has(plan, 'plannedEnvironment', environmentId), '测试环境不在计划范围内');
  assert(list(testCase.data.coversRequirement).every(id => has(plan, 'planRequirement', id)), '用例覆盖的需求修订与测试计划不匹配');
  assert(plan.frozen && testCase.frozen, '正式测试须先冻结适用计划和用例基线');
  if (request) {
    const executions = new Set(typed(context.records, 'TestExecution').filter(item => item.data.executionRequest === request.id
      && has(item, 'executesCase', testCase.id) && has(item, 'participatedBy', context.user.personId)).map(item => item.id));
    const duplicate = typed(context.records, 'TestResult').find(item => executions.has(item.data.resultOfExecution)
      && item.data.resultCode === context.input.resultCode
      && list(item.data.supportedBy).some(id => get(context.records, id)?.data.description === context.input.evidence));
    if (duplicate) return { executionId: duplicate.data.resultOfExecution, resultId: duplicate.id };
  }
  const evidence = documentEvidence(context.records, '测试执行证据', context.input.evidence, [testCase.id, plan.id, ...(request ? [request.id] : [])]);
  const recordedAt = now();
  const businessDay = today(recordedAt);
  const execution = add(context.records, 'TestExecution', `${name(testCase)} · 执行`, { executesCase: testCase.id, executionPlan: plan.id, executionRequest: request?.id, targetsVersion: versionId, testedIn: environmentId, participatedBy: get(context.records, context.user.personId)?.id, actualStart: businessDay, actualEnd: businessDay });
  const result = add(context.records, 'TestResult', `${name(testCase)} · ${context.input.resultCode}`, { resultOfExecution: execution.id, resultForCase: testCase.id, resultCode: context.input.resultCode, supportedBy: evidence.id, recordedAt, recordBasis: 'Observation' });
  execution.data.produces = [result.id]; result.frozen = true; execution.frozen = true;
  if (context.input.resultCode === 'Fail') {
    const defect = add(context.records, 'Defect', `${name(testCase)} · 测试缺陷`, { affects: [testCase.id], blocks: [versionId], supportedBy: result.id });
    transition(context.records, defect, '处理中', context.user); result.data.revealsDefect = [defect.id];
  }
  return { executionId: execution.id, resultId: result.id };
}
define('test.execute', '登记测试执行', 'TestCase', '', '保持当前状态', [ref('planId', '测试计划', 'TestPlan'), ref('versionId', '被测产品版本', 'ProductVersion'), ref('environmentId', '测试环境', 'Environment'), testResultField, note], 'R02,R03,R04', context => {
  const plan = requireRecord(context.records, context.input.planId, 'TestPlan');
  requireRecord(context.records, context.input.environmentId, 'Environment');
  requireRecord(context.records, context.input.versionId, 'ProductVersion');
  const request = openTestRequests(context.records, plan.id, context.input.versionId, context.input.environmentId)
    .find(item => has(item, 'aboutEntity', context.record.id));
  assert(!request, '此用例已纳入当前版本和环境的提测，请打开提测单登记执行');
  context.details = registerTestExecution(context, context.record, plan, context.input.versionId, context.input.environmentId);
}, work);
define('defect.close', '复核关闭缺陷', 'Defect', '草稿|处理中|待复核|进行中|未解决', '已关闭', [ref('resultId', '回归通过结果', 'TestResult'), note], 'R02,R05', context => {
  const result = requireRecord(context.records, context.input.resultId, 'TestResult');
  assert(String(result.data.resultCode).toLowerCase() === 'pass', '关闭缺陷必须引用回归通过结果');
  const execution = requireRecord(context.records, result.data.resultOfExecution, 'TestExecution');
  const testCase = requireRecord(context.records, result.data.resultForCase, 'TestCase');
  const failureCases = typed(context.records, 'TestResult').filter(item => has(item, 'revealsDefect', context.record.id)).map(item => item.data.resultForCase);
  assert(has(context.record, 'affects', testCase.id) || failureCases.includes(testCase.id), '请选择与原失败用例或该缺陷明确影响的用例对应的回归结果');
  const blockedVersions = list(context.record.data.blocks).filter(id => get(context.records, id)?.type === 'ProductVersion');
  assert(!blockedVersions.length || blockedVersions.some(id => has(execution, 'targetsVersion', id)), '回归结果不属于缺陷影响版本');
  const plan = requireRecord(context.records, execution.data.executionPlan, 'TestPlan');
  const version = requireRecord(context.records, list(execution.data.targetsVersion)[0], 'ProductVersion');
  assert(latest(resultsFor(context.records, testCase, plan, version))?.id === result.id, '该结果已被后续执行替代');
  context.record.data.supportedBy = [...list(context.record.data.supportedBy), result.id]; saveEvidence(context);
});
define('test.report', '形成测试报告', 'TestPlan', '', '已形成结论', [note], 'R04,R17', context => {
  const version = requireRecord(context.records, list(context.record.data.targetsVersion)[0], 'ProductVersion');
  const cases = list(context.record.data.planCase).map(id => get(context.records, id)).filter(Boolean);
  assert(cases.length, '测试计划缺少用例');
  const results = cases.map(item => latest(resultsFor(context.records, item, context.record, version))).filter(Boolean);
  const summary = { plan: cases.length, executed: results.length, passed: results.filter(item => String(item.data.resultCode).toLowerCase() === 'pass').length, missing: cases.length - results.length };
  const report = documentEvidence(context.records, `${name(context.record)} · 测试报告`, `${context.input.evidence}\n${JSON.stringify(summary)}`, [context.record.id]);
  report.data.reportPlan = context.record.id; report.data.reportCutoff = now(); report.data.reportEvidence = results.map(item => item.id);
  context.details = { reportId: report.id, ...summary };
});
define('baseline.freeze', '评审并冻结基线', 'Baseline', '草稿|待评审|已批准', '已冻结', [approval], 'R01,R03', context => {
  const version = requireRecord(context.records, context.record.data.baselineFor, 'ProductVersion');
  const contents = list(context.record.data.baselineContains).map(id => requireRecord(context.records, id));
  assert(contents.length, '基线范围不能为空');
  const contentTypes = ['RequirementRevision', 'TestPlan', 'TestCase', 'DocumentVersion', 'ModuleVersion', 'SourceCodeArtifact', 'BOM', 'DatasetVersion', 'Standard', 'EvaluationRule'];
  assert(contents.every(item => contentTypes.includes(item.type)), '基线只能冻结需求、计划、用例与确定版本成果，不能将草稿结论或活动冻结为正式事实');
  for (const item of contents.filter(item => item.type === 'RequirementRevision')) assert(['已批准', '已纳入版本', '已验收'].includes(status(item, context.records)), '基线中的需求修订必须已批准');
  for (const item of contents.filter(item => item.type === 'TestPlan')) assert(has(item, 'targetsVersion', version.id) && list(item.data.planRequirement).every(id => contents.some(content => content.id === id)), '基线测试计划必须属于同一版本并覆盖本基线需求修订');
  const plans = typed(context.records, 'TestPlan').filter(item => has(item, 'targetsVersion', version.id) && list(item.data.planRequirement).every(id => contents.some(content => content.id === id)));
  assert(plans.length === 1 || contents.some(item => item.type === 'TestPlan'), '请在基线中明确指定本次适用的测试计划');
  if (!contents.some(item => item.type === 'TestPlan')) context.record.data.baselineContains.push(plans[0].id);
  for (const id of context.record.data.baselineContains) {
    const item = requireRecord(context.records, id); item.frozen = true;
    if (item.type === 'TestPlan') for (const caseId of list(item.data.planCase)) requireRecord(context.records, caseId, 'TestCase').frozen = true;
  }
  simpleApproval(context); context.record.frozen = true;
});
define('version.review', '提交并确认发布评审', 'ProductVersion', '草稿|研发中|验证中|待评审|已批准|发布失败', '待批准', [approval], 'R02,R03,R04,R17', context => { signedDecision(context, '发布评审'); });
define('version.approve', '批准发布', 'ProductVersion', '待批准', '已批准发布', [approval], 'R17', context => {
  const ready = readiness(context.records, context.record);
  const review = approved(context.records, context.record, '发布评审');
  assert(matchesReleaseSignature(review, ready), '当前基线或测试证据已变化，请重新评审'); signedDecision(context, '发布批准');
});
define('version.release', '登记实际发布结果', 'ProductVersion', '已批准发布', '保持当前状态', [options('outcome', '实际执行结果', ['成功', '失败', '待核实']), note], 'R15,R17', context => {
  const ready = readiness(context.records, context.record);
  const approvalDecision = approved(context.records, context.record, '发布批准');
  assert(matchesReleaseSignature(approvalDecision, ready), '发布批准已不适用于当前基线或证据');
  const receipt = saveEvidence(context, '发布结果回执');
  const release = add(context.records, 'Release', `${name(context.record)} · 发布执行`, {
    targetsVersion: context.record.id, aboutEntity: approvalDecision.id, supportedBy: receipt.id, actualEnd: today(),
  });
  release.frozen = true;
  transition(context.records, release, context.input.outcome, context.user, [receipt.id]);
  transition(context.records, context.record, releaseStatus[context.input.outcome], context.user, [release.id]);
  context.details = { releaseId: release.id, explanation: `发布结果已登记为「${context.input.outcome}」。` };
});
define('version.release.confirm', '补登最终发布结果', 'ProductVersion', '结果待核实', '保持当前状态', [options('outcome', '最终执行结果', ['成功', '失败']), note], 'R15,R17', context => {
  const { records, record, user, input } = context;
  const release = pendingRelease(records, record);
  assert(release, '未找到这次待核实的发布执行');
  const approvalDecision = approved(records, record, '发布批准');
  if (!list(release.data.aboutEntity).length && approvalDecision) release.data.aboutEntity = [approvalDecision.id];
  const receipt = saveEvidence(context, '发布最终结果回执');
  release.data.supportedBy = [...list(release.data.supportedBy), receipt.id];
  release.frozen = true;
  transition(records, release, input.outcome, user, [receipt.id]);
  transition(records, record, releaseStatus[input.outcome], user, [release.id, receipt.id]);
  context.details = { releaseId: release.id, explanation: `最终发布结果已登记为「${input.outcome}」。` };
});
define('deployment.verify', '登记部署验证与回执', 'DeploymentActivity', '草稿|已批准|执行中|进行中|待核实', '保持当前状态', [options('outcome', '部署结果', ['成功', '失败', '待核实']), note], 'R15', context => {
  const version = requireRecord(context.records, context.record.data.deploysVersion, 'ProductVersion');
  requireRecord(context.records, context.record.data.deploysTo, 'Environment');
  assert(status(version, context.records) === '已发布', '部署版本尚未完成发布');
  const receipt = saveEvidence(context, '部署验证回执');
  const verification = add(context.records, 'Decision', '部署验证结果', { decisionAbout: context.record.id, decisionReason: context.input.evidence, resultCode: context.input.outcome === '成功' ? 'Pass' : context.input.outcome === '失败' ? 'Fail' : 'Unknown', supportedBy: receipt.id });
  context.record.data.verificationResult = verification.id;
  transition(context.records, context.record, context.input.outcome === '成功' ? '已完成' : context.input.outcome === '失败' ? '失败' : '待核实', context.user, [verification.id]);
  if (context.input.outcome === '成功') add(context.records, 'VersionUsageRecord', `${name(version)} · 部署使用`, { usedVersion: version.id, usageFor: context.record.data.taskInProject, usageEnvironment: context.record.data.deploysTo, effectiveFrom: today(), supportedBy: verification.id });
});

define('work.assign', '确认人员安排', 'WorkAllocation', '草稿|待确认', '已生效', [approval], '', context => {
  const data = context.record.data;
  requireRecord(context.records, data.workAssignee, 'Person'); requireRecord(context.records, data.workFor);
  dateRange(data.effectiveFrom, data.effectiveTo);
  assert(data.effortUnit === 'person-hour', '工作安排以人时填写计划投入');
  number(data.effortValue, '计划投入');
  const leave = typed(context.records, 'LeaveRequest').filter(item => item.data.ownedBy === data.workAssignee && status(item, context.records) === '已批准' && overlaps(item.data, data));
  assert(!leave.length, '人员在安排期间有已批准请假，请调整时间或人员');
  simpleApproval(context);
  context.record.frozen = true;
});
define('work.release', '结束人员安排', 'WorkAllocation', '已生效', '已结束', [note], '', context => { saveEvidence(context); });
export function checkWorkLog(record, records, user) {
  const { data } = record;
  requireRecord(records, data.workAssignee, 'Person'); requireRecord(records, data.workFor);
  if (user.role === 'member') assert(data.workAssignee === user.personId, '只能提交本人的日报');
  assert(data.effortUnit === 'person-hour', '日报工时请使用人时');
  const hours = number(data.effortValue, '工时'); assert(hours > 0 && hours <= 24, '单条日报工时应大于0且不超过24小时');
  assert(validCalendarDate(data.reportedDate), '请先填写日报日期');
  const sameDay = typed(records, 'WorkLog').filter(item => !item.deleted && item.id !== record.id
    && item.data.workAssignee === data.workAssignee && item.data.reportedDate === data.reportedDate
    && ['待评审', '已提交', '已确认'].includes(status(item, records)));
  const validHours = sameDay.every(item => item.data.effortUnit === 'person-hour'
    && Number.isFinite(item.data.effortValue) && item.data.effortValue > 0);
  assert(validHours && decimalSum([24, -hours, ...sameDay.map(item => -item.data.effortValue)]).coefficient >= 0n,
    '同一人员当日累计工时不得超过24小时');
}
define('worklog.submit', '提交日报与工时', 'WorkLog', '草稿|已退回', '已提交', [], '', context => {
  checkWorkLog(context.record, context.records, context.user);
  if (typeof context.input.evidence === 'string' && context.input.evidence.trim()) saveEvidence(context);
  context.details = { explanation: '日报与工时已提交，等待确认。' };
}, work);
define('worklog.confirm', '确认日报', 'WorkLog', '已提交|待评审', '已确认', [approval], '', context => {
  checkWorkLog(context.record, context.records, context.user);
  simpleApproval(context);
  context.record.frozen = true;
});
define('worklog.return', '退回日报', 'WorkLog', '已提交|待评审', '已退回', [approval], '', simpleApproval);
define('leave.submit', '提交请假申请', 'LeaveRequest', '草稿|已退回', '待审批', [note], '', context => { dateRange(context.record.data.effectiveFrom, context.record.data.effectiveTo); saveEvidence(context); }, work);
define('leave.approve', '批准请假', 'LeaveRequest', '待审批', '已批准', [approval], '', context => {
  const data = context.record.data;
  dateRange(data.effectiveFrom, data.effectiveTo);
  assert(!typed(context.records, 'WorkAllocation').some(item => item.data.workAssignee === data.ownedBy && status(item, context.records) === '已生效' && overlaps(item.data, data)), '请假期间仍有生效工作安排，请先调整工作安排');
  simpleApproval(context);
  context.record.frozen = true;
});
define('people.review', '复核人员评价与任命', 'CapabilityAssessment,PerformanceAssessment,CultureAssessment,CareerEvent,Employment,RoleAssignment,CompensationRecord,AttendanceSummary', '草稿|待复核|待确认', '已确认', [approval], 'R17', context => {
  const { record, records } = context;
  const { type, data } = record;
  assert(hasEvidence(record, records), '复核前请关联可核对的业务依据');
  if (type === 'Employment') {
    assert(validCalendarDate(data.effectiveFrom), '请填写有效的任职生效日期');
    if (data.effectiveTo) dateRange(data.effectiveFrom, data.effectiveTo);
  }
  if (type === 'AttendanceSummary' && data.isComplete === true && isExpectedAttendance(data, id => name(get(records, id)))) {
    assert(list(data.aboutEntity).length > 0, '请选择出勤对象');
    const period = get(records, data.inPeriod);
    dateRange(data.effectiveFrom ?? period?.data.periodStart, data.effectiveTo ?? period?.data.periodEnd);
    assert(effortHours(data.effortValue, data.effortUnit) !== null, '请填写有效的应出勤人时');
  }
  simpleApproval(context);
  record.frozen = true;
});
define('training.complete', '登记培训完成', 'TrainingActivity', '草稿|进行中|已安排', '已完成', [note], '', context => { saveEvidence(context); context.record.data.actualEnd = today(); });

define('resource.reserve', '确认资源预约', 'ResourceAllocation', '草稿|待确认|申请中', '已分配', [f('capacity', '该资源确认容量', 'number'), approval], '', context => {
  const data = context.record.data;
  const { issues, peak } = resourceReservationCheck(context.records, data, context.input.capacity, context.record.id);
  assert(!issues.length, issues[0]);
  context.input.reason = `${context.input.reason}\n确认容量 ${context.input.capacity} ${data.unitCode}，原预约最高并发占用 ${peak} ${data.unitCode}，本次预约 ${data.quantity} ${data.unitCode}。`;
  simpleApproval(context);
  context.record.frozen = true;
});
define('resource.use', '领用已预约资源', 'ResourceAllocation', '已分配', '使用中', [note], '', context => { saveEvidence(context); }, work);
define('resource.release', '归还并释放资源', 'ResourceAllocation', '已分配|使用中', '已释放', [note], '', context => { saveEvidence(context); }, work);
define('calibration.confirm', '确认校准结果', 'CalibrationRecord', '草稿|待确认', '已确认', [approval], '', context => { dateRange(context.record.data.effectiveFrom, context.record.data.effectiveTo); simpleApproval(context); });
define('procurement.submit', '提交采购申请', 'ProcurementOrder', '草稿', '待审批', [note], '', context => {
  assert(typed(context.records, 'ProcurementLine').some(item => item.data.procurementLineOf === context.record.id), '请先填写采购明细'); saveEvidence(context);
  context.record.frozen = true;
}, work);
define('procurement.approve', '批准采购订单', 'ProcurementOrder', '待审批', '已批准', [approval], 'R17', context => {
  const lines = typed(context.records, 'ProcurementLine').filter(item => item.data.procurementLineOf === context.record.id);
  assert(lines.length && lines.every(item => item.data.quantity > 0 && item.data.unitCode && item.data.currency), '采购明细的数量、单位和币种不完整'); simpleApproval(context);
});
define('procurement.receive', '登记到货与验收入库', 'ProcurementLine', '草稿|部分到货', '保持当前状态', [f('quantity', '本次验收数量', 'number'), ref('lotId', '实际到货批次', 'MaterialLot'), ref('locationId', '库存地点', 'Place'), note], '', context => {
  const order = requireRecord(context.records, context.record.data.procurementLineOf, 'ProcurementOrder');
  assert(['已批准', '部分到货'].includes(status(order, context.records)), '采购订单尚未批准或已经完成');
  const lot = requireRecord(context.records, context.input.lotId, 'MaterialLot');
  assert(lot.data.materialOfLot === context.record.data.purchasesItem, '到货批次的物料规格与采购明细不一致');
  requireRecord(context.records, context.input.locationId);
  const quantity = number(context.input.quantity, '验收数量'); assert(quantity > 0, '验收数量必须大于0');
  const received = typed(context.records, 'InventoryRecord').filter(item => has(item, 'aboutEntity', context.record.id) && item.data.recordBasis === 'Actual')
    .map(item => number(item.data.quantity, '已入库数量'));
  const remaining = decimalSum([number(context.record.data.quantity, '订单数量'), -quantity, ...received.map(value => -value)]).coefficient;
  assert(remaining >= 0n, '累计验收数量不能超过采购明细数量');
  const evidence = saveEvidence(context);
  add(context.records, 'InventoryRecord', `${name(lot)} · 入库`, { inventoryOf: lot.id, inventoryAt: context.input.locationId, quantity, unitCode: context.record.data.unitCode, aboutEntity: context.record.id, recordBasis: 'Actual', supportedBy: evidence.id, recordedAt: now() });
  transition(context.records, context.record, remaining === 0n ? '已收货' : '部分到货', context.user);
  const complete = typed(context.records, 'ProcurementLine').filter(item => item.data.procurementLineOf === order.id).every(item => status(item, context.records) === '已收货');
  transition(context.records, order, complete ? '已完成' : '部分到货', context.user);
});

define('opportunity.poc', '批准概念验证项目', 'Opportunity', '草稿|待评估|推进中', '验证中', [f('projectName', 'POC项目名称'), ref('customerId', '客户主体', 'Organization'), f('scope', '验证范围与验收条件', 'textarea'), approval], 'R16,R17', context => {
  requireRecord(context.records, context.input.customerId, 'Organization');
  const project = add(context.records, 'POCProject', context.input.projectName, { forOpportunity: context.record.id, hasCustomer: context.input.customerId, description: context.input.scope, ownedBy: get(context.records, context.user.personId)?.id });
  transition(context.records, project, '执行中', context.user); simpleApproval(context);
  context.details = { projectId: project.id };
});
define('opportunity.replicate', '为新客户建立推广商机', 'Opportunity', '', '保持当前状态', [f('name', '新商机名称'), ref('customerId', '新客户主体', 'Organization'), ref('versionId', '适用版本', 'ProductVersion'), ref('licenseId', '复用许可', 'LicenseAgreement'), note], 'R16', context => {
  const customer = requireRecord(context.records, context.input.customerId, 'Organization');
  const version = requireRecord(context.records, context.input.versionId, 'ProductVersion');
  const license = requireRecord(context.records, context.input.licenseId, 'LicenseAgreement');
  checkLicense(context.records, license, version.id);
  const opportunity = add(context.records, 'Opportunity', context.input.name, { hasCustomer: customer.id, aboutEntity: [version.id, license.id], description: context.input.evidence });
  transition(context.records, opportunity, '待评估', context.user); context.details = { opportunityId: opportunity.id };
});
define('quote.approve', '批准报价版本', 'Quote', '草稿|待审批', '已批准', [approval], 'R09,R17', context => {
  const lines = typed(context.records, 'QuoteLine').filter(item => has(item, 'quoteLineOf', context.record.id));
  assert(lines.length && lines.every(item => item.data.quantity > 0 && item.data.unitCode && item.data.currency), '请补齐报价明细、数量、单位及币种'); simpleApproval(context); context.record.frozen = true;
});
define('contract.activate', '登记签约生效', 'Contract', '草稿|待签约', '已生效', [note], 'R06,R17', context => {
  assert(list(context.record.data.hasParty).length >= 2, '合同需明确至少双方主体');
  assert(typed(context.records, 'ContractObligation').some(item => item.data.obligationOf === context.record.id), '请先登记合同义务与范围');
  saveEvidence(context, '签约依据'); context.record.frozen = true;
});
define('contract.register-price', '登记签约价格', 'ContractObligation', '', '保持当前状态', [
  f('quoteLineId', '对应报价明细'), f('fileId', '签约原件'), f('unitPrice', '签约单价', 'number'),
  f('currency', '币种'), options('taxBasis', '税口径', ['含税', '不含税']), f('unitCode', '计价单位'),
], 'R06,R09,R17', context => {
  const { records, record, input, user, signedPriceFile: file } = context;
  const contract = requireRecord(records, record.data.obligationOf, 'Contract', '所属合同');
  const line = requireRecord(records, input.quoteLineId, 'QuoteLine', '报价明细');
  const quote = requireRecord(records, line.data.quoteLineOf, 'Quote', '报价');
  assert(contract.frozen && status(contract, records) === '已生效' && quote.frozen && status(quote, records) === '已批准',
    '请先核对已生效合同和已批准报价。');
  assert(file && file.id === input.fileId && file.quoteLineId === line.id, '请选择本合同的签约原件与对应报价明细。');
  const currency = String(input.currency).trim().toUpperCase(), unitCode = input.unitCode;
  assert(/^[A-Z]{3}$/u.test(currency), '请填写三字母币种代码。');
  assert(typeof unitCode === 'string' && unitCode.length > 0, '请填写计价单位。');
  assert(quoteNumber(input.unitPrice) != null && quoteLineAmount(1, input.unitPrice) != null, '请填写有效的签约单价。');
  const current = list(record.data.supportedBy).map(id => get(records, id)).find(item => isSignedPrice(item) && item.data.priceFor === record.id);
  const location = '/api/files/' + file.id;
  if (current && has(current, 'aboutEntity', line.id) && current.data.unitPrice === input.unitPrice
      && current.data.currency === currency && current.data.unitCode === unitCode && current.data.taxBasis === input.taxBasis
      && list(current.data.supportedBy).some(id => get(records, id)?.data.fileLocation === location)) {
    context.details = { priceId: current.id, explanation: '该签约价格已登记。' };
    return;
  }
  const evidence = documentEvidence(records, '签约价格原件 · ' + file.name, file.name,
    [...new Set([record.id, contract.id, line.id, file.recordId])]);
  evidence.data.fileLocation = location;
  const price = add(records, 'PriceRecord', name(record) + ' · 签约单价', {
    scopeKey: signedPriceScope, recordBasis: 'Actual', priceFor: record.id, aboutEntity: [line.id],
    supportedBy: [file.recordId, evidence.id], effectiveFrom: today(), unitPrice: input.unitPrice, currency,
    taxBasis: input.taxBasis, unitCode, replacesPrice: current?.id, ownedBy: record.data.ownedBy || user.personId,
  });
  price.frozen = true;
  record.data.supportedBy = [...list(record.data.supportedBy).filter(id => id !== current?.id), price.id];
  context.details = { priceId: price.id, evidenceId: evidence.id, explanation: '已登记签约价格。' };
}, work);
const fulfillsObligation = (deliverable, obligationId) => has(deliverable, 'deliverableOf', obligationId) || has(deliverable, 'aboutEntity', obligationId);
export function deliveryObligations(records, deliverable) {
  return typed(records, 'ContractObligation').filter(item => fulfillsObligation(deliverable, item.id));
}
export function formalDeliveryAcceptance(records, batch) {
  const acceptances = typed(records, 'AcceptanceRecord').filter(item => item.frozen && item.data.acceptanceOf === batch.id
    && item.data.resultCode === 'Pass' && approvedById(records, item.data.acceptanceDecision, batch, '交付验收'));
  const quantities = acceptances.map(item => item.data.acceptedQuantity);
  const quantity = quantities.every(Number.isFinite) ? decimalSum(quantities) : null;
  const remaining = quantity && Number.isFinite(batch.data.quantity) ? decimalSum([batch.data.quantity, decimalProduct(quantity, -1)]) : null;
  return { acceptances, quantity: quantity && decimalNumber(quantity), remaining };
}
define('contract.reconcile', '核对阶段交付总量', 'ContractObligation', '', '已对齐', [ref('deliverableId', '合同交付项', 'Deliverable'), approval], 'R06,R08', context => {
  const deliverable = requireRecord(context.records, context.input.deliverableId, 'Deliverable');
  assert(fulfillsObligation(deliverable, context.record.id), '交付项尚未与该合同义务关联');
  const batches = typed(context.records, 'DeliveryBatch').filter(item => item.data.batchOf === deliverable.id);
  assert(batches.length && batches.every(item => item.data.unitCode === context.record.data.unitCode), '阶段范围缺失或计量单位不一致');
  const unique = new Map(batches.map(item => [item.data.scopeKey, item]));
  const quantity = decimalSum([...unique.values()].map(item => number(item.data.quantity, '阶段数量')));
  const total = number(context.record.data.quantity, '合同总量');
  assert(decimalSum([quantity, -total]).coefficient === 0n, `阶段合计${decimalNumber(quantity)}与合同总量${total}不一致`);
  simpleApproval(context);
});
define('delivery.submit', '提交交付批次', 'DeliveryBatch', '草稿|已退回', '待验收', [note], 'R07', context => {
  assert(context.record.data.unitCode && number(context.record.data.quantity, '提交数量') > 0, '提交数量与单位必须完整');
  assert(list(context.record.data.hasArtifact).length || list(context.record.data.deliveredData).length, '交付批次必须引用确定成果或数据版本');
  for (const id of [...list(context.record.data.hasArtifact), ...list(context.record.data.deliveredData)]) requireRecord(context.records, id).frozen = true;
  saveEvidence(context); context.record.frozen = true;
}, work);
define('delivery.accept', '确认交付验收数量', 'DeliveryBatch', '待验收|部分通过', '保持当前状态', [f('quantity', '本次新增通过数量', 'number'), f('scopeKey', '本次独立验收范围编号'), approval], 'R07,R08,R17', context => {
  const quantity = number(context.input.quantity, '通过数量'); assert(quantity > 0, '新增通过数量须大于0');
  const accepted = formalDeliveryAcceptance(context.records, context.record);
  assert(!accepted.acceptances.some(item => item.data.acceptanceScopeKey === context.input.scopeKey), '该验收范围已确认，重复确认不能增加数量');
  assert(accepted.remaining, '请核对批次提交数量与既有验收数量');
  const remaining = decimalSum([accepted.remaining, -quantity]).coefficient;
  assert(remaining >= 0n, '累计通过量不能超过该批次提交量');
  const evidence = saveEvidence(context, '交付验收依据');
  const conclusion = decision(context.records, context.record, '交付验收', context.user, context.input.reason, [evidence.id]);
  const acceptance = add(context.records, 'AcceptanceRecord', `${name(context.record)} · 验收`, { acceptanceOf: context.record.id, acceptedQuantity: quantity, acceptanceScopeKey: context.input.scopeKey, unitCode: context.record.data.unitCode, acceptanceDecision: conclusion.id, acceptedBy: get(context.records, context.user.personId)?.id, resultCode: 'Pass', supportedBy: evidence.id, recordedAt: now() });
  acceptance.frozen = true;
  transition(context.records, context.record, remaining === 0n ? '已验收' : '部分通过', context.user, [acceptance.id]);
  const deliverable = get(context.records, context.record.data.batchOf);
  if (deliverable && typed(context.records, 'DeliveryBatch').filter(item => item.data.batchOf === deliverable.id).every(item => status(item, context.records) === '已验收')) transition(context.records, deliverable, '已验收', context.user, [acceptance.id]);
});
const closedOnField = f('closedOn', '实际关单日', 'date', { description: '按客户确认或约定的关闭依据填写。' });
function saveTicketClosure(context) {
  const { closedOn } = context.input;
  assert(closedOn <= today(), '实际关单日不能晚于今天');
  const evidence = saveEvidence(context, '客户确认或约定关闭依据');
  evidence.data.reportedDate = closedOn;
  context.record.data.actualEnd = closedOn;
}
define('ticket.close', '登记客户确认并关闭工单', 'ExternalWorkOrder', '草稿|处理中|待客户确认|进行中', '已关闭', [closedOnField, note], 'R14', context => {
  assert(list(context.record.data.ticketTask).length && list(context.record.data.ticketTask).every(id => done(get(context.records, id), context.records)), '内部关联任务尚未全部完成');
  saveTicketClosure(context);
});
define('ticket.record-closed-on', '补录实际关单日', 'ExternalWorkOrder', '已关闭', '保持当前状态', [closedOnField, note], 'R14', saveTicketClosure);

define('finance.confirm', '核对并确认金额记录', 'Budget,CostRecord', '草稿|待核对|待确认', '已确认', [approval], 'R09', context => {
  const data = context.record.data;
  assert(data.currency && data.inPeriod && data.taxBasis && data.accountingBasis, '请补齐币种、期间、税口径与核算口径');
  assert(hasEvidence(context.record, context.records), '请补充预算依据或实际费用凭证');
  data.confirmedBy = [requireRecord(context.records, context.user.personId, 'Person').id]; data.confirmedDate = today(); simpleApproval(context); context.record.frozen = true;
});
define('cost.allocate', '确认公共成本分摊', 'CostRecord', '已确认', '保持当前状态', [ref('targetId', '受益项目', 'Project'), f('amount', '本次分摊金额', 'number'), approval], 'R09', context => {
  requireRecord(context.records, context.input.targetId, 'Project');
  const data = context.record.data;
  assert(data.currency && data.inPeriod && data.taxBasis, '原始成本缺少币种、期间或税口径');
  const amount = number(context.input.amount, '分摊金额');
  const cents = value => Math.round(value * 100);
  assert(Math.abs(amount * 100 - cents(amount)) < 0.000001, '分摊金额最多保留两位小数');
  const allocated = typed(context.records, 'CostAllocation').filter(item => item.frozen && item.data.allocatedFromCost === context.record.id && status(item, context.records) === '已确认' && approved(context.records, item, '成本分摊确认')).reduce((sum, item) => sum + cents(item.data.amount), 0);
  assert(amount > 0 && allocated + cents(amount) <= cents(data.amount), '分摊金额必须为正数，累计不得超过原始成本');
  const allocation = add(context.records, 'CostAllocation', `${name(context.record)} · 分摊`, { allocatedFromCost: context.record.id, amountFor: context.input.targetId, amount, currency: data.currency, amountKind: '实际成本分摊', allocationRatio: amount / data.amount, inPeriod: data.inPeriod, taxBasis: data.taxBasis, accountingBasis: data.accountingBasis, recordBasis: 'Actual' });
  const evidence = documentEvidence(context.records, '成本分摊批准依据', context.input.reason, [context.record.id, allocation.id]);
  allocation.data.supportedBy = [evidence.id];
  decision(context.records, allocation, '成本分摊确认', context.user, context.input.reason, [context.record.id, evidence.id]);
  transition(context.records, allocation, '已确认', context.user); allocation.frozen = true; context.details = { allocationId: allocation.id };
});

const valueInputs = [...valueCalculationSources, 'currency', 'scopeKey', 'costCategory'];
const sameValueInputs = (left, right) => valueInputs.every(key => JSON.stringify(left[key]) === JSON.stringify(right[key]));

export function prepareValueCalculation(record, previous, records, user) {
  const { data } = record;
  if (previous) {
    for (const key of valueCalculationOutputs) {
      if (JSON.stringify(data[key]) !== JSON.stringify(previous.data[key]))
        throw Object.assign(new Error('请在“测算研发价值”中复算并保存结果'), { status: 409 });
    }
    if (sameValueInputs(data, previous.data) && data.taxBasis === previous.data.taxBasis) return;
    if (['已测算', '待复核'].includes(status(previous, records))) transition(records, record, '待计算', user);
  }
  for (const key of valueCalculationOutputs) delete data[key];
  data.inputBindings = '{}';
  data.calculationStatus = '待计算';
}

function savedCalculation(data) {
  let terms;
  try { terms = JSON.parse(data.inputBindings); } catch { return null; }
  // 只核对测算档案自身的依据。价格档案后续修订不会改写本次保存的单价。
  return terms && sameValueInputs(terms, data) && terms.calculatedSaving === data.calculatedSaving
    && Number.isFinite(terms.calculatedSaving) && data.inPeriod ? terms : null;
}

define('value.calculate', '执行可复算价值测算', 'ValueCalculation', '草稿|待补数据|待计算|已测算|待复核', '已测算', [options('method', '主测算路径', ['价格差法', '效率换算法']), f('quantity', '可比工作量或基准工时', 'number'), f('actualQuantity', '实际工时（价格差法填相同工作量）', 'number'), f('quantityUnit', '计量单位（须与计价单位一致）'), f('incrementalCost', '未计入实际成本的增量投入', 'number'), note], 'R08,R10,R11', context => {
  const data = context.record.data;
  const baseline = requireRecord(context.records, data.baselinePrice, 'PriceRecord', '基准价格');
  const actual = requireRecord(context.records, data.actualPrice, 'PriceRecord', '实际价格');
  assert(baseline.data.currency === actual.data.currency && baseline.data.currency === data.currency, '测算价格币种不一致');
  assert(baseline.data.unitCode && baseline.data.unitCode === actual.data.unitCode && baseline.data.taxBasis === actual.data.taxBasis, '计价单位或税口径不一致');
  assert(context.input.quantityUnit === baseline.data.unitCode, '工作量计量单位与计价单位不一致，不能将帧数直接乘每框或每点单价');
  assert(baseline.data.scopeKey === actual.data.scopeKey && baseline.data.scopeKey === data.scopeKey, '测算比较范围不一致');
  const quantity = number(context.input.quantity, '可比工作量'); const actualQuantity = number(context.input.actualQuantity, '实际工作量');
  assert(context.input.method !== '价格差法' || quantity === actualQuantity, '价格差法必须使用相同可比工作量');
  const incremental = number(context.input.incrementalCost, '增量投入');
  assert(!typed(context.records, 'ValueCalculation').some(item => item.id !== context.record.id && item.data.scopeKey === data.scopeKey && item.data.costCategory === data.costCategory && item.data.inPeriod === data.inPeriod && ['已测算', '已确认'].includes(status(item, context.records))), '同一成本项、范围与期间已有主测算，不能重复计算收益');
  const baselineUnitPrice = number(baseline.data.unitPrice, '基准单价'), actualUnitPrice = number(actual.data.unitPrice, '实际单价');
  const base = decimalProduct(quantity, baselineUnitPrice), actualCost = decimalProduct(actualQuantity, actualUnitPrice);
  const saving = decimalSum([base, decimalProduct(actualCost, -1), -incremental]);
  data.baselineCost = decimalNumber(base); data.actualComparableCost = decimalNumber(actualCost); data.incrementalCost = incremental;
  data.calculatedSaving = decimalNumber({ coefficient: amountInCents(saving), places: 2 }); data.calculationStatus = '已测算';
  const rule = get(context.records, data.calculationRule);
  data.calculationInput = [...new Set([...list(data.calculationInput), baseline.id, actual.id])];
  data.inputBindings = JSON.stringify({ method: context.input.method, quantity, actualQuantity, quantityUnit: context.input.quantityUnit,
    ...Object.fromEntries(valueInputs.map(key => [key, data[key]])), calculatedSaving: data.calculatedSaving,
    baselineField: 'unitPrice', actualField: 'unitPrice', incrementalCost: incremental, baselineUnitPrice, actualUnitPrice, taxBasis: baseline.data.taxBasis,
    baselineRevision: baseline.data.revisionId || String(baseline.version), actualRevision: actual.data.revisionId || String(actual.version),
    ruleVersion: rule?.data.versionLabel || rule?.data.revisionId || (rule && String(rule.version)) });
  saveEvidence(context);
});
define('value.confirm', '复核归因并确认研发价值', 'ValueCalculation', '已测算|待复核', '已确认', [f('share', '确认归因比例（0至1）', 'number'), ref('usageId', '实际版本使用依据', 'VersionUsageRecord'), approval], 'R10,R11,R12,R13,R17', context => {
  const data = context.record.data;
  const share = number(context.input.share, '归因比例'); assert(share <= 1, '归因比例不得超过100%');
  const usage = requireRecord(context.records, context.input.usageId, 'VersionUsageRecord');
  assert(usage.data.usageFor === data.calculationFor, '版本使用证据与测算范围不匹配');
  const saved = savedCalculation(data);
  const key = `${data.calculationFor}:${data.scopeKey}:${data.costCategory || ''}:${data.inPeriod}`;
  const existing = typed(context.records, 'ValueClaim').filter(item => item.data.attributionKey === key);
  const attributed = existing.map(item => number(item.data.attributionShare ?? 0, '已确认归因比例'));
  assert(decimalSum([1, -share, ...attributed.map(value => -value)]).coefficient >= 0n, '同一收益范围累计归因比例超过100%');
  const evidence = saveEvidence(context, '业务与核算归因确认');
  const amount = decimalNumber({ coefficient: amountInCents(saved.calculatedSaving, share), places: 2 });
  const claim = add(context.records, 'ValueClaim', `${name(context.record)} · 正式确认`, { valueAttributedTo: data.calculationFor, valueCalculatedFrom: context.record.id, amountFor: data.calculationFor, amount, currency: saved.currency, amountKind: '已确认研发价值', attributionKey: key, attributionShare: share, inPeriod: data.inPeriod, confirmedBy: get(context.records, context.user.personId)?.id, confirmedDate: today(), supportedBy: [evidence.id, usage.id], decisionReason: context.input.reason });
  decision(context.records, claim, '价值确认', context.user, context.input.reason, [context.record.id, usage.id, evidence.id]);
  transition(context.records, claim, '已确认', context.user); claim.frozen = true; data.calculationUsage = [usage.id]; data.calculationStatus = '复核通过'; context.record.frozen = true;
});

define('knowledge.publish', '审核知识成果归档', 'KnowledgeItem,LessonLearned,DocumentVersion,SourceCodeArtifact,DatasetVersion,ContentItem', '草稿|待审核', '已归档', [ref('licenseId', '适用许可', 'LicenseAgreement'), note], 'R01,R19', context => {
  const license = requireRecord(context.records, context.input.licenseId, 'LicenseAgreement');
  checkLicense(context.records, license);
  assert(list(context.record.data.aboutEntity).length, '请先明确成果适用的产品、项目或版本范围');
  assert(context.record.data.description || context.record.data.fileLocation || context.record.data.answerText, '请先填写成果内容或可定位文件');
  const evidence = saveEvidence(context); context.record.data.supportedBy.push(license.id);
  decision(context.records, context.record, '知识归档', context.user, context.input.evidence, [evidence.id, license.id]); context.record.frozen = true;
});
define('license.confirm', '核对许可范围与有效期间', 'LicenseAgreement', '草稿|待核对', '已生效', [f('effectiveFrom', '许可生效日期', 'date'), f('effectiveTo', '许可结束边界（不含当日）', 'date'), approval], 'R16,R21', context => {
  assert(list(context.record.data.hasParty).length >= 2 && list(context.record.data.aboutEntity).length, '许可须明确各方主体与适用成果或版本');
  dateRange(context.input.effectiveFrom, context.input.effectiveTo);
  const evidence = saveEvidence(context, '许可范围与期间核对依据');
  const stateValue = concept(context.records, '已生效');
  const validity = add(context.records, 'StateRecord', `${name(context.record)} · 许可有效期间`, { stateOf: context.record.id, stateValue: stateValue.id, stateDimension: '许可有效性', effectiveFrom: context.input.effectiveFrom, effectiveTo: context.input.effectiveTo, supportedBy: evidence.id });
  validity.frozen = true; decision(context.records, context.record, '许可核对', context.user, context.input.reason, [evidence.id, validity.id]); context.record.frozen = true;
});
define('knowledge.revise', '建立新的文档修订', 'DocumentVersion', '已归档|已发布|已确认|草稿', '保持当前状态', [f('versionLabel', '新版本号'), f('description', '新修订内容', 'textarea')], 'R01,R19', context => {
  assert(context.input.versionLabel !== context.record.data.versionLabel, '新旧版本号不能相同');
  const revision = add(context.records, 'DocumentVersion', `${name(context.record)} · ${context.input.versionLabel}`, { documentVersionOf: context.record.data.documentVersionOf, versionLabel: context.input.versionLabel, description: context.input.description, supersedes: context.record.id, aboutEntity: context.record.data.aboutEntity });
  transition(context.records, revision, '草稿', context.user); context.details = { revisionId: revision.id };
}, work);
define('application.prepare', '提交成果申报材料审核', 'ApplicationCase', '草稿|进行中|待补材料|已退回', '待审核', [f('materialIds', '材料版本编号（多个以逗号分隔）', 'textarea'), note], 'R18,R19,R21', context => {
  requireRecord(context.records, context.record.data.applicationSubject);
  requireRecord(context.records, context.record.data.applicationOffice, 'Organization', '受理机构');
  const materials = String(context.input.materialIds).split(/[,，\s]+/).filter(Boolean).map(id => requireRecord(context.records, id, 'DocumentVersion', '材料修订'));
  assert(materials.length, '申报材料不能为空');
  const roles = typed(context.records, 'RoleAssignment').filter(item => item.data.assignmentScope === context.record.id || item.data.assignmentScope === context.record.data.applicationSubject);
  assert(roles.length && roles.every(item => item.data.assignmentAgent && item.data.assignmentRole), '请先登记申请人、作者或权利人等角色及依据');
  assert(roles.some(item => hasEvidence(item, context.records)), '申报主体或权属角色缺少证明依据');
  context.record.data.supportedBy = [...new Set([...list(context.record.data.supportedBy), ...materials.map(item => item.id)])]; saveEvidence(context);
}, work);
define('application.follow-up.complete', '完成申报待办', 'Issue', '待处理', '已完成', [note], 'R19,R20', context => {
  saveEvidence(context, '申报待办完成说明');
  context.record.frozen = true;
}, work);
define('application.approve', '批准申报材料', 'ApplicationCase', '待审核', '待提交', [approval], 'R17,R18,R19', context => {
  const materials = list(context.record.data.supportedBy).map(id => get(context.records, id)).filter(item => item?.type === 'DocumentVersion');
  assert(materials.length, '缺少已核对材料'); materials.forEach(item => { item.frozen = true; }); simpleApproval(context);
});
define('application.submit', '登记外部提交与接收凭据', 'ApplicationCase', '待提交|待补正|审查中', '已提交', [f('receiptNumber', '接收凭据编号'), f('materialIds', '本次提交材料版本编号（逗号分隔）', 'textarea'), note], 'R18,R19', context => {
  const materials = String(context.input.materialIds).split(/[,，\s]+/).filter(Boolean).map(id => requireRecord(context.records, id, 'DocumentVersion'));
  assert(materials.length && materials.every(item => item.frozen), '所有提交材料必须是已冻结的确定修订');
  assert(!typed(context.records, 'FilingSubmission').some(item => item.data.submissionFor === context.record.id && item.data.receiptNumber === context.input.receiptNumber), '同一申报已有该接收凭据，不能重复登记提交');
  const evidence = saveEvidence(context, '外部接收凭据');
  const submission = add(context.records, 'FilingSubmission', `${name(context.record)} · 提交批次`, { submissionFor: context.record.id, submittedMaterial: materials.map(item => item.id), receiptNumber: context.input.receiptNumber, submittedAt: now(), submissionChannel: '人工登记外部回执', supportedBy: evidence.id });
  submission.frozen = true; context.details = { submissionId: submission.id, explanation: '已登记申报提交记录及接收凭据。' };
});
define('application.examine', '登记审查通知', 'ApplicationCase', '已提交|审查中|待补正', '待补正', [ref('noticeId', '通知文档版本', 'DocumentVersion'), f('receivedOn', '收到日期', 'date'), f('replyDueOn', '正式答复截止日', 'date'), f('internalDueOn', '内部提醒日期', 'date'), options('noticeKind', '通知类型', ['补正通知', '审查意见', '形式审查'])], 'R20', context => {
  const notice = requireRecord(context.records, context.input.noticeId, 'DocumentVersion');
  assert(context.input.receivedOn <= context.input.replyDueOn && context.input.internalDueOn <= context.input.replyDueOn, '答复截止日不得早于收到日期，内部提醒不得晚于正式期限'); notice.frozen = true;
  const round = add(context.records, 'ExaminationRound', `${name(context.record)} · 审查轮次`, { examinationCase: context.record.id, noticeVersion: notice.id, roundNumber: typed(context.records, 'ExaminationRound').filter(item => item.data.examinationCase === context.record.id).length + 1, noticeKind: context.input.noticeKind, noticeReceivedOn: context.input.receivedOn, replyDueOn: context.input.replyDueOn, internalDueOn: context.input.internalDueOn });
  transition(context.records, round, '待答复', context.user); context.details = { examinationId: round.id };
});
define('examination.reply', '关联本轮答复批次', 'ExaminationRound', '草稿|待答复', '已答复', [ref('submissionId', '答复材料提交批次', 'FilingSubmission'), note], 'R19,R20', context => {
  const submission = requireRecord(context.records, context.input.submissionId, 'FilingSubmission');
  assert(submission.data.submissionFor === context.record.data.examinationCase, '答复批次必须属于同一申报事项');
  assert(submission.data.receiptNumber && list(submission.data.submittedMaterial).length, '答复批次缺少材料或接收凭据');
  context.record.data.replySubmission = [submission.id]; saveEvidence(context);
  transition(context.records, requireRecord(context.records, context.record.data.examinationCase, 'ApplicationCase'), '审查中', context.user, [submission.id]);
});
define('certificate.confirm', '核对证书及有效范围', 'CertificateRecord', '草稿|待核对|待确认', '已确认', [note], 'R18,R21,R27', context => {
  const data = context.record.data;
  list(data.certificateFor).forEach(id => requireRecord(context.records, id)); list(data.certificateHolder).forEach(id => requireRecord(context.records, id)); list(data.certificateIssuer).forEach(id => requireRecord(context.records, id));
  assert(data.certificateNumber && data.issuedOn && data.certificateScope, '请补齐证书编号、出具日期及适用范围');
  if (data.validThrough) {
    assert(data.validThrough >= data.issuedOn, '证书到期日早于出具日');
    data.effectiveTo = nextCalendarDate(data.validThrough);
  }
  data.effectiveFrom = data.issuedOn; saveEvidence(context, '证书与权属核对依据'); context.record.frozen = true;
});
define('certificate.terminate', '登记权利或证书终止依据', 'CertificateRecord', '已确认', '已终止', [note], 'R18,R27', context => { const evidence = documentEvidence(context.records, '权利或证书终止依据', context.input.evidence, [context.record.id]); decision(context.records, context.record, '终止确认', context.user, context.input.evidence, [evidence.id]); });
define('fee.assess', '核验应缴金额与收费依据', 'FeeObligation', '草稿|待核对', '待缴费', [approval], 'R22,R23', context => {
  const data = context.record.data;
  const application = requireRecord(context.records, data.feeCase, 'ApplicationCase');
  assert(data.amountFor === data.feeCase, '应缴金额归属对象必须与申报事项一致');
  const price = requireRecord(context.records, data.feePrice, 'PriceRecord', '收费依据');
  assert(price.data.currency === data.currency, '应缴费用与收费依据币种不一致');
  const businessDay = today();
  assert((!price.data.effectiveFrom || price.data.effectiveFrom <= businessDay) && (!price.data.effectiveTo || price.data.effectiveTo > businessDay), '收费依据不在当前有效期');
  if (price.data.jurisdiction) assert(price.data.jurisdiction === application.data.jurisdiction, '收费依据法域与申报不匹配');
  if (price.data.priceSupplier) assert(price.data.priceSupplier === data.feePayee, '收费机构与收款方不匹配');
  const reduction = data.feeReductionRatio ?? 0;
  assert(reduction >= 0 && reduction <= 1, '减缴比例必须在0至1之间');
  assert(!reduction || list(data.supportedBy).length, '减缴资格必须有独立确认依据');
  assert(data.feeBaseAmount != null && Math.abs(data.amount - data.feeBaseAmount * (1 - reduction)) < 0.01, '应缴金额与基准金额、减缴比例不一致'); simpleApproval(context);
});
define('fee.pay', '登记付款凭证并核对', 'FeeObligation', '待缴费|部分缴付', '保持当前状态', [f('amount', '本笔实际付款金额', 'number'), f('paymentReference', '唯一付款凭证明细号'), f('paymentOn', '实际付款日期', 'date'), note], 'R23', context => {
  const data = context.record.data, amount = number(context.input.amount, '付款金额');
  const amountCents = settlementCents(amount, '付款金额'), dueCents = amountInCents(data.amount);
  assert(!typed(context.records, 'FinancialRecord').some(item => item.data.paymentReference === context.input.paymentReference), '该付款凭证明细号已登记，不能重复计入');
  const paidCents = typed(context.records, 'FinancialRecord').filter(item => item.frozen && item.data.paymentFor === context.record.id && item.data.amountKind === '实际付款' && approved(context.records, item, '付款核对')).reduce((sum, item) => sum + amountInCents(item.data.amount), 0n);
  const totalCents = paidCents + amountCents;
  assert(totalCents <= dueCents, '累计付款不能超过当前应缴金额，请先核对费用或退款');
  const evidence = saveEvidence(context, '实际付款凭证');
  const payment = add(context.records, 'FinancialRecord', `${name(context.record)} · 付款明细`, { amountFor: data.feeCase, amount, currency: data.currency, amountKind: '实际付款', paymentFor: context.record.id, paymentOn: context.input.paymentOn, paymentReference: context.input.paymentReference, supportedBy: evidence.id, recordBasis: 'Actual', inPeriod: data.inPeriod });
  decision(context.records, payment, '付款核对', context.user, context.input.evidence, [evidence.id]);
  payment.frozen = true; transition(context.records, context.record, totalCents === dueCents ? '已缴清' : '部分缴付', context.user, [payment.id]);
});
define('publication.confirm', '核对正式发表或发布', 'PublicationRecord', '草稿|待核对', '已发布', [note], 'R24', context => {
  const data = context.record.data;
  const text = requireRecord(context.records, data.publicationText, 'DocumentVersion');
  requireRecord(context.records, data.publicationOf); requireRecord(context.records, data.publishedBy);
  assert(data.publishedOn && data.publicationReference && data.publicationChannel, '正式发布须有发布日期、可定位出处和发布渠道');
  assert(!['草稿', '录用稿', '征求意见稿'].includes(status(text, context.records)), '草稿、录用稿与征求意见稿不能当作正式发布文本');
  text.frozen = true; saveEvidence(context); context.record.frozen = true;
});
define('assessment.check', '核对软件产品评估材料', 'ApplicationCase', '草稿|待补材料|待审核', '材料就绪', [ref('versionId', '申报产品版本', 'ProductVersion'), ref('certificateId', '适用著作权证书', 'CertificateRecord'), ref('reportId', '第三方测试报告修订', 'DocumentVersion'), ref('qualificationId', '检测机构认可依据', 'CapabilityAssessment'), note], 'R25', context => {
  const version = requireRecord(context.records, context.input.versionId, 'ProductVersion');
  const certificate = requireRecord(context.records, context.input.certificateId, 'CertificateRecord');
  const report = requireRecord(context.records, context.input.reportId, 'DocumentVersion');
  const qualification = requireRecord(context.records, context.input.qualificationId, 'CapabilityAssessment');
  const businessDay = today();
  assert(has(certificate, 'aboutEntity', version.id) || has(certificate, 'certificateFor', version.id), '证书适用范围未关联该产品版本');
  assert(status(certificate, context.records) === '已确认' && (!certificate.data.effectiveTo || certificate.data.effectiveTo > businessDay), '证书未核对或已失效');
  assert(has(report, 'aboutEntity', version.id) && report.frozen, '第三方报告未冻结或覆盖版本不匹配');
  assert(qualification.data.effectiveFrom <= businessDay && qualification.data.effectiveTo > businessDay && list(qualification.data.supportedBy).length, '机构认可依据缺失或有效期不适用');
  assert(list(report.data.supportedBy).includes(qualification.id), '报告未关联适用的检测机构认可范围');
  context.record.data.supportedBy = [...new Set([...list(context.record.data.supportedBy), certificate.id, report.id, qualification.id])]; saveEvidence(context);
});
define('funding.approve', '登记资金入选与核定', 'ApplicationCase', '已提交|审查中', '已核定', [ref('programId', '资金计划批次', 'FundingProgram'), f('amount', '核定金额', 'number'), f('currency', '币种（如CNY）'), approval], 'R26', context => {
  const program = requireRecord(context.records, context.input.programId, 'FundingProgram');
  assert(context.record.data.applicationSubject === program.id, '该申报事项不属于所选资金计划');
  const conclusion = decision(context.records, context.record, '资金入选核定', context.user, context.input.reason, [program.id]);
  const amount = add(context.records, 'FinancialRecord', `${name(program)} · 核定资金`, { amountFor: context.record.id, amount: number(context.input.amount, '核定金额'), currency: context.input.currency, amountKind: '资金核定', fundingDecision: conclusion.id, supportedBy: conclusion.id }); amount.frozen = true;
});
define('funding.receive', '登记实际资金到账', 'ApplicationCase', '已核定|部分到账', '保持当前状态', [f('amount', '本次实际到账金额', 'number'), f('paymentReference', '银行流水明细号'), f('paymentOn', '到账日期', 'date'), note], 'R26', context => {
  const approvedAmount = typed(context.records, 'FinancialRecord').find(item => item.frozen && item.data.amountFor === context.record.id && item.data.amountKind === '资金核定' && approved(context.records, context.record, '资金入选核定')?.id === item.data.fundingDecision);
  assert(approvedAmount, '尚无核定资金记录');
  assert(!typed(context.records, 'FinancialRecord').some(item => item.data.paymentReference === context.input.paymentReference), '该银行流水已登记');
  const amount = number(context.input.amount, '到账金额');
  const amountCents = settlementCents(amount, '到账金额'), approvedCents = amountInCents(approvedAmount.data.amount);
  const receivedCents = typed(context.records, 'FinancialRecord').filter(item => item.frozen && item.data.amountFor === context.record.id && item.data.amountKind === '实际到账' && approved(context.records, item, '到账核对')).reduce((sum, item) => sum + amountInCents(item.data.amount), 0n);
  const totalCents = receivedCents + amountCents;
  assert(totalCents <= approvedCents, '累计到账超过核定金额，请先核对核定调整依据');
  const evidence = saveEvidence(context, '实际到账凭证');
  const receipt = add(context.records, 'FinancialRecord', `${name(context.record)} · 实际到账`, { amountFor: context.record.id, amount, currency: approvedAmount.data.currency, amountKind: '实际到账', fundingDecision: approvedAmount.data.fundingDecision, paymentOn: context.input.paymentOn, paymentReference: context.input.paymentReference, supportedBy: evidence.id, recordBasis: 'Actual' });
  decision(context.records, receipt, '到账核对', context.user, context.input.evidence, [evidence.id]);
  receipt.frozen = true; transition(context.records, context.record, totalCents === approvedCents ? '已到账' : '部分到账', context.user, [receipt.id]);
});

define('bom.freeze', '核对并冻结BOM', 'BOM', '草稿|待审核', '已冻结', [approval], 'R01', context => {
  const lines = typed(context.records, 'BOMLine').filter(item => item.data.bomLineOf === context.record.id);
  assert(lines.length && lines.every(item => item.data.quantity > 0 && item.data.unitCode), 'BOM明细必须有组成项、数量与单位');
  const root = context.record.data.bomForVersion;
  const walk = (version, path) => {
    assert(!path.includes(version), 'BOM组成存在循环');
    const boms = typed(context.records, 'BOM').filter(item => item.data.bomForVersion === version);
    for (const bom of boms) for (const line of typed(context.records, 'BOMLine').filter(item => item.data.bomLineOf === bom.id)) walk(line.data.componentItem, [...path, version]);
  };
  walk(root, []); simpleApproval(context); context.record.frozen = true; lines.forEach(item => { item.frozen = true; });
});
define('planning.approve', '批准规划与路线图', 'ProductPlan,TechnologyRoadmap,RoadmapItem', '草稿|待评审', '已批准', [approval], 'R17', context => {
  assert(context.record.data.plannedStart && context.record.data.plannedEnd && context.record.data.plannedStart <= context.record.data.plannedEnd, '规划起止日期缺失或顺序错误'); simpleApproval(context);
});
define('objective.approve', '确认目标与关键结果', 'Objective,KeyResult,BusinessGoal', '草稿|待确认', '已生效', [approval], '', context => { assert(context.record.data.ownedBy, '请指定目标责任人'); simpleApproval(context); });
const ticketRateMethod = '工单按时关单率';
function workOrderObservation(records, scope, period, cutoff) {
  assert(isA(scope.type, 'Project'), '工单按时关单率的统计对象须为承接项目');
  assert(cutoff >= period.data.periodStart && cutoff <= today(), '统计截至日须在统计开始日和今天之间');
  const byId = new Map(active(records).map(record => [record.id, record]));
  const sources = typed(records, 'ExternalWorkOrder').filter(item => {
    const due = item.data.plannedEnd;
    return item.data.ticketProject === scope.id && validCalendarDate(due) && due >= period.data.periodStart
      && due < period.data.periodEnd && due <= cutoff;
  });
  const groups = new Map();
  for (const item of sources) {
    const customers = [...list(item.data.hasCustomer)].sort();
    const namespaces = [...new Set(list(item.data.sourcedFrom).flatMap(id => {
      const source = byId.get(id);
      const namespace = source?.type === 'SourceRecord' && !isRegisteredRecordSource(source)
        ? byId.get(source.data.sourceOfRecord)?.data.sourceNamespace : undefined;
      return namespace ? [namespace] : [];
    }))].sort();
    const key = customers.length ? JSON.stringify([customers, namespaces, item.data.externalTicketCode]) : item.id;
    const group = groups.get(key) || [];
    const closed = status(item, records) === '已关闭';
    group.push({ id: item.id, due: item.data.plannedEnd, closed, closedOn: closed ? item.data.actualEnd : undefined });
    groups.set(key, group);
  }
  let numerator = 0;
  const unresolved = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (group.some(item => item.closed && !validCalendarDate(item.closedOn)
      || item.due !== first.due || item.closed !== first.closed || item.closedOn !== first.closedOn)) {
      unresolved.push(...group.map(item => item.id));
    } else if (first.closed && first.closedOn <= first.due) {
      numerator++;
    }
  }
  return { sources, numerator, denominator: groups.size, unresolved };
}
define('metric.calculate', '计算并生成指标观测', 'MetricDefinition', '', '保持当前状态', [
  options('method', '计算口径', ['任务完成率', '测试通过率', '实际成本合计', ticketRateMethod]),
  ref('scopeId', '统计对象', 'Entity'), ref('periodId', '统计期间', 'TimePeriod'),
  f('asOf', '统计截至日', 'date', { required: false, description: '按上海日期统计，截至当天已到期的工单计入分母。' }), note,
], 'R04,R09,R10,R14', context => {
  const scope = requireRecord(context.records, context.input.scopeId); const period = requireRecord(context.records, context.input.periodId, 'TimePeriod');
  assert(context.record.data.formulaText && context.record.data.versionLabel, '指标定义须先有公式说明与版本');
  const formulas = { 任务完成率: '已验收完成任务数/项目任务总数', 测试通过率: '通过用例数/计划用例数', 实际成本合计: '同期间已确认实际成本求和',
    [ticketRateMethod]: '按时关单数/到期工单数' };
  assert(context.record.data.formulaText.replace(/\s/g, '') === formulas[context.input.method], '指标公式与所选计算口径不一致；请核对指标定义后重新计算');
  const recordedAt = now();
  let numerator = 0; let denominator = 0; let sources = []; let value; let unit = 'ratio';
  let cutoff = recordedAt; let missingReason = 'NotCollected'; let unresolved = [];
  if (context.input.method === '任务完成率') {
    sources = typed(context.records, 'Task').filter(item => { const date = item.data.actualEnd || item.data.plannedEnd; return item.data.taskInProject === scope.id && date && date >= period.data.periodStart && date < period.data.periodEnd; });
    denominator = sources.length; numerator = sources.filter(item => done(item, context.records)).length;
    if (denominator) value = numerator / denominator;
  } else if (context.input.method === '测试通过率') {
    const plan = isA(scope.type, 'TestPlan') ? scope : latest(typed(context.records, 'TestPlan').filter(item => has(item, 'targetsVersion', scope.id)));
    assert(plan, '统计范围缺少测试计划');
    const version = requireRecord(context.records, list(plan.data.targetsVersion)[0], 'ProductVersion');
    const cases = [...new Set(list(plan.data.planCase))].map(id => get(context.records, id)).filter(Boolean);
    const results = cases.map(item => latest(resultsFor(context.records, item, plan, version).filter(result => {
      if (!result.data.recordedAt) return false;
      const day = today(result.data.recordedAt);
      return day >= period.data.periodStart && day < period.data.periodEnd;
    }))).filter(Boolean);
    sources = [plan, ...cases, ...results];
    denominator = cases.length; numerator = results.filter(item => String(item.data.resultCode).toLowerCase() === 'pass').length;
    if (denominator) value = numerator / denominator;
  } else if (context.input.method === ticketRateMethod) {
    cutoff = context.input.asOf || today(recordedAt);
    ({ sources, numerator, denominator, unresolved } = workOrderObservation(context.records, scope, period, cutoff));
    if (!denominator) missingReason = 'NotApplicable';
    else if (!unresolved.length) value = numerator / denominator;
  } else {
    sources = typed(context.records, 'CostRecord').filter(item => item.data.amountFor === scope.id && item.data.inPeriod === period.id
      && status(item, context.records) === '已确认' && (item.data.recordBasis === 'Actual'
        || !item.data.recordBasis && /实际|已发生/u.test(item.data.amountKind) && !/预测|预计/u.test(item.data.amountKind)));
    assert(sources.every(item => item.data.currency === sources[0]?.data.currency && item.data.taxBasis === sources[0]?.data.taxBasis), '成本币种或税口径不一致，不能汇总');
    if (sources.length) value = sources.reduce((sum, item) => sum + item.data.amount, 0);
    unit = sources[0]?.data.currency || 'CNY';
  }
  const snapshot = documentEvidence(context.records, '指标计算输入快照', JSON.stringify({ method: context.input.method, formula: context.record.data.formulaText,
    formulaVersion: context.record.data.versionLabel, population: context.record.data.populationDefinition, period: period.data,
    ...(context.input.method === ticketRateMethod && { cutoff, numerator, denominator, unresolved }),
    sources: sources.map(item => ({ id: item.id, version: item.version, data: item.data, status: item.data.resultCode || status(item, context.records) })),
    explanation: context.input.evidence,
  }), [...new Set([context.record.id, scope.id, period.id, ...sources.map(item => item.id)])]);
  const observation = add(context.records, 'MetricObservation', `${name(context.record)} · ${name(period)}`, { metricDefinition: context.record.id, observes: scope.id, inPeriod: period.id, numericValue: value, missingReason: value == null ? missingReason : undefined, isComplete: value != null, unitCode: unit, supportedBy: snapshot.id, aboutEntity: sources.map(item => item.id), recordedAt, description: JSON.stringify({ method: context.input.method, numerator, denominator, formulaVersion: context.record.data.versionLabel, cutoff, explanation: context.input.evidence }) });
  transition(context.records, observation, value == null ? '待补数据' : '待复核', context.user);
  context.details = { observationId: observation.id, value, numerator, denominator,
    ...(unresolved.length ? { explanation: '已保存待补数据的观测。请到原始工单补录实际关单日或核对重复工单。' } : {}) };
});
define('metric.publish', '复核发布指标快照', 'MetricObservation', '待复核', '已发布', [approval], 'R10,R17', context => {
  assert(context.record.data.numericValue != null && list(context.record.data.supportedBy).length, '缺少指标数值或可下钻来源，不能发布'); simpleApproval(context); context.record.frozen = true;
});
define('meeting.finish', '登记会议决定与行动项', 'Meeting,Retrospective', '草稿|进行中|待执行', '已完成', [ref('projectId', '承接项目', 'Project'), f('taskName', '行动任务'), ref('ownerId', '任务负责人', 'Person'), note], '', context => {
  requireRecord(context.records, context.input.projectId, 'Project'); requireRecord(context.records, context.input.ownerId, 'Person');
  const evidence = saveEvidence(context, '会议纪要');
  const task = add(context.records, 'Task', context.input.taskName, { taskInProject: context.input.projectId, ownedBy: context.input.ownerId, supportedBy: evidence.id });
  transition(context.records, task, '待处理', context.user); context.record.data.produces = [...list(context.record.data.produces), task.id, evidence.id];
});
define('inspection.finish', '登记巡检发现', 'Inspection', '草稿|待执行|进行中', '已完成', [f('finding', '巡检发现', 'textarea'), ref('affectedId', '受影响对象', 'Entity'), note], 'R05', context => {
  requireRecord(context.records, context.input.affectedId); const evidence = saveEvidence(context);
  const finding = add(context.records, 'InspectionFinding', context.input.finding, { foundDuring: context.record.id, affects: context.input.affectedId, supportedBy: evidence.id });
  transition(context.records, finding, '待处理', context.user); context.details = { findingId: finding.id };
});
define('governance.authorize', '登记授权依据', 'AccessGrant', '草稿|待审批', '已生效', [approval], 'R17', context => {
  const { assignmentAgent, assignmentScope, policyOfGrant, effectiveFrom, effectiveTo } = context.record.data;
  const knowledge = knowledgeReadGrant(context.record);
  requireRecord(context.records, assignmentAgent, knowledge ? 'Person' : undefined, '被授权人');
  const target = requireRecord(context.records, assignmentScope, knowledge ? 'KnowledgeItem' : undefined, '授权业务范围');
  assert(list(policyOfGrant).length, '授权必须引用确定权限策略');
  if (knowledge) assert(target.data.securityLevel === 'restricted', '请选择访问级别为受限的知识条目');
  if (!knowledge || (effectiveFrom && effectiveTo)) dateRange(effectiveFrom, effectiveTo);
  simpleApproval(context);
}, ['admin'], '登记已批准的授权范围、权限策略和有效期。指定知识查看授权生效后，被授权人可查看对应知识条目及附件。账号角色及组织范围在账户管理中设置。');
define('governance.revoke', '登记授权撤销依据', 'AccessGrant', '已生效', '已撤销', [approval], 'R17', context => {
  if (!knowledgeReadGrant(context.record)) context.record.data.effectiveTo = today();
  simpleApproval(context);
}, ['admin'], '登记撤销决定。指定知识查看授权撤销后，被授权人失去该项查看权限。账号角色及组织范围在账户管理中调整。');
const mappingDecision = { ...options('mappingDecision', '核对结果', ['确认映射', '不采用']), required: false };
define('source.verify', '核对来源与身份映射', 'SourceRecord,EntityReference', '草稿|待核对', '已核对', [mappingDecision, note], 'R01', context => {
  if (context.record.type === 'EntityReference') {
    const data = context.record.data;
    if (context.input.mappingDecision === '不采用') data.mappingStatus = 'Rejected';
    else {
      assert(data.sourceNamespace?.trim() && data.sourceKey?.trim(), '请填写来源命名空间和外部编号');
      requireRecord(context.records, data.mapsToEntity);
      const prior = typed(context.records, 'EntityReference').find(item => item.id !== context.record.id
        && item.data.mappingStatus === 'Confirmed' && item.data.sourceNamespace?.trim() === data.sourceNamespace.trim()
        && item.data.sourceKey?.trim() === data.sourceKey.trim());
      assert(!prior, prior?.data.mapsToEntity === data.mapsToEntity
        ? '此来源编号已有相同的正式映射，请选择不采用' : '此来源编号已有其他正式映射，请先核对原映射或选择不采用');
      data.mappingStatus = 'Confirmed';
    }
  }
  saveEvidence(context);
  context.record.frozen = true;
}, ['admin']);

for (const action of definitions) {
  if (action.types.includes('Requirement')) action.types.push('MarketRequirement', 'CustomerRequirement', 'TechnicalRequirement');
}
export const workflowCatalog = definitions;

function inapplicableReason(action, record, records, user) {
  if (!record || record.archived) return '对象已归档或不存在';
  if (!action.types.includes(record.type)) return '该动作不适用于此对象类型';
  if (!action.roles.includes(user?.role)) return '当前角色没有该业务动作权限';
  if (action.id === 'people.review' && isSensitivePersonnelRecord(record.type) && !directorCanReviewPersonnel(user, record, records))
    return '请由本研发中心总监复核';
  if (action.from.length && !action.from.includes(status(record, records))) return `当前为“${status(record, records)}”，需要：${action.from.join('、')}`;
  if (action.id === 'ticket.record-closed-on' && record.data.actualEnd) return '已登记实际关单日';
  if (action.id === 'application.follow-up.complete' && (!isApplicationFollowUp(record, records) || record.data.ownedBy !== user.personId)) return '请由申报待办经办人完成';
  if (action.id === 'issue.close' && isApplicationFollowUp(record, records)) return '请在申报待办中登记完成情况';
  if (user.role === 'member' && (['Task', 'WorkLog'].includes(record.type) || isA(record.type, 'Requirement'))) {
    const owner = record.type === 'WorkLog' ? record.data.workAssignee : record.data.ownedBy;
    if (owner && owner !== user.personId) return '仅负责人可办理此动作';
  }
  if (action.id === 'requirement.revise' && revisions(records, record).length) return '已建立初始修订，请打开修订继续办理';
  return '';
}

function blockingReason(action, record, records) {
  if (action.id === 'value.confirm' && !savedCalculation(record.data)) return '请按当前依据复算并保存测算结果';
  if (action.id === 'version.release.confirm' && !pendingRelease(records, record)) return '未找到这次待核实的发布执行';
  if (action.id === 'issue.close' && !rectificationCompleted(record, records)) return rectificationPending;
  if (action.id === 'project.close') return projectCloseIssues(record, records).map(item => item.label).join('；');
  if (action.id === 'test.request.complete') {
    const { cases, counts } = testRequestProgress(records, record);
    if (!cases.length) return '提测单尚无适用用例';
    if (counts.pending || counts.Blocked)
      return [counts.pending && `${counts.pending} 条用例待执行`, counts.Blocked && `${counts.Blocked} 条用例受阻`].filter(Boolean).join('，');
  }
  if (['version.review', 'version.approve', 'version.release'].includes(action.id)) {
    const ready = releaseContext(records, record);
    if (ready.missing.length) return ready.missing.join('；');
    const required = action.id === 'version.approve' ? '发布评审' : action.id === 'version.release' ? '发布批准' : '';
    if (required && !matchesReleaseSignature(approved(records, record, required), ready)) return `缺少适用的${required}，或当前基线及证据已变化`;
  }
  return '';
}

export function getActions(record, records, user) {
  return definitions.filter(action => action.types.includes(record.type)).map(action => {
    const unavailable = inapplicableReason(action, record, records, user);
    const reason = unavailable || blockingReason(action, record, records);
    const fields = action.id === 'source.verify' && record.type === 'SourceRecord' ? action.fields.filter(field => field !== mappingDecision)
      : action.id === 'ticket.close' ? action.fields.map(field => field === closedOnField ? { ...field, default: today() } : field)
      : action.fields;
    const label = action.id === 'version.review' && status(record, records) === '发布失败' ? '重新发起发布评审' : action.label;
    return { ...action, label, fields, applicable: !unavailable, enabled: !reason, reason,
      ...(action.id === 'project.close' && !unavailable && { blockers: projectCloseIssues(record, records) }) };
  });
}

export function inboxItem(record, records, user) {
  const currentStatus = status(record, records);
  const version = record.type === 'ProductVersion';
  const outstandingDelivery = record.type === 'DeliveryBatch' && currentStatus === '部分通过';
  if (!version && !outstandingDelivery && !['Task', 'WorkLog', 'InspectionFinding'].includes(record.type)
      && !/待|阻塞|已提交|风险|退回/.test(currentStatus)) return null;

  const assignee = record.type === 'WorkLog' ? record.data.workAssignee : record.data.ownedBy;
  const action = getActions(record, records, user).find(action => action.applicable
    && action.id !== 'test.request.submit'
    && (!action.roles.includes('member') || assignee === user.personId)
    && (action.enabled || version));
  if (!action) return null;
  return {
    id: record.id, title: name(record), status: currentStatus,
    actionId: action.id, actionLabel: action.enabled ? action.label : '补齐发布材料',
    actionEnabled: action.enabled, actionReason: action.reason,
  };
}

export function inboxItems(candidates, all, user) {
  // 每次生成待办都使用本次读取的快照，后续业务写入重新按最新状态判断。
  const records = all.filter(record => !record.deleted);
  const rows = active(records);
  inboxIndexes.set(records, { active: rows, byId: new Map(rows.map(row => [row.id, row])), byType: new Map() });
  return candidates.map(record => inboxItem(record, records, user)).filter(Boolean);
}

export function runAction(source, id, actionId, input = {}, user, signedPriceFile) {
  const action = definitions.find(item => item.id === actionId);
  assert(action, '不支持的业务动作');
  const original = get(source, id);
  const reason = inapplicableReason(action, original, source, user) || blockingReason(action, original, source);
  assert(!reason, reason);
  const normalized = { ...input };
  for (const field of action.fields) {
    const value = normalized[field.key];
    if (field.required) assert(value !== undefined && value !== null && String(value).trim() !== '', `请填写${field.label}`);
    if (value == null || value === '') continue;
    if (field.type === 'number') {
      if (actionId === 'contract.register-price') assert(quoteNumber(value) != null, '请填写有效的签约单价。');
      normalized[field.key] = number(value, field.label);
    }
    if (field.type === 'date') assert(validCalendarDate(value), `${field.label}不是有效日期`);
    if (field.type === 'select') assert(field.options.includes(value), `${field.label}不是允许的选项`);
    if (field.type === 'reference') requireRecord(source, value, field.targetType, field.label);
    if (typeof value === 'string' && field.type !== 'number') normalized[field.key] = value.trim();
  }
  // 日报提交只更改本条，状态流转会替换旧状态并追加新记录。其他动作仍隔离完整对象图。
  const records = actionId === 'worklog.submit' && !normalized.evidence
    ? source.map(item => item === original ? structuredClone(item) : item)
    : structuredClone(source);
  const record = get(records, id);
  const context = { records, record, action, input: normalized, user, details: undefined, signedPriceFile };
  handlers.get(actionId)(context);
  transition(records, record, action.to, user);
  return { records, message: context.details?.explanation || `${action.label}已办理`, details: context.details };
}
