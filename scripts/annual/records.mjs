import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { catalog } from '../../server/ontology/catalog.mjs';
import { validateAll } from '../../server/ontology/validate.mjs';

const key = (scope, id) => createHash('sha256').update(scope + ':' + id).digest('hex').slice(0, 24);
const types = new Set((
  'Project POCProject Task Milestone Deliverable DeliveryBatch ChangeRequest Issue Risk Sprint Retrospective Requirement RequirementRevision CustomerRequirement TechnicalRequirement Feedback ' +
  'Product ProductLine ProductPlan ProductVersion Capability VersionUsageRecord Baseline Technology TechnologyRoadmap RoadmapItem ' +
  'TestRequest TestCase TestPlan TestExecution TestResult Defect Environment Inspection InspectionFinding KnowledgeItem Specification ' +
  'AssetRecord Equipment ComputeNode Cluster SoftwareTool DigitalResource PhysicalResource VirtualResource Platform MaterialSpec MaterialLot BOM BOMLine Place InventoryRecord ' +
  'Opportunity CustomerInteraction ExternalWorkOrder EntityReference ProcurementOrder ProcurementLine Quote QuoteLine ' +
  'IPRecord ApplicationCase SoftwareCopyright PatentRecord TrademarkRecord ResearchPaper Standard ArtworkCopyright ' +
  'BusinessGoal EvaluationRule MetricDefinition MetricObservation Indicator Observation TimePeriod ValueCalculation Dataset DatasetVersion ContentItem ' +
  'WorkAllocation WorkLog Entity Resource Record'
).split(' '));

// 仅投放业务对象。人员、组织和权限来自工作库，原文件的账号、签批、工时回执不迁入。
export function planRecords(source, current, people, at) {
  const byId = new Map(current.filter(r => !r.archived && !r.deleted).map(r => [r.id, r]));
  const lookup = new Map(), states = new Map();
  const workday = new Date(Date.parse(at) + 8 * 3600_000).toISOString().slice(0, 10);
  for (const id of people) {
    assert.equal(byId.get(id)?.type, 'Person');
    lookup.set(key('role', id), id);
  }
  for (const r of byId.values()) {
    if (r.type === 'OrganizationalUnit') lookup.set(key('organization', r.id), r.id);
    if (r.type === 'ControlledConcept') states.set(r.data.nameZh, r.id);
  }
  const conditions = source.prepare("SELECT json FROM records WHERE type='ControlledConcept'").all().map(r => JSON.parse(r.json));
  for (const r of conditions) if (states.has(r.data.nameZh)) lookup.set(r.id, states.get(r.data.nameZh));
  const stateId = name => states.get(name) ?? conditions.find(r => r.data.nameZh === name)?.id;
  const rows = [], months = new Set();
  const observations = [];
  for (const { json } of source.prepare('SELECT json FROM records WHERE type IN (' + [...types].map(() => '?').join(',') + ') ORDER BY rowid').iterate(...types)) {
    const r = JSON.parse(json);
    assert.equal(r.data.isSynthetic, true);
    if (r.archived || r.deleted) continue;
    const d = r.data;
    if (d.description?.endsWith('的业务档案。')) delete d.description;
    if (r.type === 'MetricObservation' && d.unitCode === 'day') {
      observations.push(r);
      continue;
    }
    if (d.scopeKey) d.scopeKey = d.scopeKey.replace(/^PRJ-A\//u, '研发协同平台/');
    if (r.type === 'TestCase') d.testCaseKey = d.nameZh;
    if (r.type === 'Defect') d.description = d.description?.replace(/TC-\d+-\d+/gu, '关联的回归用例');
    if (r.type === 'ExternalWorkOrder') {
      d.externalTicketCode = d.externalTicketCode.replace(/^WO-/u, '');
      delete d.actualEnd;
    }
    if (r.type === 'WorkLog') {
      // 每人每月保留一份可编辑的工作要点。实际用时仍由本人填写。
      const month = d.workAssignee + d.reportedDate.slice(0, 7);
      if (months.has(month)) continue;
      months.add(month);
      delete d.effortValue;
      delete d.effortUnit;
      d.currentStatus = stateId('草稿');
      d.nameZh = d.nameZh.replace(/工作记录$/u, '工作要点');
      d.description = '工作范围为' + (d.description || d.nameZh).split('。')[0] + '。';
      r.frozen = false;
    }
    if (r.type === 'WorkAllocation') {
      if (d.effectiveTo <= workday) continue;
      d.currentStatus = stateId('草稿');
      r.frozen = false;
    }
    if (r.type === 'KnowledgeItem') d.currentStatus = stateId('草稿');
    if (r.type === 'EntityReference') d.mappingStatus = 'Proposed';
    rows.push(r);
  }
  // 源文件的十一月观测仍用天数，按本批任务重算其所指向的完成率。
  for (const r of observations) {
    const tasks = rows.filter(row => row.type === 'Task' && row.data.taskInProject === r.data.observes
      && (row.data.actualEnd ?? row.data.plannedEnd)?.startsWith('2026-11'));
    if (!tasks.length) continue;
    r.data.nameZh = '十一月项目任务完成率';
    r.data.unitCode = '%';
    r.data.numericValue = Math.round(100 * tasks.filter(task => task.data.currentStatus === stateId('已完成')).length / tasks.length);
    rows.push(r);
  }
  // 让测试、知识和风险从原项目直接追溯到对应需求与修订。
  const versions = new Map(rows.filter(r => r.type === 'ProductVersion').map(r => [r.id, r.data.versionOf]));
  const requirements = new Map(rows.filter(r => r.type === 'Requirement').map(r => [r.id, r.data]));
  const revisions = new Map(rows.filter(r => r.type === 'RequirementRevision').map(r => [r.data.revisionOfRequirement, r]));
  const draft = (type, ref, nameZh, data) => {
    const id = key(type, ref);
    rows.push({ id, type, version: 1, frozen: false, archived: false, createdAt: at, updatedAt: at,
      data: { entityId: id, nameZh, isSynthetic: true, currentStatus: stateId('草稿'), ...data } });
    return id;
  };
  for (const {id, data: project} of rows.filter(r => r.type === 'Project' && r.data.belongsToOrg?.length)) {
    const reqs = (project.addressesRequirement ?? []).map(ref => requirements.get(ref)).filter(Boolean);
    const product = versions.get(reqs[0]?.targetsVersion?.[0]);
    if (!product) continue;
    const { nameZh, description, plannedStart, plannedEnd, ownedBy } = project;
    project.supportsProduct = [product];
    draft('ProductPlan', id, nameZh + '交付路线', { plansFor: [product], ownedBy, plannedStart, plannedEnd,
      description: reqs.map(d => d.nameZh).join('、') });
    draft('Feedback', id, nameZh + '使用场景', { feedbackAbout: [id, product], description, ownedBy });
    const goal = reqs.findLast(d => d.acceptanceCriteria);
    if (goal) draft('Risk', id, goal.nameZh + '验收条件待核对', { affects: [id], ownedBy, aboutEntity: [goal.entityId],
      description: '验收前需准备可复核的现场材料，确认' + goal.acceptanceCriteria + '。' });
    for (const req of reqs) {
      const revision = revisions.get(req.entityId);
      if (!revision || !req.acceptanceCriteria) continue;
      const task = rows.find(r => r.type === 'Task' && r.data.taskInProject === id && r.data.addressesRequirement?.includes(req.entityId));
      const lead = task?.data.ownedBy || ownedBy;
      const sample = draft('TestCase', revision.id, req.nameZh + '验收检查', {
        coversRequirement: [revision.id], tracesRequirement: [req.entityId], testCaseKey: req.nameZh + '验收',
        description: req.description + '。核对结果，' + req.acceptanceCriteria + '。', ownedBy: lead,
      });
      const plan = draft('TestPlan', revision.id, req.nameZh + '验证计划', {
        planRequirement: [revision.id], planCase: [sample], targetsVersion: req.targetsVersion, ownedBy,
        testScope: req.description, entryCriteria: '备齐' + req.nameZh + '对应版本及现场样本。', exitCriteria: req.acceptanceCriteria,
      });
      draft('TestRequest', revision.id, req.nameZh + '提测', { requestPlan: plan, targetsVersion: req.targetsVersion, ownedBy });
      draft('KnowledgeItem', revision.id, req.nameZh + '验收要点', { aboutEntity: [req.entityId, id],
        description: req.description + '。验收时确认' + req.acceptanceCriteria + '。', ownedBy: lead });
    }
  }
  const used = new Set(rows.map(r => r.data.currentStatus));
  for (const r of conditions) if (used.has(r.id) && !lookup.has(r.id)) rows.push(r);
  const record = (type, nameZh, data) => {
    const id = key('pipeline', nameZh);
    rows.push({ id, type, version: 1, frozen: true, archived: false, createdAt: at, updatedAt: at,
      data: { entityId: id, nameZh, isSynthetic: true, ...data } });
    return id;
  };
  const origin = record('DataSource', '研发中心年度计划', { sourceNamespace: 'rd-center/portfolio/2026' });
  const batch = record('SourceRecord', '2026 年度及次年一季度工作安排', {
    sourceOfRecord: origin, recordedAt: at, sourceKey: origin,
    description: '按岗位和项目计划生成的业务资料。工时、签批及费用以实际办理记录为准。',
  });
  const planned = new Set(rows.map(r => r.id));
  assert.equal(planned.size, rows.length);
  for (const r of rows) {
    if (r.id === origin || r.id === batch) continue;
    const d = r.data;
    // 原业务键保持稳定。只保留批内关联和按已有账号、组织、状态核对过的引用。
    for (const [field, value] of Object.entries(d)) {
      if (!catalog.relations[field]) continue;
      const ids = [...new Set([value].flat().map(id => planned.has(id) ? id : lookup.get(id)).filter(Boolean))];
      if (ids.length) d[field] = Array.isArray(value) ? ids : ids[0];
      else delete d[field];
    }
    d.sourcedFrom = [batch];
  }
  validateAll([...current, ...rows]);
  return { rows, batch };
}
