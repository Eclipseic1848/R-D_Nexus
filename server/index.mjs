import { auditActionName } from '../shared/audit/audit-action.js';
import { createServer as httpServer } from 'node:http';
import { currentAssistantStream, currentAssistantUsage, isAssistantInteraction, previewVersionReader, serveAssistantStream, wantsAssistantStream, withAssistantUsage } from './assistants/assistant-stream.mjs';
import { modelProgress, toolProgress } from './assistants/processing-progress.mjs';
import { queryOutcome, scopedQueryPreview } from './assistants/query-evidence.mjs';
import { workbenchQueryEvidence } from './workbench/query-evidence.mjs';
import { createFeedback, feedbackAdmin } from './assistants/assistant-feedback.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { moduleIncludesType, prepareModuleResponse } from './workspace/module-records.mjs';
import { createWorkspaceSnapshotReader } from './workspace/record-snapshot.mjs';
import { recentlyUpdatedRecords } from '../shared/management/home.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { deploymentHoldPath } from './deployment/deployment-hold.mjs';
import { setResponseSecurityHeaders, serveStatic, sendWorkspaceJson } from './http/static-response.ts';
import { readingPage } from '../shared/http/reading.ts';
import { requestTiming, watchEventLoop } from './http/request-timing.ts';
import { catalog, isA } from './ontology/catalog.mjs';
import { appendValidator, validateAll, validDateTime } from './ontology/validate.mjs';
import { seedRecords } from './fixtures/seed.mjs';
import { workflowCatalog, getActions, runAction, checkWorkLog, prepareValueCalculation, openFollowUp, inboxItems, linkInspectionRectification } from './workflows/workflows.mjs';
import { openStore, passwordCredentials } from './storage/store.mjs';
import { assistantCapabilities, assistantDraftType, assistantReply, composeDailyReply, dailyTaskIds, specialistTasks, usesRecordHistory, visibleThread as projectVisibleThread } from './assistants/assistant.mjs';
import { createAnalysisWorkspace } from './requirements/analysis-workspace.mjs';
import { createSkillCenter } from './skills/skill-center.mjs';
import { skillAssistantOptions } from '../shared/skills/skill-assistants.mjs';
import { createSkillHubSources } from './skills/skillhub-sources.ts';
import { analysisSourceAccess } from './requirements/analysis-source-access.mjs';
import { attachFeedback, feedbackSources, prepareFeedbackThread } from './assistants/feedback-analysis.mjs';
import { businessSpreadsheetTemplate, parseBusinessSpreadsheet, parseRosterSpreadsheet } from './requirements/analysis-materials.mjs';
import { knowledgeAttachmentReader } from './knowledge/knowledge-attachments.ts';
import { chatWithKnowledge } from './knowledge/knowledge-agent.mjs';
import { continueReview } from './assistants/review-dialogue.mjs';
import { discussBusiness, readFormEvidence } from './assistants/business-discussion.mjs';
import { recordReviewChecks, recordReviewSources } from './assistants/workflow-progress.mjs';
import { makeReplayReceipt, readDiscussionBasis, replayCapabilities, replayFields } from './assistants/assistant-replay.mjs';
import { makeBusinessReplay } from './assistants/business-replay.mjs';
import { discussionCapabilities } from '../shared/assistants/discussion-capabilities.mjs';
import { archivedForBusiness, canReadSharedKnowledge, knowledgeReadGrant } from './knowledge/knowledge-access.ts';
import { isSignedPrice, signedPriceOptions } from './sales/signed-price.ts';
import { previewRoster } from './organization/roster-preview.ts';
import { refreshCounts } from './requirements/analysis-review.mjs';
import { prepareAnalysisConfirmation } from './requirements/analysis-confirmation.mjs';
import { createAnalysisLearning } from './requirements/analysis-learning.mjs';
import { createProjectPlanningWorkspace } from './projects/project-planning-workspace.mjs';
import { generateProjectPlan } from './projects/project-planning.mjs';
import { prepareProjectFollowUp, projectExecutionCandidates, projectExecutionCapability } from './projects/project-execution.mjs';
import { changeImpactCapability, prepareChangeFollowUp } from './requirements/requirement-change-impact.mjs';
import { prepareTestDesign, testDesignCapability, testDesignRevisionIds } from './quality/test-design.mjs';
import { inspectionRectificationCapability, inspectionRectificationFindingIds, prepareInspectionRectification } from './quality/inspection-rectification.mjs';
import { previewOffice } from './artifacts/office.mjs';
import { deliveryCheckCandidates } from './quality/delivery-check.ts';
import { costCheckCapability, costCheckCandidates } from './finance/cost-check.ts';
import { valueMeasurement, previewValueMeasurement } from './finance/value-measurement.ts';
import { valueCalculationReferences } from '../shared/finance/value-calculation.ts';
import { staffingMatch, staffingTasks } from './organization/staffing-match.ts';
import { reservableResource, resourceSchedule, resourceSchedulingOptions, resourceWindow, schedulableReservation } from './organization/resource-scheduling.ts';
import { canPrepareProcurement, procurementEvidence, procurementOptions } from './procurement/procurement-preparation.ts';
import { applicationPreparation, applicationFollowUpBasis, draftApplicationFollowUp, applicationFollowUpKind } from './applications/application-preparation.ts';
import { applicationReminders } from './applications/application-reminders.ts';
import { answerWorkbench, workbenchData } from './workbench/workbench.ts';
import { createWorkbenchTools } from './workbench/workbench-tools.ts';
import { canViewWenceTurn, createWence } from './wence/wence.ts';
import { wenceProfile } from './wence/wence-scope.ts';
import { handleKnowledgeLibrary } from './knowledge/routes.mjs';
import { readExportSelection, selectExportRecords } from './records/record-export.mjs';
import { canPublishKnowledge, canRestoreKnowledgeDraft, checkKnowledgeDraftRestore, knowledgeLibraryAccess, knowledgeLibraryWritable, ordinaryKnowledgeSources, writeKnowledgeLibrary } from './knowledge/knowledge-library.ts';
import { distinctKnowledgeHits, recordPassages, searchKnowledgePassages } from './knowledge/knowledge-search.mjs';
import { createPersonalMemory } from './memory/personal-memory.ts';
import { createHindsightMemory } from './memory/hindsight-memory.ts';
import { createSharedMemory } from './memory/shared-memory.ts';
import { createWeKnoraClient } from './knowledge/weknora.ts';
import { createWeKnoraLibrary } from './knowledge/weknora-library.ts';
import { createKnowledgeReview } from './knowledge/knowledge-review.ts';
import { handleConversationHistory, saveAssistantRun } from './conversations/conversation-history.mjs';
import { conversationCursor, conversationPage, hasConversationBody, includeConversation } from './conversations/conversation-page.mjs';
import { quotePreparation, parseQuoteDraft } from './sales/quote-preparation.ts';
import { textRevision, revisionPrompt, revisedText } from './assistants/business-text-revision.mjs';
import { indicatorInquiry, indicatorSourceDetails } from './operations/indicator-inquiry.ts';
import { answerIndicatorInquiry, indicatorInquiryRefs } from './operations/indicator-answer.ts';
import { governanceEvidenceName, governanceEvidenceNames, governanceReview } from './governance/governance-review.ts';
import { governanceFacts, governanceScope } from './governance/governance-discussion.mjs';
import { createModelSettings } from './assistants/model-settings.ts';
import { modelParseAudit, reachedReadLimit, runCoreMindJson } from './assistants/coremind-runtime.mjs';
import { replyConflict } from './assistants/arithmetic.ts';
import { createWorkReportWorkspace } from './work-reports/work-report.mjs';
import { applyWeeklyEdits, departmentWeeklyView, personWeeklyView, projectWeeklyEvidence, projectWeeklyReportKind, projectWeeklyView, weeklyFactPath } from './operations/weekly-review.ts';
import { createProductVersionPlanningWorkspace, isProductVersionPlan } from './products/product-version-planning.mjs';
import { nextCalendarDate, shanghaiDate, shanghaiDateTime, validCalendarDate } from '../shared/time/time.mjs';
import { accountUsernamePattern } from './storage/work-database.ts';
import { directorCanReviewPersonnel, isAssignedTo, isOrganizationAuthority, isPersonalBusinessRecord, isSensitivePersonnelRecord, managerCanMaintain } from './organization/organization-access.ts';
import { accountRoleNames, canChooseManagementOrganization, containsOrganization, isManagedOrganization, isManagementRole } from '../shared/organization/account-roles.mjs';
import { isBuiltInSourceChannel, isRegisteredRecordSource, recordDataForImportComparison, registerRecordSources } from './records/provenance.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const systemRecords = new Set(['ActionExecution', 'AuditRecord', 'StateRecord', 'Approval', 'Decision']);
const governanceRecords = new Set(['ControlledConcept', 'PermissionPolicy', 'ActionDefinition', 'EvaluationRule']);
const costReportKind = '投入成本核对';
const date = () => new Date().toISOString();
const fail = (status, message, details) => { throw Object.assign(new Error(message), { status, details }); };
const canonical = value => JSON.stringify(value, (key, val) => val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.keys(val).sort().map(k => [k, val[k]])) : val);
export const digest = value => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex');
const catalogJson = JSON.stringify(catalog);
const catalogEtag = `W/"${digest(catalogJson)}"`;
const importColumnKeys = new Map([['编号', 'id'], ['业务类型', 'type'], ['名称', 'nameZh']]);
for (const [key, field] of [...Object.entries(catalog.attributes), ...Object.entries(catalog.relations)]) {
  if (!importColumnKeys.has(key)) importColumnKeys.set(key, key);
  if (field.name && !importColumnKeys.has(field.name)) importColumnKeys.set(field.name, key);
}
function excelCellValue(value, rule) {
  const types = Array.isArray(rule?.type) ? rule.type : [rule?.type];
  if (types.includes('integer') || types.includes('number')) {
    const number = Number(value);
    const integer = types.includes('integer');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
      || !Number.isFinite(number) || (integer && !Number.isSafeInteger(number))) {
      throw new Error(integer ? '请填写有效的整数。' : '请填写有效的数字。');
    }
    return number;
  }
  if (types.includes('boolean')) {
    if (/^(true|1|是)$/i.test(value)) return true;
    if (/^(false|0|否)$/i.test(value)) return false;
    throw new Error('请填写“是”或“否”。');
  }
  if (types.includes('array')) {
    let entries;
    if (value.startsWith('[')) {
      try { entries = JSON.parse(value); } catch { /* 下方统一提示填写格式。 */ }
    } else {
      entries = value.split(/[、,，;；\r\n]+/u).map(item => item.trim()).filter(Boolean);
      if (!entries.length) throw new Error('请填写至少一项。');
    }
    if (!Array.isArray(entries) || entries.some(item => typeof item !== 'string' || !item.trim())) {
      throw new Error('请用顿号、逗号、分号或换行分隔各项。');
    }
    return entries.map(item => item.trim());
  }
  if (rule?.format === 'date') {
    const date = value.replace(/ 00:00:00(?:\.0+)?$/, '');
    if (!validCalendarDate(date)) throw new Error('请填写有效的日期，格式为 YYYY-MM-DD。');
    return date;
  }
  if (rule?.format === 'date-time') {
    const parts = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i.exec(value);
    const dateTime = parts && (`${parts[1]}T${parts[2]}${parts[3] || ':00'}${parts[4] || '+08:00'}`);
    if (!dateTime || !validDateTime(dateTime)) throw new Error('请填写有效的日期和时间，例如 2026-11-21 09:30。');
    return dateTime;
  }
  return value;
}
function valuePreview(args, actionId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '请填写测算或复核数据');
  const preview = previewValueMeasurement({ ...args, actionId, input });
  return { ...preview, previewToken: digest({ actionId, input, basis: preview.basis }) };
}
const tokenOf = req => /(?:^|;\s*)rd_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
const expiredSessionCookie = 'rd_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
const values = value => value == null ? [] : Array.isArray(value) ? value : [value];
const analysisConfirmationAction = 'requirement.analysis.confirm';
const actionDefinitionId = action => `ACTION-${action.replace(/[^a-zA-Z0-9-]/g, '-')}`;
const analysisConfirmationDefinition = actionDefinitionId(analysisConfirmationAction);
const indicatorContextTypes = new Set(['BusinessGoal', 'Objective', 'KeyResult', 'MetricDefinition', 'MetricObservation']);
const observationScope = ['metricDefinition', 'observes', 'inPeriod'];
const indicatorSnapshotName = '指标计算输入快照';
const indicatorEvidenceNames = new Set([indicatorSnapshotName, '复核发布指标快照']);
const inquiryKind = 'indicator-inquiry';
const governanceReviewTypes = new Set(['ControlledConcept', 'EntityReference', 'SourceRecord', 'DataSource', 'EvaluationRule']);
const accountAuditDefinitions = new Set(['ACTION-account-create', 'ACTION-account-update']);
const inheritedReadFields = {
  ApplicationCase: ['applicationSubject'],
  DocumentVersion: ['documentVersionOf'],
  WorkAllocation: ['workFor', 'workAssignee'],
  ResourceAllocation: ['allocatedResource', 'allocatedTo'],
  CalibrationRecord: ['calibrationOf'],
  ProcurementLine: ['procurementLineOf', 'purchasesItem', 'supportedBy'],
  Quote: ['hasCustomer', 'forOpportunity', 'supportedBy'],
  QuoteLine: ['quoteLineOf', 'quotedItem', 'supportedBy'],
  ContractObligation: ['obligationOf'],
  TestRequest: ['targetsVersion', 'requestPlan', 'aboutEntity'],
  TestExecution: ['executionRequest'],
  TestResult: ['resultOfExecution'],
  Release: ['targetsVersion'],
  KeyResult: ['keyResultOf', 'metricDefinition'],
  MetricObservation: [...observationScope, 'aboutEntity', 'supportedBy'],
  EntityReference: ['mapsToEntity'],
  SourceRecord: ['sourceOfRecord', 'aboutEntity', 'supportedBy'],
  ValueCalculation: valueCalculationReferences,
};

function confirmedFeedbackLinks(records) {
  return records.flatMap(item => {
    if (item.type !== 'ActionExecution' || !item.frozen || item.data.executesAction !== analysisConfirmationDefinition) return [];
    const [requirementId, ...feedbackIds] = values(item.data.aboutEntity);
    return feedbackIds.length ? [{ requirementId, feedbackIds }] : [];
  });
}
const workspaceRecordIndexes = new WeakMap();
// 已归档项目和任务保留历史关联，不再参与共享需求的反向归属判断。
function requirementProjectId(item) {
  if (item.archived) return null;
  return item.type === 'Task' ? item.data.taskInProject : isA(item.type, 'Project') ? item.id : null;
}
function indexWorkspaceRecords(records) {
  const byId = new Map();
  const projectsByRequirement = new Map();
  const feedbackByRequirement = new Map();
  for (const record of records) {
    byId.set(record.id, record);
    const requirements = values(record.data.addressesRequirement);
    if (!requirements.length) continue;
    const projectId = requirementProjectId(record);
    if (!projectId) continue;
    for (const id of requirements) {
      if (!projectsByRequirement.has(id)) projectsByRequirement.set(id, new Set());
      projectsByRequirement.get(id).add(projectId);
    }
  }
  for (const { requirementId, feedbackIds } of confirmedFeedbackLinks(records)) {
    feedbackByRequirement.set(requirementId, [...(feedbackByRequirement.get(requirementId) || []), ...feedbackIds]);
  }
  const organizationRows = records.filter(row => row.type === 'Person' || isManagedOrganization(row));
  workspaceRecordIndexes.set(records, { byId, projectsByRequirement, feedbackByRequirement, organizationRows });
}
function recordById(records, id) {
  const index = workspaceRecordIndexes.get(records);
  return index ? index.byId.get(id) : records.find(record => record.id === id);
}
function confirmedFeedbackIds(requirementId, records) {
  const index = workspaceRecordIndexes.get(records);
  if (index) return index.feedbackByRequirement.get(requirementId) || [];
  return confirmedFeedbackLinks(records).filter(link => link.requirementId === requirementId).flatMap(link => link.feedbackIds);
}
function canReadFeedbackIds(user, ids, records, visited = new Set()) {
  return ids.every(id => {
    const feedback = recordById(records, id);
    return feedback?.type === 'Feedback' && canRead(user, feedback, records, new Set(visited));
  });
}

export function canRead(user, record, records = [], visited = new Set()) {
  if (!record) return false;
  const libraryAccess = knowledgeLibraryAccess(user, record, records, user.knowledgeAdministrator);
  if (libraryAccess !== undefined) {
    const sourceId = record.knowledgeLibrary.sourceId;
    if (!libraryAccess || !sourceId) return libraryAccess;
    const source = recordById(records, sourceId);
    return Boolean(source && !source.knowledgeLibrary && !source.archived && !source.deleted
      && !visited.has(record.id) && canRead(user, source, records, new Set([...visited, record.id])));
  }
  if (user.role === 'admin') return true;
  if (isSensitivePersonnelRecord(record.type)) return directorCanReviewPersonnel(user, record, records, workspaceRecordIndexes.get(records));
  if (knowledgeReadGrant(record)) return false;
  if (user.managementOrgId !== undefined && (accountAuditDefinitions.has(record.id)
      || (record.type === 'ActionExecution' && accountAuditDefinitions.has(record.data.executesAction)))) return false;
  const securityLevel = record.data.securityLevel;
  if (securityLevel === 'restricted' && (!user.personId || record.data.ownedBy !== user.personId)
      && !canReadSharedKnowledge(record, user.personId, records)) return false;
  if (securityLevel === 'confidential' && user.role === 'viewer') return false;
  if (user.managementOrgId !== undefined && securityLevel !== 'restricted'
      && (securityLevel === 'confidential' || isPersonalBusinessRecord(record))
      && (user.role === 'viewer' || (!isAssignedTo(user, record)
        && !(isManagementRole(user.role) && managerCanMaintain(user, record, records, projectScope(record, records), workspaceRecordIndexes.get(records)))))) return false;
  if (isA(record.type, 'Requirement') && !visited.has(record.id)) {
    const relatedIds = values(record.data.aboutEntity);
    const feedbackIds = new Set(confirmedFeedbackIds(record.id, records));
    for (const id of relatedIds) if (recordById(records, id)?.type === 'Feedback') feedbackIds.add(id);
    if (!canReadFeedbackIds(user, [...feedbackIds], records, new Set([...visited, record.id]))) return false;
  }
  if (isRegisteredRecordSource(record)) {
    if (visited.has(record.id)) return false;
    visited.add(record.id);
    return canRead(user, recordById(records, record.data.sourceKey), records, visited);
  }
  const generatedEvidenceName = record.type === 'DocumentVersion' && record.frozen && record.data.nameZh?.replace(/ · 1\.0$/u, '');
  const scopedDocument = ['Document', 'DocumentVersion'].includes(record.type)
    && (user.managementOrgId !== undefined || values(record.data.aboutEntity)
      .some(id => isSensitivePersonnelRecord(recordById(records, id)?.type)));
  const sourceFields = indicatorEvidenceNames.has(generatedEvidenceName) || governanceEvidenceNames.has(generatedEvidenceName)
    || scopedDocument ? ['documentVersionOf', 'aboutEntity'] : inheritedReadFields[record.type]
    || (isSignedPrice(record) ? ['priceFor', 'aboutEntity', 'supportedBy']
      : record.type === 'Issue' && record.data.recordBasis === applicationFollowUpKind ? ['affects', 'governedBy', 'supportedBy']
      : record.type === 'ValueClaim' && values(record.data.valueCalculatedFrom).length ? ['valueCalculatedFrom', 'supportedBy']
      : record.type === 'Document' && (indicatorEvidenceNames.has(record.data.nameZh) || governanceEvidenceNames.has(record.data.nameZh)) ? ['aboutEntity']
      : isProductVersionPlan(record) || (record.type === 'Report' && [costReportKind, projectWeeklyReportKind].includes(record.data.reportKind)) ? ['aboutEntity', 'plansFor', 'supportedBy'] : []);
  if (sourceFields.length && !visited.has(record.id)) {
    visited.add(record.id);
    const sources = sourceFields.flatMap(key => values(record.data[key]));
    if (generatedEvidenceName === indicatorSnapshotName) {
      const observation = records.find(item => item.type === 'MetricObservation' && values(item.data.supportedBy).includes(record.id));
      sources.push(...observationScope.flatMap(key => values(observation?.data[key])));
    }
    if (sources.some(id => !canRead(user, recordById(records, id), records, visited))) return false;
  }
  if (systemRecords.has(record.type) && !visited.has(record.id)) {
    visited.add(record.id);
    const targets = ['auditFor', 'aboutEntity', 'stateOf', 'reviews', 'decisionAbout'].flatMap(key => values(record.data[key]));
    if (targets.some(id => { const target = recordById(records, id); return target && !canRead(user, target, records, visited); })) return false;
  }
  return true;
}
const scopeRelations = new Set(['revisionOfRequirement', 'coversRequirement', 'tracesRequirement', 'planRequirement', 'targetsVersion', 'resultOfExecution', 'resultForCase', 'executionPlan', 'batchOf', 'deliverableOf', 'baselineFor', 'workFor', 'allocatedTo', 'amountFor', 'allocatedFromCost', 'calculationFor', 'usageFor', 'usedVersion', 'submissionFor', 'examinationCase', 'feeCase', 'documentVersionOf', 'reviews', 'decisionAbout', 'versionOf', 'affects', 'blocks', 'aboutEntity']);
function projectScope(record, records, visited = new Set()) {
  if (visited.has(record.id)) return [];
  visited.add(record.id);
  const ids = new Set();
  if (isA(record.type, 'Project')) ids.add(record.id);
  for (const [field, value] of Object.entries(record.data)) {
    if (!catalog.relations[field]) continue;
    for (const id of values(value)) {
      const target = recordById(records, id);
      if (target && isA(target.type, 'Project')) ids.add(id);
      if (target?.type === 'Task' && target.data.taskInProject) ids.add(target.data.taskInProject);
      if (target && scopeRelations.has(field)) for (const project of projectScope(target, records, visited)) ids.add(project);
    }
  }
  const identities = [record.id, record.data.revisionOfRequirement].filter(Boolean);
  // 只有直接承接需求的项目和任务参与归属计算。
  const index = workspaceRecordIndexes.get(records);
  if (index) {
    for (const id of identities) for (const projectId of index.projectsByRequirement.get(id) || []) ids.add(projectId);
  } else {
    for (const related of records) {
      if (!related.data.addressesRequirement) continue;
      const projectId = requirementProjectId(related);
      if (projectId && values(related.data.addressesRequirement).some(id => identities.includes(id))) ids.add(projectId);
    }
  }
  return [...ids].filter(Boolean);
}
export function canWrite(user, record, records) {
  if (user.expiresAt && Date.parse(user.expiresAt) <= Date.now()) return false;
  if (!canRead(user, record, records) || user.role === 'viewer') return false;
  const libraryAccess = knowledgeLibraryWritable(user, record);
  if (libraryAccess !== undefined) return libraryAccess;
  if (isRegisteredRecordSource(record) || isBuiltInSourceChannel(record)) return false;
  if (user.role === 'admin') return true;
  if (isSensitivePersonnelRecord(record.type)) return false;
  if (record.type === 'KnowledgeItem' && record.data.securityLevel === 'restricted' && record.data.ownedBy !== user.personId) return false;
  if (governanceRecords.has(record.type) || (user.managementOrgId !== undefined && isOrganizationAuthority(record.type))) return false;
  const parentField = lineParentField[record.type];
  if (parentField) {
    const parent = recordById(records, record.data[parentField]);
    const parentType = record.type === 'ProcurementLine' ? 'ProcurementOrder' : 'Quote';
    if (parent?.type !== parentType || !canWrite(user, parent, records)) return false;
  }
  if (!isManagementRole(user.role)) return isAssignedTo(user, record);
  const projects = projectScope(record, records);
  if (user.managementOrgId !== undefined) return managerCanMaintain(user, record, records, projects, workspaceRecordIndexes.get(records));
  return projects.every(id => recordById(records, id)?.data.ownedBy === user.personId);
}
const testRequestActions = new Set(['test.request.submit', 'test.request.accept', 'test.request.execute',
  'test.request.complete', 'test.request.return', 'test.request.withdraw']);
export function canRunRecordAction(user, record, records, actionId, input) {
  if (record.knowledgeLibrary) return false;
  if (isSensitivePersonnelRecord(record.type))
    return actionId === 'people.review' && directorCanReviewPersonnel(user, record, records, workspaceRecordIndexes.get(records));
  if (actionId === 'test.request.submit' && record.type === 'ProductVersion') {
    return canWrite(user, record, records) || (user.role === 'member' && records.some(task => task.type === 'Task'
      && !task.archived && !task.deleted && isAssignedTo(user, task) && canRead(user, task, records)
      && values(task.data.targetsVersion).includes(record.id)));
  }
  if (record.type !== 'TestRequest' || !testRequestActions.has(actionId))
    return canWrite(user, record, records);
  if (actionId === 'test.request.withdraw') {
    return !!user.personId && records.some(item => item.type === 'ActionExecution' && item.frozen
      && item.data.executesAction === actionDefinitionId('test.request.submit')
      && values(item.data.aboutEntity)[1] === record.id && item.data.ownedBy === user.personId);
  }
  // 提测交接按测试负责人的组织办理，开发项目的维护范围仍由原负责人管理。
  if (isManagementRole(user.role) && (isAssignedTo(user, record) || (user.managementOrgId === undefined
    ? canWrite(user, record, records) : managerCanMaintain(user, record, records, [])))) return true;
  if (actionId !== 'test.request.execute') return false;
  if (user.role === 'admin' || user.role === 'member' && isAssignedTo(user, record)) return true;
  return user.role === 'member' && records.some(item => item.type === 'TestCase'
    && !item.archived && !item.deleted && (!input || item.id === input.caseId)
    && values(record.data.aboutEntity).includes(item.id) && canWrite(user, item, records));
}
function canCheckCost(user, record, records) {
  return isManagementRole(user.role) && !record.archived && !record.deleted
    && costCheckCapability.contextTypes.includes(record.type) && canWrite(user, record, records);
}
function costCheckAccess(args) {
  const context = recordOf(args.records, args.contextId, args.user);
  if (!canCheckCost(args.user, context, args.records)) fail(403, '请由该业务的研发经理核对投入成本');
  return args;
}
function costReportOperation({ costCheck, references }) {
  const { scope, budget, period, rows, hours, actualAmount, difference } = costCheck;
  const money = value => `${value.toFixed(2)} ${budget.currency}`;
  const effort = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 12 });
  const lastDay = new Date(Date.parse(period.end) - 86_400_000).toISOString().slice(0, 10);
  return { kind: 'create', type: 'Report', data: {
    nameZh: `${scope.title} · ${costReportKind}`,
    reportKind: costReportKind,
    reportedDate: shanghaiDate(),
    aboutEntity: [...new Set([scope.id, ...references.map(item => item.id)])],
    description: [
      `核算期间 ${period.title}（${period.start} 至 ${lastDay}）`,
      `人工预算 ${budget.title} · ${money(budget.amount)} · ${budget.taxBasis} · ${budget.accountingBasis}`,
      `已确认工时 ${effort.format(hours)} 人时 · 折算人工成本 ${money(actualAmount)}`,
      `成本差额（折算人工成本减预算） ${money(difference)}`,
      '',
      '工时与费率明细',
      ...rows.map(({ log, person, rate, reportedDate, hours, amount }) =>
        `${reportedDate} · ${log.title}${person ? ` · ${person.title}` : ''} · ${effort.format(hours)} 人时 × ${rate.unitPrice} ${budget.currency}/人时 · ${rate.title} ${rate.revisionId || `记录版本 ${rate.version}`} · ${money(amount)}`),
    ].join('\n'),
  } };
}
function withinRecordScope(record, canReadId) {
  return !systemRecords.has(record.type)
    || [...values(record.data.auditFor), ...values(record.data.aboutEntity), ...values(record.data.stateOf)].every(canReadId);
}
function isFrozenRecord(item, records) {
  if (item.frozen) return true;
  // 早期已批准的请假和已生效的安排未写冻结标记，仍按原审批状态保留。
  if (item.type === 'LeaveRequest') return recordById(records, item.data.currentStatus)?.data.nameZh === '已批准';
  return item.type === 'WorkAllocation' && ['已生效', '已结束'].includes(recordById(records, item.data.currentStatus)?.data.nameZh);
}
function projectVisibleRecord(user, record, records, isVisible) {
  const data = { ...record.data };
  for (const key of Object.keys(data)) if (catalog.relations[key]) {
    data[key] = Array.isArray(data[key]) ? data[key].filter(isVisible) : isVisible(data[key]) ? data[key] : null;
  }
  const maintain = !isFrozenRecord(record, records) && !systemRecords.has(record.type) && canWrite(user, record, records) && lineDraftOpen(record, records);
  return { ...record, data, canEdit: maintain && !record.archived && !record.deleted, canDelete: maintain && !record.deleted, canRestore: maintain && !!record.deleted };
}
function readableRecords(user, records) {
  const readable = records.filter(r => canRead(user, r, records));
  const readableIds = new Set(readable.map(r => r.id));
  return readable.filter(r => withinRecordScope(r, id => readableIds.has(id)));
}
function visibleRecords(user, records) {
  // 报价、治理等入口也会逐条核对可读与可编辑范围，索引只归本次读取的数组所有。
  if (!workspaceRecordIndexes.has(records)) indexWorkspaceRecords(records);
  const visible = readableRecords(user, records);
  const allowed = new Set(visible.map(r => r.id));
  return visible.map(record => projectVisibleRecord(user, record, records, id => allowed.has(id)));
}
function visibleRecord(user, target, records) {
  indexWorkspaceRecords(records);
  const readable = new Map([[target.id, true]]);
  const canReadId = id => {
    if (!readable.has(id)) readable.set(id, canRead(user, recordById(records, id), records));
    return readable.get(id);
  };
  if (!withinRecordScope(target, canReadId)) return undefined;
  return projectVisibleRecord(user, target, records, id => canReadId(id) && withinRecordScope(recordById(records, id), canReadId));
}
const httpOperations = /^\/api\/(health|session|login|logout|catalog|state|records|files|accounts|account|audit|export|import|roster|assistant|workbench|wence|knowledge-library|skill-center|personal-memory|indicator-inquiry|feedback-analysis|requirement-analysis|weekly-review|work-reports|product-version-planning|project-planning|governance-review|quote-preparation|procurement-preparation|resource-scheduling|staffing-match)(?:\/|$)/u;
const recordOperations = /^\/api\/records\/[^/]+\/(actions|files|archive|restore|analysis-origin|application-preparation|value-measurement)(?:\/|$)/u;
function httpOperation(route) {
  if (!route?.startsWith('/api/')) return 'page';
  const operation = httpOperations.exec(route)?.[1];
  if (operation === 'records') {
    const detail = recordOperations.exec(route)?.[1];
    if (detail) return 'records.' + detail;
    if (route !== '/api/records') return 'records.detail';
  }
  return operation || 'api';
}
function omitKnowledgeBody(record) {
  if (!isA(record.type, 'KnowledgeItem') || !Object.hasOwn(record.data, 'answerText')) return record;
  const data = { ...record.data };
  delete data.answerText;
  return { ...record, data, knowledgeBodyOmitted: true };
}
function recycledKnowledge(user, records, visibleIds) {
  return records.filter(record => canRestoreKnowledgeDraft(user, record))
    .map(({ id, type, version, deletedAt, updatedAt, data }) => ({
      id, type, version, deletedAt, updatedAt, deleted: true, canRestore: true,
      data: { nameZh: data.nameZh, ownedBy: visibleIds.has(data.ownedBy) ? data.ownedBy : undefined },
      knowledgeLibrary: { status: 'draft' },
    }));
}
// 同一批待办只扫描一次在用明细，办理时仍按最新权限复核。
function lineAccessReason(user, records) {
  let lines;
  return (id, actionId) => {
    const purchase = actionId === 'procurement.submit' || actionId === 'procurement.approve';
    if (!purchase && actionId !== 'quote.approve') return '';
    if (!lines) {
      lines = new Map();
      for (const item of records) {
        if (item.deleted || item.archived || !Object.hasOwn(lineParentField, item.type)) continue;
        const parent = item.data[lineParentField[item.type]];
        if (!lines.has(parent)) lines.set(parent, []);
        lines.get(parent).push(item);
      }
    }
    if (!lines.get(id)?.some(item => !canRead(user, item, records))) return '';
    return purchase ? '采购明细有当前岗位无法核对的依据，请由申请人核对资料权限'
      : '报价明细有当前岗位无法核对的依据，请由经办人核对资料权限';
  };
}
function inboxNotifications(user, records, all) {
  const filing = user.role !== 'viewer' && user.personId
    ? applicationReminders(records).filter(item => item.followUp && item.application.data.ownedBy === user.personId) : [];
  const filedIds = new Set(filing.map(item => item.application.id));
  const candidates = records.filter(record => !filedIds.has(record.id) && (record.canEdit
    || (!record.frozen && !record.archived && !record.deleted && directorCanReviewPersonnel(user, record, all, workspaceRecordIndexes.get(all)))
    || (record.type === 'TestRequest' && canRunRecordAction(user, record, all, 'test.request.accept'))
    || (record.frozen && ['ProcurementOrder', 'DeliveryBatch'].includes(record.type)
    && !record.deleted && !record.archived && canWrite(user, record, all))));
  const lineBlock = lineAccessReason(user, all);
  const notifications = inboxItems(candidates, all, user).filter(item => !lineBlock(item.id, item.actionId));
  for (const { application, stage, replyDue } of filing) {
    notifications.push({ id: application.id, title: application.data.nameZh, status: stage, actionLabel: '跟进主办方办理进度',
      actionReason: replyDue ? '待答复轮次最近截止日：' + replyDue : '', actionEnabled: true, dueAt: replyDue ?? null });
  }
  return notifications;
}
function recordOf(records, id, user) {
  const record = records.find(r => r.id === id);
  if (!canRead(user, record, records)) fail(404, '记录不存在或无访问权限');
  return record;
}
function checkVersion(record, version) { if (!Number.isInteger(version) || record.version !== version) fail(409, '记录已被更新，请刷新后重新操作'); }
function openDraft(record, records) {
  const status = recordById(records, record.data.currentStatus);
  return !record.frozen && !record.archived && !record.deleted && (!status || status.data.nameZh === '草稿');
}
const lineParentField = { ProcurementLine: 'procurementLineOf', QuoteLine: 'quoteLineOf' };
function lineDraftOpen(record, records) {
  const field = lineParentField[record.type];
  const parent = field && recordById(records, record.data[field]);
  return !parent || openDraft(parent, records);
}
function checkLineDraft(record, records) {
  if (!lineDraftOpen(record, records)) fail(409, record.type === 'QuoteLine' ? '报价已进入审批，明细随报价版本一并保留' : '采购申请已提交，明细随审批和到货流程办理');
}
function checkPendingWorkLog(item, records, user) {
  if (item.type === 'WorkLog' && !item.archived && ['已提交', '待评审'].includes(recordById(records, item.data.currentStatus)?.data.nameZh))
    checkWorkLog(item, records, user);
}
const procurementLines = (records, orderId) => records.filter(item => item.type === 'ProcurementLine'
  && item.data.procurementLineOf === orderId && !item.deleted && !item.archived);
const quoteLines = (records, quoteId) => records.filter(item => item.type === 'QuoteLine'
  && item.data.quoteLineOf === quoteId && !item.deleted && !item.archived);
const canPrepareOpportunityQuote = (record, records, user) => record.type === 'Opportunity' && !record.archived && !record.deleted
  && canWrite(user, record, records) && values(record.data.hasCustomer).every(id => canRead(user, records.find(item => item.id === id), records));
const canPrepareExistingQuote = (record, records, user) => record.type === 'Quote' && openDraft(record, records)
  && canWrite(user, record, records) && quoteLines(records, record.id).every(line => !line.frozen && canWrite(user, line, records));
const procurementDraftToken = (order, records) => digest({ id: order.id, version: order.version,
  lines: procurementLines(records, order.id).map(line => [line.id, line.version]).sort() });
function referencesTo(id, records) {
  return records.filter(item => !item.deleted && !item.archived && item.id !== id && !systemRecords.has(item.type)
    && Object.entries(item.data).some(([key, value]) => catalog.relations[key] && values(value).includes(id)));
}
function editable(record, user, records) {
  if (!canWrite(user, record, records)) fail(403, '无权维护此对象');
  if (systemRecords.has(record.type)) fail(403, '正式办理与审计记录只能由业务动作生成');
  if (record.deleted) fail(409, '记录已删除，请先在回收站恢复');
  if (record.archived) fail(409, '记录已归档');
  if (isFrozenRecord(record, records)) fail(409, '记录已冻结，请通过业务变更形成新修订');
  checkLineDraft(record, records);
}
function checkReferences(data, records, user) {
  for (const [key, value] of Object.entries(data)) {
    if (!catalog.relations[key]) continue;
    for (const id of values(value)) {
      const target = records.find(r => r.id === id);
      if (target && !canRead(user, target, records)) fail(403, '关联对象不在授权范围内');
      if (target?.deleted) fail(409, `关联对象「${target.data.nameZh || target.id}」已删除，请先恢复`);
    }
  }
}
function record(type, id, data) { const now = date(); return { id, type, data: { entityId: id, isSynthetic: true, ...data }, version: 1, frozen: false, archived: false, deleted: false, createdAt: now, updatedAt: now }; }
function mergeRecordEdit(input, target, records, user) {
  const patchMode = Object.hasOwn(input, 'changes');
  const fields = patchMode ? input.changes : input.data;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) fail(400, '缺少对象内容');
  const data = patchMode ? { ...target.data, ...fields } : { ...fields };
  if (patchMode) for (const key of Object.keys(fields)) if (fields[key] === null) delete data[key];
  const byId = new Map(records.map(item => [item.id, item]));
  for (const [key, previous] of Object.entries(target.data)) {
    if (!Object.hasOwn(catalog.relations, key) || (patchMode && !Object.hasOwn(fields, key))) continue;
    const hidden = values(previous).filter(ref => !canRead(user, byId.get(ref), records));
    if (!hidden.length) continue;
    if (Array.isArray(previous)) {
      const requested = values(data[key]);
      const previousVisible = previous.filter(ref => !hidden.includes(ref));
      data[key] = canonical(requested) === canonical(previousVisible) ? previous : [...new Set([...requested, ...hidden])];
    } else if (data[key] == null || data[key] === previous) data[key] = previous;
    else fail(403, '当前关联须由有权查看原依据的经办人修改');
  }
  const addedReferences = Object.fromEntries(Object.entries(data).filter(([key]) => Object.hasOwn(catalog.relations, key))
    .map(([key, value]) => [key, values(value).filter(ref => !values(target.data[key]).includes(ref))]));
  checkReferences(addedReferences, records, user);
  return data;
}
function prepareCreate(input, records, user) {
  if (typeof input.type !== 'string' || !Object.hasOwn(catalog.classes, input.type) || !input.data || typeof input.data !== 'object' || Array.isArray(input.data)) fail(400, '对象类型或内容无效');
  if (systemRecords.has(input.type)) fail(403, '正式办理与审计记录只能由业务动作生成');
  if (input.type === 'TestExecution' && input.data.executionRequest) fail(403, '请从提测单登记执行和结果');
  if (input.type === 'ExternalWorkOrder' && input.data.actualEnd != null) fail(403, '请在客户工单中办理关闭并登记实际关单日');
  const id = input.data.entityId || `${input.type}-${randomUUID()}`;
  if (typeof id !== 'string' || id.length > 160 || !/^[\p{L}\p{N}_.:-]+$/u.test(id)) fail(400, '统一标识只能包含文字、数字、点、横线、下划线或冒号');
  if (records.some(r => r.id === id)) fail(409, '统一标识已存在');
  const owner = records.some(r => r.id === user.personId && !r.deleted) ? user.personId : undefined;
  const draft = records.find(r => !r.deleted && r.type === 'ControlledConcept' && r.data.nameZh === '草稿');
  if (input.data.currentStatus && input.data.currentStatus !== draft?.id) fail(403, '新对象须从草稿开始，通过业务动作变更状态');
  if (input.type === 'EntityReference' && input.data.mappingStatus != null && input.data.mappingStatus !== 'Proposed') fail(422, '请先登记待核对映射，再办理来源核对');
  const created = record(input.type, id, { ...input.data, entityId: id, isSynthetic: true, ownedBy: input.data.ownedBy || owner,
    ...(input.type === 'EntityReference' && { mappingStatus: 'Proposed' }), ...(draft ? { currentStatus: draft.id } : {}) });
  if (created.type === 'ValueCalculation') prepareValueCalculation(created);
  const scope = [...records, created];
  if (!canWrite(user, created, scope)) fail(403, '无权在此范围新建对象');
  checkProjectOrganization(user, created, scope);
  checkLineDraft(created, scope);
  checkReferences(created.data, scope, user);
  return created;
}
function checkProjectOrganization(user, project, records) {
  if (isManagementRole(user.role) && user.managementOrgId !== undefined && isA(project.type, 'Project')
      && values(project.data.belongsToOrg).length && !managerCanMaintain(user, project, records, []))
    fail(403, '请选择管理范围内的项目所属组织');
}
function businessText(value, label, required = true) {
  if (typeof value !== 'string' || value.trim().length > 6000 || required && !value.trim()) fail(422, `请填写有效的${label}`);
  return value.trim();
}
function uploadedFile(input, recordId, user) {
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 240 || /[\r\n\x00]/.test(input.name)) fail(400, '文件名称无效');
  if (typeof input.content !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.content)) fail(400, '无法读取附件，请重新选择文件');
  const content = Buffer.from(input.content, 'base64');
  if (!content.length || content.length > 5 * 1024 * 1024) fail(413, '文件须为1字节至5MB');
  const file = {
    id: randomUUID(), recordId, name: input.name.replace(/[\\/]/g, '_'),
    mediaType: typeof input.mediaType === 'string' ? input.mediaType.slice(0, 100) : 'application/octet-stream',
    size: content.length, sha256: createHash('sha256').update(content).digest('hex'), createdAt: date(), createdBy: user.id,
  };
  return { file, content };
}
function addActionAudit(records, user, action, subjectIds, requestId, description) {
  const definitionId = actionDefinitionId(action);
  if (!records.some(r => r.id === definitionId)) records.push({ ...record('ActionDefinition', definitionId, { nameZh: description, versionLabel: '1.0' }), frozen: true });
  const id = `EXEC-${randomUUID()}`;
  const owner = records.some(r => r.id === user.personId) ? { ownedBy: user.personId } : {};
  const businessDay = shanghaiDate();
  records.push({ ...record('ActionExecution', id, { nameZh: description, executesAction: definitionId, idempotencyKey: requestId, executionResult: '成功', aboutEntity: subjectIds, description: `${user.name}：${description}`, actualStart: businessDay, actualEnd: businessDay, ...owner }), frozen: true });
  records.push({ ...record('AuditRecord', `AUDIT-${randomUUID()}`, { nameZh: description, auditFor: [...subjectIds, id], recordedAt: date(), executionResult: '成功', description: `${user.name}：${description}`, ...owner }), frozen: true });
  return id;
}
function withVersions(before, after) {
  const old = new Map(before.map(r => [r.id, r]));
  const now = date();
  return after.map(r => {
    const previous = old.get(r.id);
    if (!previous) return { ...r, version: 1, createdAt: r.createdAt || now, updatedAt: now };
    if (r === previous) return previous;
    if (canonical([previous.data, previous.frozen, previous.archived, !!previous.deleted, previous.deletedAt, previous.deletedBy]) === canonical([r.data, r.frozen, r.archived, !!r.deleted, r.deletedAt, r.deletedBy])) return previous;
    return { ...r, version: previous.version + 1, createdAt: previous.createdAt, updatedAt: now };
  });
}
async function bodyOf(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) fail(415, '提交内容无法识别，请刷新页面后重试');
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 8 * 1024 * 1024) fail(413, '请求内容超过8MB限制'); chunks.push(chunk); }
  try { const data = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(); return data; } catch { fail(400, '提交内容无法识别，请刷新页面后重试'); }
}

function localOriginAllowed(origin, host) {
  const url = URL.parse(origin);
  return url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['4187', '4188', host.split(':').at(-1)].includes(url.port);
}

const attemptWindowMs = 60_000;

export function pruneExpiredAttempts(attempts, now = Date.now()) {
  for (const [key, limit] of attempts) {
    if (limit.until < now) attempts.delete(key);
  }
}

export function createApp({ seed, memoryBackend = createHindsightMemory(), weknoraClient = createWeKnoraClient(), skillHub, filename = resolve(root, seed ? 'data/workspace.sqlite' : 'data/work.sqlite'), initialPassword, initialAdmin, publicOrigin, deploymentHold, analysisLearningRuntimeOptions, knowledgeRuntimeOptions, businessDiscussionRuntimeOptions, dailyRuntimeOptions, workReportRuntimeOptions, projectPlanningRuntimeOptions, productVersionPlanningRuntimeOptions, projectExecutionRuntimeOptions, changeImpactRuntimeOptions, testDesignRuntimeOptions, inspectionRectificationRuntimeOptions, applicationPreparationRuntimeOptions, quotePreparationRuntimeOptions, indicatorInquiryRuntimeOptions, governanceReviewRuntimeOptions, weeklyReportRuntimeOptions, workbenchRuntimeOptions, wenceRuntimeOptions } = {}) {
  const entry = publicOrigin ? URL.parse(publicOrigin) : null;
  if (publicOrigin && (!entry || entry.protocol !== 'http:' || entry.pathname !== '/' || entry.username || entry.password || entry.search || entry.hash)) {
    throw new Error('RD_NEXUS_ORIGIN 须填写完整的 HTTP 访问地址，可含端口');
  }
  const workDatabase = !seed;
  const store = openStore(filename, seed, initialPassword, initialAdmin);
  const modelSettings = createModelSettings(store.db);
  const knowledgeReview = createKnowledgeReview(store.db);
  const personalMemory = createPersonalMemory(store.db, memoryBackend);
  const sharedMemory = memoryBackend && createSharedMemory(store, memoryBackend);
  const weknora = weknoraClient && createWeKnoraLibrary(store.db, weknoraClient, recordIds => {
    const selected = new Set(recordIds), texts = new Map();
    for (const item of ordinaryKnowledgeSources(store.records())) {
      const body = item.data.answerText;
      if (selected.has(item.id) && item.knowledgeLibrary && typeof body === 'string' && body.trim()) {
        texts.set(item.id, [item.data.nameZh, body].join('\n\n'));
      }
    }
    return texts;
  });
  const retiredKnowledge = () => store.records().filter(row => row.knowledgeLibrary?.status === 'withdrawn'
    || row.knowledgeLibrary?.archive).map(row => row.id);
  const administrator = initialAdmin?.username || 'Eclipseic1848';
  const libraryContext = user => ({ user, store, canRead, administrator });
  const reviewSubject = row => ({ id: row.id, seriesId: row.knowledgeLibrary.seriesId, ownerId: row.knowledgeLibrary.owner });
  function describeKnowledgeReview(actor, item, records = store.records(), includeOwners = false) {
    const row = recordById(records, item.id);
    if (!row?.knowledgeLibrary) return;
    const subject = reviewSubject(row);
    const manages = actor.role !== 'viewer' && knowledgeReview.currentOwner(subject) === actor.id;
    const publishes = canPublishKnowledge(libraryContext(actor), row, records);
    const accounts = store.accounts();
    const nameFor = id => {
      const account = accounts.find(account => account.username === id);
      return recordById(records, account?.personId)?.data.nameZh || account?.name || id;
    };
    const canTransfer = item.active && publishes;
    const canReceive = account => account.active && account.personId && account.role !== 'viewer'
      && (!account.expiresAt || Date.parse(account.expiresAt) > Date.now())
      && values(recordById(records, account.personId)?.data.belongsToOrg)
        .some(id => containsOrganization(row.knowledgeLibrary.organizationId, id, records))
      && canRead({ ...account, knowledgeAdministrator: administrator }, row, records);
    const owners = canTransfer && includeOwners ? accounts.filter(canReceive)
      .map(account => ({ id: account.username, name: nameFor(account.username) })) : undefined;
    const result = knowledgeReview.describe(subject, actor.id, {
      canManage: actor.role !== 'viewer' && (manages || publishes),
      canSetReview: item.canEdit || (item.active && (manages || publishes)), canGiveFeedback: item.active,
    }, nameFor);
    if (result.lastReview?.revisionId && !canRead(actor, recordById(records, result.lastReview.revisionId), records))
      delete result.lastReview.revisionId;
    return { ...result, canCompleteReview: item.active && result.canManage, canTransfer, owners };
  }
  function knowledgeReviewNotices(actor, records, all) {
    return ordinaryKnowledgeSources(records, false, all).flatMap(row => {
      if (!row.knowledgeLibrary || actor.role === 'viewer') return [];
      const subject = reviewSubject(row);
      const manages = knowledgeReview.currentOwner(subject) === actor.id;
      const publishes = canPublishKnowledge(libraryContext(actor), row, all);
      if (!manages && !publishes) return [];
      const review = knowledgeReview.describe(subject, actor.id, { canManage: true, canSetReview: true, canGiveFeedback: true }, () => undefined);
      const withdrawal = publishes && review.lastReview?.decision === 'requestWithdrawal';
      const pending = manages && (review.due || review.feedback.some(item => item.status === 'open'));
      if (!withdrawal && !pending) return [];
      return [{ id: row.id, title: row.data.nameZh, status: withdrawal ? '待撤回' : '待复审',
        actionLabel: withdrawal ? '核对撤回建议' : '复审知识', actionEnabled: true, dueAt: withdrawal ? null : review.dueOn ?? null,
        route: 'knowledge-library?' + new URLSearchParams({ entry: row.id }) }];
    });
  }
  const syncKnowledgeFiles = id => weknora?.sync([id]).catch(error => {
    console.error('知识原件索引同步失败', error instanceof Error ? error.name : 'Error');
  });
  async function searchIndexedKnowledge(query, currentSources, cache) {
    const ids = () => currentSources().filter(row => row.knowledgeLibrary).map(row => row.id);
    const key = JSON.stringify([query, ids().sort()]);
    const fetchHits = () => weknora.search(query, ids).catch(() => []);
    if (cache && !cache.has(key)) cache.set(key, fetchHits());
    const results = cache ? await cache.get(key) : await fetchHits();
    const current = new Map(currentSources().map(row => [row.id, row]));
    return results.flatMap(hit => {
      const item = current.get(hit.recordId);
      if (!item) return [];
      const file = hit.fileId && filesForRecord(item.id).find(file => file.id === hit.fileId);
      if (hit.fileId && !file) return [];
      if (!file) {
        const parts = recordPassages(item).filter(part => hit.content.includes(part.text));
        if (parts.length) return parts.map(part => ({ item, location: part.location, snippet: part.text }));
      }
      const locations = hit.locations.length ? hit.locations : [{ label: '原文摘录' }];
      return locations.map(({ label, page, quote }) => ({ item, file, location: label, page, quote, snippet: quote || hit.content }));
    });
  }
  const memoryCommand = (user, message, requestId, parsePreference = true) => personalMemory.command(user.id, message, draft =>
    writeKnowledgeLibrary({ ...libraryContext(user), input: { ...draft, action: 'save', scope: 'center', requestId } }).item, parsePreference);
  const readKnowledgeAttachments = knowledgeAttachmentReader(store.db);
  const selectFiles = store.db.prepare('SELECT id,recordId,name,mediaType,size,sha256,createdAt,createdBy FROM files WHERE recordId=?');
  const filesForRecord = id => selectFiles.all(id);
  const priceOptions = (obligation, records, user) => signedPriceOptions(obligation, records.filter(item => canRead(user, item, records)), filesForRecord);
  const insertFile = store.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)');
  const saveFile = (file, content) => insertFile.run(file.id, file.recordId, file.name, file.mediaType, file.size, file.sha256, file.createdAt, file.createdBy, content);
  const attempts = new Map();
  const authentication = new Map();
  const checkDatabase = store.db.prepare('SELECT 1 FROM users LIMIT 1');
  async function inAuthenticationOrder(key, action) {
    const previous = authentication.get(key) ?? Promise.resolve();
    const operation = previous.then(action, action);
    authentication.set(key, operation);
    try {
      return await operation;
    } finally {
      if (authentication.get(key) === operation) authentication.delete(key);
    }
  }
  function attemptWindow(key) {
    const now = Date.now();
    let limit = attempts.get(key);
    if (!limit || limit.until < now) {
      limit = { count: 0, until: now + attemptWindowMs };
      attempts.set(key, limit);
    }
    return limit;
  }
  function indexedRecords() {
    const records = store.records();
    indexWorkspaceRecords(records);
    return records;
  }
  function learningAccess(user, recordId, write, records = store.records()) {
    const record = recordById(records, recordId);
    return !!record && !record.archived && !record.deleted && (write ? canWrite(user, record, records) : canRead(user, record, records));
  }
  const skillSources = createSkillHubSources(store);
  const sourceAccess = analysisSourceAccess(store, (user, id, records = store.records()) => {
    const account = store.activeAccount(user.id);
    const record = recordById(records, id);
    return account && record && !record.archived && !record.deleted && canRead({ ...user, ...account }, record, records);
  }, id => skillSources.bySkillHubId(id)?.recordId);
  function canReadAnalysisSources(user, value, records = store.records()) {
    return (value?.feedbackIds || []).every(id => canRead(user, recordById(records, id), records))
      && sourceAccess.canRead(user, value, records);
  }
  const visibleThread = (thread, records, user, readRecord) =>
    projectVisibleThread(thread, records, user, readRecord, canReadAnalysisSources, workspaceRecordIndexes.get(records)?.byId);
  const learning = createAnalysisLearning(store, {
    canReadRecord: (user, id, records) => learningAccess(user, id, false, records),
    canPublishRecord: (user, id, records) => learningAccess(user, id, true, records),
    canReadSources: canReadAnalysisSources,
  });
  function canManageSkillSource(user, id) {
    return feedbackAdmin(user, administrator) && learningAccess(user, id, true)
      && learning.published(user).some(entry => entry.recordId === id);
  }
  const skillCenter = skillHub && createSkillCenter(store, skillHub, {
    publishedSources: user => new Map(learning.published(user).map(entry => [entry.recordId, entry.skill?.name])),
    canReadSource: (user, id) => learning.published(user).some(entry => entry.recordId === id),
    sourceSkillName: (user, id) => learning.published(user).find(entry => entry.recordId === id)?.skill?.name,
    maintainerName: '系统管理员',
    canManageSource: canManageSkillSource,
    canImport: user => feedbackAdmin(user, administrator),
    canReview: user => !feedbackAdmin(user, administrator) && isManagementRole(user.role)
      && (skillHub.reviewers || []).includes(user.id.toLowerCase()),
    canClaim: (user, id, entry) => learningAccess(user, id, true) && canReadAnalysisSources(user, entry)
      && canReadAnalysisSources(user, store.analysisOrigin(id)),
  }, skillSources);
  const analysisWorkspace = createAnalysisWorkspace(store, learning, canReadAnalysisSources, sourceAccess.dependencies,
    skillCenter?.selectForTurn);

  function withTurnSkills(run, user, input, currentUser, assistantKey, runtimeOptions) {
    if (!skillCenter) return run;
    return async (request, ...settings) => {
      if (request.assistantId !== assistantKey && request.assistantId !== assistantKey + '-review') return run(request, ...settings);
      const history = request.input.turns || request.input.history || [];
      const query = [input.question, input.message, request.input.question, history.findLast(turn => turn.role === 'user')?.content]
        .find(value => typeof value === 'string' && value.trim())?.trim()
        || skillAssistantOptions.find(option => option.id === assistantKey)?.label || '';
      const manual = input.skillMode === 'manual' || (!input.skillMode && input.skill);
      let clarification;
      const skills = await skillCenter.selectForTurn(user, {
        assistantKey, skillMode: input.skillMode, skill: input.skill, query, history, currentUser,
        runtimeOptions, onQuestion: question => { clarification = question; },
      });
      const result = await run({ ...request, skills: [...(request.skills || []), ...skills], ...(manual && { preferredSkillId: skills[0]?.id }),
        systemPrompt: clarification ? request.systemPrompt + '\n如需区分办理目标，请在答复中询问：' + clarification : request.systemPrompt,
      }, ...settings);
      if (result.runtime?.skillLoads?.length) {
        const actor = currentUser();
        if (actor?.id !== user.id) fail(401, '请重新登录');
        if (!canReadAnalysisSources(actor, { reuse: { skills: result.runtime.skillLoads } })) fail(403, '办理方法的来源权限已变化，请重新办理');
      }
      return result;
    };
  }
  async function recentSkillTurns(user) {
    const recent = [];
    function readableTurns(turns) {
      const readableThreads = new Map(), records = indexedRecords();
      const canReadItem = id => {
        const row = recordById(records, id);
        return row && !row.deleted && !row.archived && canRead(user, row, records);
      };
      function readableThread(turn) {
        const thread = store.thread(user.id, turn.threadId);
        if (!thread) return null;
        if (thread.kind === 'requirement-analysis') {
          if (!canReadAnalysisSources(user, thread, records)) return null;
          return { page: 'analysis/' + thread.id, thread };
        }
        if (['project-planning', 'product-version-planning'].includes(thread.kind)) {
          const workspace = thread.kind === 'project-planning' ? planning : versionPlanning;
          const page = thread.kind + '/' + encodeURIComponent(thread.requirementId);
          try {
            const view = workspace.get(user, thread.requirementId, undefined, thread.id, records);
            return { page, thread: view.threads.find(item => item.id === thread.id) };
          } catch (error) {
            if (![403, 404, 409].includes(error.status)) throw error;
            return null;
          }
        }
        if (thread.kind === 'assistant-run' && thread.capabilityId === 'project-weekly-review') {
          if (!thread.sourceIds.every(canReadItem) || !canReadAnalysisSources(user, { reuse: { skills: thread.result.skillLoads } }, records)) return null;
          const separator = thread.contextId.lastIndexOf(':');
          const page = 'project-weekly-review/' + encodeURIComponent(thread.contextId.slice(0, separator));
          return { page, date: thread.contextId.slice(separator + 1), thread };
        }
        const path = { 'knowledge.search': 'assistant/knowledge/', 'test.design': 'assistant/test-design/' }[thread.capabilityId];
        if (!path || (thread.contextId && !canReadItem(thread.contextId))) return null;
        return { page: path + encodeURIComponent(thread.contextId || ''), thread: visibleThread(thread, records, user, canRead) };
      }
      return turns.flatMap(turn => {
        if (!/^skillhub-(\d+)-\d+$/u.test(turn.skillId)) return [];
        if (!readableThreads.has(turn.threadId)) readableThreads.set(turn.threadId, readableThread(turn));
        const view = readableThreads.get(turn.threadId);
        const loads = view?.date ? view.thread.result.skillLoads
          : view?.thread?.messages.find(message => message.id === turn.messageId)?.skillLoads;
        if (!loads?.some(skill => skill.id === turn.skillId && (!skill.recordId || canReadItem(skill.recordId)))) return [];
        const params = new URLSearchParams({ turn: turn.messageId });
        if (turn.kind !== 'requirement-analysis') params.set('conversation', turn.threadId);
        if (view.date) params.set('date', view.date);
        return [{ ...turn, route: view.page + '?' + params }];
      });
    }
    const size = 30;
    for (let offset = 0; recent.length < 8; offset += size) {
      const turns = store.skillTurns(user.id, size, offset);
      if (!turns.length) break;
      const allowed = readableTurns(turns);
      const skillId = entry => entry.skillId.split('-')[1];
      const visible = await skillCenter.visibleRecent(user, new Set(allowed.map(skillId)));
      recent.push(...allowed.filter(entry => visible.has(skillId(entry))));
      if (turns.length < size) break;
    }
    return recent.slice(0, 8);
  }
  const feedback = createFeedback(store, (actor, thread, turn, username) => {
    const records = store.records(), byId = new Map(records.map(row => [row.id, row]));
    const readable = id => {
      const row = byId.get(id);
      return row && !row.deleted && !row.archived && canRead(actor, row, records);
    };
    if (thread.kind === 'wence') {
      const accounts = store.accounts();
      const author = accounts.find(account => account.id === username && account.active
        && (!account.expiresAt || Date.parse(account.expiresAt) > Date.now()));
      if (!author || (actor.id !== author.id && !feedbackAdmin(actor, administrator))) return false;
      const profile = wenceProfile(author, administrator, records, accounts);
      const owner = { ...author, knowledgeAdministrator: administrator };
      return !!profile && (turn.dependencies || []).every(readable)
        && canViewWenceTurn({ user: owner, records, profile, canRead: row => canRead(owner, row, records) }, turn);
    }
    if (!canReadAnalysisSources(actor, thread, records)) return false;
    const ids = [thread.requirementId, thread.recordId, ...(thread.sourceIds || []), ...(thread.basisIds || []),
      ...(thread.accessIds || []), ...(thread.referenceIds || []), ...(turn.sourceIds || []), ...(turn.businessReadIds || []),
      ...(turn.knowledgeReadIds || []), ...(turn.references || []).map(ref => ref.id), ...(turn.proposal?.preconditions || []).map(ref => ref.id)];
    if (thread.contextId && byId.has(thread.contextId)) ids.push(thread.contextId);
    return ids.filter(Boolean).every(readable);
  }, kind => assistantCapabilities({ role: 'admin' }).find(item => item.id === kind)?.label);
  function commit(before, after, user, action, ids, requestId, message, importFile, batch) {
    const account = store.accounts().find(item => item.username === user.id);
    if (!account?.active || account.role !== user.role || account.personId !== user.personId
        || account.managementOrgId !== user.managementOrgId
        || (account.expiresAt && Date.parse(account.expiresAt) <= Date.now())) fail(401, '当前授权已失效，请重新登录');
    const executionId = addActionAudit(after, user, action, ids, requestId, message);
    const sourced = workDatabase ? registerRecordSources(before, after, { user, action, requestId, importFile }) : after;
    const updated = withVersions(before, sourced);
    if (batch) {
      // 新建日报只追加记录。复用前缀，确保其他业务动作不能误用增量校验。
      if (before.some((item, i) => updated[i] !== item)) throw new Error('批量填报不能修改原记录');
      const additions = updated.slice(before.length);
      batch.validate(additions);
      store.save(additions);
      batch.records = updated;
    } else {
      validateAll(updated);
      const previousRecords = new Set(before);
      store.save(updated.filter(item => !previousRecords.has(item)));
    }
    store.audit(user.id, action, ids[0] || '', '成功', message, ids);
    return { message, executionId, record: updated.find(r => r.id === ids[0]) };
  }
  const workReports = createWorkReportWorkspace({ store, canRead, canWrite, runtimeOptions: workReportRuntimeOptions,
    submitWorkLog(batch, user, data) {
      const before = batch.records;
      batch.validate ??= appendValidator(before);
      const record = prepareCreate({ type: 'WorkLog', data }, before, user);
      const deleted = new Map(before.filter(item => item.deleted).map(item => [item.id, item]));
      const working = [...before.map(item => item.deleted ? { ...item, archived: true } : item), record];
      const { records, message } = runAction(working, record.id, 'worklog.submit', {}, user);
      const after = records.map(item => deleted.get(item.id) || item);
      return commit(before, after, user, 'worklog.submit', [record.id], randomUUID(), message, undefined, batch).record.id;
    },
  });
  const planning = createProjectPlanningWorkspace({
    store, canRead, canWrite, prepareCreate, commit, digest, canReadOrigin: canReadAnalysisSources,
    canReadSkillHistory: canReadAnalysisSources,
    generate: (request, actor, input = {}, currentUser = () => actor) => generateProjectPlan(request, {
      run: withTurnSkills(withModelAudit(actor, 'project-planning', projectPlanningRuntimeOptions?.run), actor,
        input, currentUser, 'project-planning', projectPlanningRuntimeOptions),
    }),
    getVersionPlan: (user, requirementId, records) => versionPlanning.latestPlan(user, requirementId, records),
  });
  const versionPlanning = createProductVersionPlanningWorkspace({
    store, canRead, canWrite, prepareCreate, commit, digest, requirementContext: planning.requirementContext, canReadSkillHistory: canReadAnalysisSources,
  });
  function inspectQuote(records, user, opportunityId, quoteId) {
    const quote = quoteId ? recordOf(records, quoteId, user) : null;
    if (quote && !canPrepareExistingQuote(quote, records, user)) fail(403, '请由报价经办人维护草稿');
    const linked = values(quote?.data.forOpportunity);
    const visible = visibleRecords(user, records);
    const opportunities = visible.filter(item => item.type === 'Opportunity' && !item.archived && !item.deleted
      && (linked.length ? linked.includes(item.id) : canPrepareOpportunityQuote(item, records, user)));
    if (opportunityId && !opportunities.some(item => item.id === opportunityId)) fail(403, '请选择可办理的关联商机');
    return quotePreparation({ records: visible, opportunities, opportunityId, quoteId });
  }
  function inquiryReadable(thread, records, user) {
    return thread?.kind === inquiryKind && thread.referenceIds.every(id => {
      const target = recordById(records, id);
      return target && !target.deleted && !archivedForBusiness(target) && canRead(user, target, records);
    });
  }
  function inspectGovernance(records, user, input) {
    const { contextId, catalogKind, catalogId, candidate } = input;
    const visible = visibleRecords(user, records);
    const view = governanceReview({ records: visible, contextId, catalogKind, catalogId, candidate });
    const subject = visible.find(item => item.id === view.context?.id);
    return { ...view, canSuggest: user.role === 'admin', canSave: user.role === 'admin' && !!subject?.canEdit, reviewToken: digest(view) };
  }
  function readWorkbench(user) {
    const all = indexedRecords();
    const active = visibleRecords(user, all).filter(item => !item.deleted && !archivedForBusiness(item));
    return { all, records: active, desk: workbenchData(active, inboxNotifications(user, active, all)) };
  }
  async function chatInWorkbench(token, input, offered, previousSources, savedId) {
    const currentUser = () => store.session(token) || fail(401, '请重新登录');
    const actor = currentUser();
    function toolScope(user, { all, records, desk }) {
      const canReport = user.role !== 'viewer' && records.some(item => item.id === user.personId && isA(item.type, 'Person'));
      const source = { user, records: all, canRead, canWrite };
      return createWorkbenchTools({ desk, records, personId: user.personId,
        scheduling: { week: (personId, date) => personWeeklyView({ ...source, personId, date }),
          ...(isManagementRole(user.role) && { tasks: () => staffingTasks(source), match: query => staffingMatch({ ...source, query }),
            options: () => resourceSchedulingOptions(source), window: (resourceId, start, end) => resourceWindow({ ...source, resourceId, start, end }),
            schedule: query => resourceSchedule({ ...source, query }) }) },
        readReport: canReport ? day => workReports.view(user, day) : undefined });
    }
    const initial = readWorkbench(actor);
    const initialRecords = new Map(initial.records.map(row => [row.id, row]));
    const modelVisibleIds = new Set(initial.records.filter(row => !isSensitivePersonnelRecord(row.type)).map(row => row.id));
    const scope = toolScope(actor, initial);
    const reads = [];
    const historySourceIds = new Set();
    function collectSources(value, visibleIds) {
      if (typeof value === 'string' && visibleIds.has(value)) historySourceIds.add(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(item => collectSources(item, visibleIds));
    }
    async function toolReadsStillMatch(user, workspace, evidence) {
      if (!reads.length) return true;
      const latest = toolScope(user, workspace);
      for (const { name, args, fingerprint } of reads) {
        const tool = latest.tools.find(item => item.name === name);
        if (!tool) return false;
        const result = await tool.execute(...args);
        if (digest(result) !== fingerprint) return false;
        if (result && !result.isError) evidence?.push({ name, query: args[0], result });
      }
      return true;
    }
    currentAssistantStream()?.setPreviewCheck(async () => {
      const user = currentUser();
      const historyIds = Array.isArray(input.history) ? input.history.flatMap(turn =>
        turn?.role === 'assistant' && Array.isArray(turn.itemIds) && turn.itemIds.every(id => modelVisibleIds.has(id))
          ? turn.itemIds : []) : [];
      const priorIds = new Set([input.contextId, ...previousSources, ...historyIds].filter(Boolean));
      if (!priorIds.size && !reads.length) return true;
      const live = readWorkbench(user);
      const liveRecords = new Map(live.records.map(row => [row.id, row]));
      for (const id of priorIds) {
        const before = initialRecords.get(id), row = liveRecords.get(id);
        if (!before || !row || digest(row) !== digest(before)) return false;
      }
      return toolReadsStillMatch(user, live);
    });
    const tools = scope.tools.map(definition => ({ ...definition, reportsProgress: true, execute: async (...args) => {
      const user = currentUser();
      const workspace = readWorkbench(user);
      const live = toolScope(user, workspace);
      const tool = live.tools.find(item => item.name === definition.name);
      const meter = currentAssistantUsage();
      if (!tool) {
        meter?.recordStep('本次查询未办理', { source: '当前账号的业务权限', action: '查询前重新核对可办事项。', result: '当前无权查询，未读取业务资料。' });
        fail(403, '当前账号无法查询这项业务。');
      }
      const title = toolProgress(tool.name, args[0]);
      const step = meter?.status(title, true);
      const visible = new Map(workspace.records.map(row => [row.id, row]));
      const complete = result => {
        if (!meter) return;
        const details = workbenchQueryEvidence(tool.name, args[0], result, visible, id => historySourceIds.add(id));
        const preview = !['admin', 'director'].includes(user.role) ? scopedQueryPreview(tool.name, result, details) : undefined;
        meter.recordStep(queryOutcome(title, result), details, step, preview);
      };
      let result;
      try { result = await tool.execute(...args); }
      catch (error) { complete(null); throw error; }
      for (const [id, item] of live.items) scope.items.set(id, item);
      for (const [id, link] of live.links) scope.links.set(id, link);
      collectSources(result, visible);
      reads.push({ name: tool.name, args, fingerprint: digest(result) });
      complete(result);
      return result;
    } }));
    const memoryReply = await memoryCommand(actor, input?.message, input?.requestId, false);
    const preferences = personalMemory.list(actor.id).filter(item => !item.pending).map(({ id, text }) => ({ id, text }));
    const saved = preferences.find(item => item.id === savedId);
    const run = withModelAudit(actor, 'workbench', workbenchRuntimeOptions?.run);
    async function answerFromTools(request, options) {
      try {
        return await run(request, options);
      } catch (error) {
        if (!reads.length || !reachedReadLimit(error)) throw error;
        // 重新执行的是已登记的只读核对。结果发生变化时，不能继续使用旧资料。
        const stream = currentAssistantStream();
        stream?.signal.throwIfAborted();
        const user = currentUser(), evidence = [];
        if (!await toolReadsStillMatch(user, readWorkbench(user), evidence)) fail(409, '相关业务记录已更新，请重新提问。');
        if (!evidence.length) throw error;
        stream?.signal.throwIfAborted();
        return run({ ...request, tools: [], input: { ...request.input, 本轮查询结果: evidence },
          systemPrompt: request.systemPrompt + '\n已结束查询。只根据本轮查询结果回答，未核实的部分说明缺少什么依据。保持原有输出格式。' }, options);
      }
    }
    const reply = memoryReply ? { ...memoryReply, items: [], itemIds: [], personalCommand: true } : await answerWorkbench(input,
      { ...scope, tools, today: initial.desk.today, visibleIds: modelVisibleIds, offered, saved: saved?.text, savedId: saved?.id, preferences,
        observeMemoryIntent: diagnosis => store.audit(actor.id, 'assistant.memory.intent', 'workbench',
          ['invalid', 'clarify'].includes(diagnosis.action) ? '待核对' : '成功', JSON.stringify(diagnosis)),
        recallDocumentPreferences: query => personalMemory.recalledPreferences(actor.id, query) }, {
      ...(workDatabase && { dataRoot: resolve(dirname(filename), 'coremind') }), ...workbenchRuntimeOptions,
      run: answerFromTools,
      documentRun: withModelAudit(actor, 'workbench', workbenchRuntimeOptions?.run, false),
      intentRun: withModelAudit(actor, 'workbench.memory-intent', workbenchRuntimeOptions?.intentRun, false),
    });
    const user = currentUser();
    // 回复正文也会引用业务事实，发回前核对模型实际读取的内容。
    if (reads.length) {
      const meter = currentAssistantUsage();
      const verification = meter?.status('正在复核答复用到的业务记录', true);
      if (!await toolReadsStillMatch(user, readWorkbench(user))) fail(409, '相关业务记录已更新，请重新提问。');
      meter?.recordStep('已复核答复所用资料', {
        source: '本轮查询记录和答复所附资料', action: '按当前账号的权限重新核对了 ' + reads.length + ' 次查询的结果。',
        result: reply.items.length ? '查询结果一致，答复附有 ' + reply.items.length + ' 条可打开的业务记录。' : '查询结果一致，本轮没有附带业务记录。',
      }, verification);
    }
    if (reply.memoryDecision?.action === 'forget') {
      const target = preferences.find(item => item.id === reply.memoryDecision.id);
      if (!target) fail(409, '请选择要忘掉的个人记忆。');
      return { ...reply, memoryDecision: { action: 'forget', id: target.id, preference: target.text }, historySourceIds: [...historySourceIds] };
    }
    return { ...reply, historySourceIds: [...historySourceIds] };
  }
  function withModelAudit(user, context, run = runCoreMindJson, allowPreferences = true) {
    async function execute(request, options) {
      const started = performance.now();
      let result = '失败';
      let failure = '';
      let runtime;
      try {
        const usePreferences = allowPreferences && ['workbench', 'wence', 'knowledge.search', 'indicator-inquiry', 'ops.brief', 'cost.period'].includes(context);
        const input = request.input;
        const query = input?.问题 ?? input?.当前问题 ?? input?.question;
        const history = input?.对话 ?? input?.已有对话 ?? input?.history;
        const prior = Array.isArray(history) && typeof query === 'string' && /(?:刚才|上一|继续|换成|改成|按这个)/u.test(query)
          ? history.findLast(turn => turn.role === 'user' || turn.question) : null;
        const previous = prior?.message ?? prior?.content ?? prior?.question;
        // 办理模板和汇总方式才应用表达偏好。直接查具体数值时按业务口径取数。
        const factualQuery = typeof query === 'string'
          && /(?:多少|几人|几小时|什么状态|哪一天)/u.test(query)
          && !/(?:怎么展示|怎么汇总|怎么整理|表格|按.+(?:列|汇总)|先列)/u.test(query);
        const recallQuery = typeof query === 'string' && !factualQuery
          ? [query, previous].filter(Boolean).join('\n').slice(0, 6500) : '';
        const prepared = usePreferences ? await personalMemory.modelRequest(user.id, request, recallQuery) : request;
        currentAssistantUsage()?.status(modelProgress(request.assistantId));
        const stream = currentAssistantStream();
        const reply = stream ? await stream.runModel(() => run(prepared, ...options)) : await run(prepared, ...options);
        runtime = reply?.runtime;
        const correction = replyConflict(reply?.value);
        if (correction) {
          stream?.reset();
          throw Object.assign(new Error('答复中的算式与结果不一致，请重新核算。'), {
            status: 502, code: 'arithmetic_mismatch', runtime, correction,
          });
        }
        result = '成功';
        return reply;
      } catch (error) {
        runtime = error?.runtime;
        const reason = currentAssistantStream()?.guided ? '用户补充要求' : error?.code === 'invalid_model_result' ? '输出格式' : error?.code === 'budget_exceeded' ? '运行预算'
          : error?.code === 'arithmetic_mismatch' ? '算式与结果不一致' : error?.code === 'provider_transient' ? '模型服务暂时异常'
          : ({ 409: '状态冲突', 502: '模型执行', 503: '服务不可用', 504: '超时' }[error?.status] || '未分类');
        failure = '，失败分类 ' + reason;
        throw error;
      } finally {
        const elapsed = Math.round(performance.now() - started);
        const receipt = runtime?.framework === 'CoreMind' && runtime.version && runtime.model && runtime.runId
          ? `，CoreMind ${runtime.version}，模型 ${runtime.model}，运行编号 ${runtime.runId}` : '';
        const recovery = runtime?.transportRetries === 1 ? '，连接中断后重试 1 次' : '';
        store.audit(user.id, 'assistant.model.run', context, result,
          '模型调用耗时 ' + elapsed + ' 毫秒' + failure + recovery + modelParseAudit(runtime) + receipt);
      }
    }
    return async (request, ...options) => {
      try {
        return await execute(request, options);
      } catch (error) {
        if (error?.code !== 'arithmetic_mismatch') throw error;
        // 只重做生成，避免替换同值的其他数量，或重交业务操作。两次调用分别计量和审计。
        currentAssistantUsage()?.recordStep('正在复核计算结果', {
          source: '本轮答复中的算式', action: '逐项核算并对照答复。', result: '发现结果不一致，重新核对相关结论。',
        });
        return execute({ ...request, systemPrompt: request.systemPrompt +
          '\n上次答复计算不一致。服务端复算得到 ' + error.correction +
          '。请按最新输入再核对各项及合计，修正所有相关结论，保留原文、出处和完整输出格式。' }, options);
      }
    };
  }
  const activeStreams = new Map();
  const previewVersion = previewVersionReader(store.db);
  const readWorkspaceSnapshot = createWorkspaceSnapshotReader(store.db, previewVersion, indexedRecords);
  const server = httpServer((req, res) => modelSettings.run(() => {
    const path = req.url.split('?', 1)[0];
    if (!wantsAssistantStream(req, path)) return isAssistantInteraction(req, path)
      ? withAssistantUsage(() => handle(req, res)) : handle(req, res);
    const token = tokenOf(req), actor = store.session(token);
    let before = previewVersion.get(actor?.id ?? ''), previewBlocked = false;
    const canPreview = check => {
      if (previewBlocked || !actor || canonical(store.session(token)) !== canonical(actor)) return false;
      const now = previewVersion.get(actor.id);
      if (now.memory !== before.memory || now.external !== before.external) return false;
      if (now.local === before.local) return true;
      if (!check) return false;
      // 只续送经过本轮来源复核的数据。复核期间再次写入时由整轮校验给出最终回执。
      return Promise.resolve().then(check).then(allowed => {
        const after = previewVersion.get(actor.id);
        previewBlocked = !allowed || canonical(after) !== canonical(now) || canonical(store.session(token)) !== canonical(actor);
        if (!previewBlocked) before = now;
        return !previewBlocked;
      }).catch(() => { previewBlocked = true; return false; });
    };
    return serveAssistantStream(res, path, canPreview, stream => handle(req, res, stream));
  }));
  async function handle(req, res, stream) {
    const started = performance.now();
    const elapsed = () => Number((performance.now() - started).toFixed(1));
    setResponseSecurityHeaders(res);
    const correlationId = randomUUID();
    res.setHeader('X-Request-Id', correlationId);
    let timing, pageRead;
    const send = (status, data, { compress = false } = {}) => {
      if (pageRead) timing.mark('workspace');
      if (user && status < 400 && /assistant|workbench|wence|inquiry|planning|requirement-analysis|weekly-review|work-reports|preparation|governance-review/u.test(route)) {
        feedback.ratings(user.id, data);
        timing?.mark('feedback');
      }
      if (res.destroyed || stream?.finish(status, data)) return;
      const response = JSON.stringify(data);
      if (compress) {
        timing?.mark('json');
        return sendWorkspaceJson(req, res, response, elapsed, undefined, timing);
      }
      const metrics = status === 200 && timing ? timing.header('json') : `app;dur=${elapsed()}`;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Server-Timing': metrics });
      res.end(response);
    };
    let user, route;
    try {
      const host = req.headers.host || '';
      const validHost = entry ? host.toLowerCase() === entry.host : /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host);
      if (!validHost) fail(403, '请从平台访问地址打开');
      const requestUrl = new URL(req.url, entry?.origin ?? `http://${host}`);
      route = requestUrl.pathname;
      const releasePending = deploymentHold && existsSync(deploymentHold);
      if (route === '/api/health' && ['GET', 'HEAD'].includes(req.method)) {
        checkDatabase.get();
        if (releasePending) res.setHeader('X-RD-Nexus-Release-Hold', '1');
        return send(200, { status: 'ok' });
      }
      if (releasePending) return send(503, { error: '工作区正在发布，请稍后重新打开' });
      const token = tokenOf(req);
      function readCurrentUser() {
        const actor = store.session(token);
        if (actor) Object.defineProperty(actor, 'knowledgeAdministrator', { value: administrator });
        return actor;
      }
      user = readCurrentUser();
      if (!['GET', 'HEAD'].includes(req.method)) {
        const origin = req.headers.origin;
        if (req.headers['sec-fetch-site'] === 'cross-site') fail(403, '拒绝跨站请求');
        if (origin && (entry ? origin !== entry.origin : !localOriginAllowed(origin, host))) fail(403, '请在平台页面内提交');
      }
      if (route === '/api/session' && req.method === 'GET') return send(200, { user: user || null });
      if (route === '/api/login' && req.method === 'POST') {
        const data = await bodyOf(req);
        if (typeof data.username !== 'string' || typeof data.password !== 'string' || data.username.length > 100 || data.password.length > 200) fail(400, '请输入有效的账号与密码');
        const key = req.socket.remoteAddress;
        return await inAuthenticationOrder(key, async () => {
          const limit = attemptWindow(key);
          if (limit.count >= 8) fail(429, '尝试次数过多，请一分钟后重试');
          const signedIn = await store.login(data.username, data.password, token);
          if (!signedIn) { limit.count++; store.audit(data.username, 'login', '', '失败', '登录未通过'); fail(401, '账号或密码错误'); }
          attempts.delete(key);
          res.setHeader('Set-Cookie', `rd_session=${signedIn.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`);
          return send(200, { user: signedIn.user });
        });
      }
      if (route.startsWith('/api/') && !user) fail(401, '请先登录');
      if (stream) {
        activeStreams.set(correlationId, { token, stream });
        res.once('close', () => activeStreams.delete(correlationId));
      }
      if (route === '/api/assistant/guide' && req.method === 'POST') {
        const { runId } = await bodyOf(req);
        const active = activeStreams.get(runId);
        if (!active || active.token !== token || !readCurrentUser()) fail(404, '本轮处理已结束');
        active.stream.guide();
        return send(200, { received: true });
      }
      pageRead = req.method === 'GET' && readingPage(route);
      if (pageRead) timing = requestTiming(res, pageRead, correlationId, elapsed);
      if (route === '/api/model-settings' || route === '/api/model-settings/test' || route === '/api/model-settings/transfer') {
        if (!feedbackAdmin(user, administrator)) fail(403, '仅系统管理员可配置模型');
        const sessionId = createHash('sha256').update(token).digest('hex');
        if (route === '/api/model-settings/transfer' && req.method === 'GET') return send(200, { publicKey: modelSettings.publicKey() });
        if (route === '/api/model-settings/test' && req.method === 'POST') {
          const input = await bodyOf(req);
          if (!feedbackAdmin(readCurrentUser() || fail(401, '请重新登录'), administrator)) fail(403, '仅系统管理员可配置模型');
          const result = await modelSettings.test(input, sessionId);
          if (!feedbackAdmin(readCurrentUser() || fail(401, '请重新登录'), administrator)) fail(403, '仅系统管理员可配置模型');
          store.audit(user.id, 'assistant.model.test', 'model-settings', '成功', '测试连接 ' + input.model);
          return send(200, result);
        }
        if (route !== '/api/model-settings') fail(405, '不支持该操作');
        if (req.method === 'GET') return send(200, modelSettings.describe());
        if (req.method === 'PUT') {
          const input = await bodyOf(req);
          const saved = store.transaction(() => {
            const actor = readCurrentUser() || fail(401, '请重新登录');
            if (!feedbackAdmin(actor, administrator)) fail(403, '仅系统管理员可配置模型');
            const result = modelSettings.save(input, sessionId);
            const changedKeys = Object.keys(input.receipts ?? {});
            store.audit(actor.id, 'assistant.model.configure', 'model-settings', '成功',
              `助手使用 ${result[result.active]}，DeepSeek 选用 ${result.deepseek}，Qwen 选用 ${result.qwen}` +
              (changedKeys.length ? '，更新密钥 ' + changedKeys.join('、') : ''));
            return result;
          });
          return send(200, saved);
        }
      }
      if (route === '/api/assistant/reply-feedback' && req.method === 'PUT') return send(200, feedback.rate(user, await bodyOf(req)));
      if (route === '/api/assistant/feedback-admin' || route.startsWith('/api/assistant/feedback-admin/')) {
        if (!feedbackAdmin(user, administrator)) fail(403, '仅系统管理员可管理助手反馈');
        const id = decodeURIComponent(route.slice('/api/assistant/feedback-admin/'.length));
        if (!id && req.method === 'GET') return send(200, feedback.list(requestUrl.searchParams));
        if (id && req.method === 'GET') return send(200, feedback.detail(user, id));
        if (id && req.method === 'PUT') {
          const input = await bodyOf(req);
          const actor = readCurrentUser();
          if (!feedbackAdmin(actor, administrator)) fail(403, '仅系统管理员可管理助手反馈');
          return send(200, feedback.resolve(actor, id, input));
        }
        fail(405, '请选择有效的反馈操作');
      }
      if (route === '/api/logout' && req.method === 'POST') {
        store.logout(token); res.setHeader('Set-Cookie', expiredSessionCookie); return send(200, { message: '已退出登录' });
      }
      if (req.method === 'POST' && (route === '/api/account/password' || route === '/api/accounts/password')) {
        const reset = route === '/api/accounts/password';
        if (reset && user.role !== 'admin') fail(403, '仅系统管理员可以重置账号密码');
        const input = await bodyOf(req);
        const username = reset ? input.username : user.id;
        if (reset && (typeof username !== 'string' || !accountUsernamePattern.test(username))) fail(400, '请选择要重置密码的账号');
        if (reset && username === user.id) fail(400, '请在修改密码中修改自己的密码');
        if (typeof input.newPassword !== 'string' || input.newPassword.length < 10 || input.newPassword.length > 200) fail(400, '新密码须为10至200个字符');
        if (!reset && (typeof input.currentPassword !== 'string' || input.currentPassword.length > 200 || !input.currentPassword)) fail(400, '请输入有效的当前密码');
        const key = 'change-password:' + username;
        return await inAuthenticationOrder(key, async () => {
          if (!store.session(token)) fail(401, '请先登录');
          if (!reset) {
            const limit = attemptWindow(key);
            if (limit.count >= 8) fail(429, '尝试次数过多，请一分钟后重试');
            const verified = await store.authenticate(username, input.currentPassword);
            if (!store.session(token)) fail(401, '请先登录');
            if (!verified) {
              limit.count++;
              fail(400, '当前密码不正确');
            }
            if (input.currentPassword === input.newPassword) fail(400, '新密码须与当前密码不同');
          }
          const credentials = await passwordCredentials(input.newPassword);
          store.transaction(() => {
            const actor = store.session(token);
            if (!actor) fail(401, '请先登录');
            if (reset && actor.role !== 'admin') fail(403, '仅系统管理员可以重置账号密码');
            const account = store.changePassword(username, credentials);
            if (!account) fail(404, '账号不存在');
            store.audit(actor.id, reset ? 'account.password.reset' : 'account.password.change', account.personId, '成功', (reset ? '重置' : '修改') + '账号 ' + username + ' 的密码');
          });
          attempts.delete(key);
          if (!reset) res.setHeader('Set-Cookie', expiredSessionCookie);
          return send(200, { message: reset ? '密码已重置' : '密码已修改，请重新登录' });
        });
      }
      if (route === '/api/catalog' && req.method === 'GET') return await sendWorkspaceJson(req, res, catalogJson, elapsed, catalogEtag);
      if (skillCenter && route === '/api/skill-center' && req.method === 'GET') {
        timing = requestTiming(res, 'skill-center', correlationId, elapsed);
        const query = (requestUrl.searchParams.get('q') || '').trim().slice(0, 120);
        const recordId = requestUrl.searchParams.get('source');
        const favorites = requestUrl.searchParams.get('favorite') === '1';
        const manage = requestUrl.searchParams.get('manage') === '1';
        const page = Number(requestUrl.searchParams.get('page') || '0');
        if (!Number.isSafeInteger(page) || page < 0) return send(400, { error: '页码无效' });
        const assistant = requestUrl.searchParams.get('assistant') || '';
        if (favorites && !recordId && requestUrl.searchParams.get('view') === 'picker') {
          const options = await skillCenter.picker(user, assistant, readCurrentUser);
          timing.mark('skills');
          return send(200, options);
        }
        const catalog = await skillCenter.list(user, query, recordId, favorites, page, manage, assistant);
        timing.mark('skills');
        if (!favorites || recordId || requestUrl.searchParams.get('recent') === '0') return send(200, catalog);
        if (catalog.issue) return send(200, { ...catalog, recentIssue: '暂时无法读取近期使用。' });
        try {
          const recent = await recentSkillTurns(user);
          timing.mark('recent');
          return send(200, { ...catalog, recent });
        } catch (error) {
          if (error.status !== 502) throw error;
          timing.mark('recent');
          return send(200, { ...catalog, recentIssue: '暂时无法读取近期使用。' });
        }
      }
      if (skillCenter && route === '/api/skill-center/selection' && req.method === 'GET') {
        const assistant = requestUrl.searchParams.get('assistant') || 'analysis';
        const selection = requestUrl.searchParams.get('skill');
        return send(200, selection ? { skill: await skillCenter.selected(user, selection, assistant) }
          : { skills: await skillCenter.selectable(user, assistant) });
      }
      if (skillCenter && route === '/api/skill-center/preview' && req.method === 'POST') {
        return send(200, await skillCenter.preview(user, (await bodyOf(req)).markdown));
      }
      if (skillCenter && route === '/api/skill-center/draft' && req.method === 'POST') {
        return send(200, await skillCenter.saveDraft(user, await bodyOf(req), readCurrentUser));
      }
      if (skillCenter && route === '/api/skill-center/draft' && req.method === 'GET') {
        return send(200, await skillCenter.drafts(user, requestUrl.searchParams.get('source'), requestUrl.searchParams.get('id')));
      }
      if (skillCenter && route === '/api/skill-center/submit' && req.method === 'POST') {
        return send(200, await skillCenter.submit(user, await bodyOf(req), readCurrentUser));
      }
      if (skillCenter && route === '/api/skill-center/reviews' && req.method === 'GET') {
        return send(200, await skillCenter.reviews(user, requestUrl.searchParams.get('id'), readCurrentUser));
      }
      if (skillCenter && route === '/api/skill-center/reviews' && req.method === 'PUT') {
        return send(200, await skillCenter.decide(user, await bodyOf(req), readCurrentUser));
      }
      if (skillCenter && route === '/api/skill-center/detail' && req.method === 'GET') {
        return send(200, await skillCenter.detail(user, requestUrl.searchParams.get('skill'), requestUrl.searchParams.get('source')));
      }
      if (skillCenter && route === '/api/skill-center/star' && ['PUT', 'DELETE'].includes(req.method)) {
        return send(200, await skillCenter.star(user, (await bodyOf(req)).skill, req.method));
      }
      if (skillCenter && route === '/api/skill-center/lifecycle' && req.method === 'PUT') {
        const input = await bodyOf(req);
        return send(200, await skillCenter.change(user, input.skill, input.action, input.reason, readCurrentUser, input.expectedVersionId));
      }
      if (skillCenter && route === '/api/skill-center/source' && req.method === 'PUT') {
        const input = await bodyOf(req);
        return send(200, await skillCenter.claim(user, input.skill, input.recordId, readCurrentUser, input.expectedVersionId));
      }
      if (route === '/api/knowledge-library' && ['GET', 'POST'].includes(req.method)) {
        return await handleKnowledgeLibrary(
          { req, res, requestUrl, user, token, send, elapsed },
          { store, libraryContext, weknora, weknoraClient, filesForRecord, sharedMemory,
            syncKnowledgeFiles, retiredKnowledge, describeKnowledgeReview, knowledgeReview,
            reviewSubject, recordById, checkVersion, fail, bodyOf },
        );
      }
      if (route === '/api/personal-memory' && ['GET', 'POST'].includes(req.method)) {
        if (req.method === 'GET') return send(200, { memories: personalMemory.list(user.id) });
        const input = await bodyOf(req);
        const actor = store.session(token) || fail(401, '请重新登录');
        return send(200, await personalMemory.apply(actor.id, input));
      }
      if (route === '/api/wence' || route === '/api/wence/chat') {
        const current = (records = store.records()) => {
          const actor = readCurrentUser() || fail(401, '请重新登录');
          const profile = wenceProfile(actor, administrator, records, store.accounts());
          if (!profile) fail(403, '当前账号无法使用问策Agent');
          indexWorkspaceRecords(records);
          return { user: actor, profile, records, canRead: row => canRead(actor, row, records) };
        };
        const initial = current();
        const centerAccess = initial.profile.role === 'center';
        const sharedRecall = new Map(), indexedRecall = new Map();
        const wence = createWence({
          // 列表、详情和出处同步返回；对话跨越模型调用，仍按阶段重新验权。
          user: req.method === 'GET' ? () => initial : current, store, run: withModelAudit(user, 'wence', wenceRuntimeOptions?.run, centerAccess),
          dataRoot: wenceRuntimeOptions?.dataRoot ?? (workDatabase ? resolve(dirname(filename), 'coremind') : undefined),
          command: (message, requestId) => centerAccess ? memoryCommand(user, message, requestId) : personalMemory.command(user.id, message),
          attachments: filesForRecord,
          knowledge: async (rows, query) => {
            const scopeIds = new Set(rows.map(row => row.id));
            const currentSources = records => {
              const latest = current(records);
              return ordinaryKnowledgeSources(latest.records.filter(row => scopeIds.has(row.id) && latest.canRead(row)), false, latest.records);
            };
            const sources = currentSources();
            const ordinary = sharedMemory ? sources.filter(row => !row.knowledgeLibrary) : sources;
            const attachments = await readKnowledgeAttachments(sources.filter(row => !weknora || !row.knowledgeLibrary).map(row => row.id));
            const { top } = searchKnowledgePassages(query, ordinary, attachments);
            const recalled = sharedMemory ? await sharedMemory.search(query, currentSources, sharedRecall) : [];
            const indexed = weknora ? await searchIndexedKnowledge(query, currentSources, indexedRecall) : [];
            const hits = distinctKnowledgeHits([...indexed, ...recalled, ...top]).map(hit => ({ id: hit.item.id, title: hit.item.data.nameZh, location: hit.location, excerpt: hit.snippet,
              revision: hit.item.knowledgeLibrary?.revision, ...(hit.file && { downloadUrl: '/api/files/' + encodeURIComponent(hit.file.id)
                + (hit.page ? '?inline=1#page=' + hit.page : '') }) }));
            return { hits, references: hits.map(({ id, title, location, downloadUrl, revision, excerpt }) => ({ id, title: title + ' · ' + location, downloadUrl,
              ...(revision && downloadUrl && { excerpt: excerpt.slice(0, 1800) }),
              ...(revision && { route: 'knowledge-library?' + new URLSearchParams({ entry: id, location }) }) })) };
          },
        });
        if (route.endsWith('/chat') && req.method === 'POST') return send(200, { thread: await wence.chat(await bodyOf(req)) });
        if (route === '/api/wence' && req.method === 'GET') {
          const evidenceId = requestUrl.searchParams.get('evidenceId');
          if (evidenceId) return send(200, { evidence: wence.evidence(evidenceId) });
          const threadId = requestUrl.searchParams.get('threadId');
          if (threadId) return send(200, { thread: wence.detail(threadId) });
          const id = requestUrl.searchParams.get('beforeId'), updatedAt = requestUrl.searchParams.get('beforeTime');
          return send(200, wence.list(id && updatedAt ? { id, updatedAt } : undefined));
        }
      }
      const historyResponse = await handleConversationHistory({
        route, method: req.method, user, store, params: requestUrl.searchParams,
        readBody: () => bodyOf(req), chatWorkbench: (input, offered, previousSources, savedId) => chatInWorkbench(token, input, offered, previousSources, savedId),
        offerMemory: preference => personalMemory.suggestion(user.id, preference),
        saveMemory: preference => personalMemory.savePreference(user.id, preference),
        forgetMemory: (id, text) => personalMemory.forgetPreference(user.id, id, text),
        readCurrentUser, canReadSkillHistory: canReadAnalysisSources,
        readWorkbenchContext: (id, actor, records = store.records()) => recordOf(records, id, actor),
        referenceReader: (records = store.records()) => {
          const actor = store.session(token);
          return id => {
            const row = recordById(records, id);
            return Boolean(actor && row && !row.deleted && !archivedForBusiness(row) && canRead(actor, row, records));
          };
        },
      });
      if (historyResponse) return send(historyResponse.status, historyResponse.body);
      if (route === '/api/feedback-analysis' && req.method === 'POST') {
        const input = await bodyOf(req);
        const before = store.records();
        const resolveSources = records => feedbackSources(input.feedbackIds, id => recordOf(records, id, user), row => editable(row, user, records));
        const sources = resolveSources(before);
        if (input.requirementId) {
          const target = recordOf(before, input.requirementId, user);
          if (!isA(target.type, 'Requirement') || target.archived || target.deleted) fail(422, '请选择有效需求');
          if (!canWrite(user, target, before)) fail(403, '请选择有权办理的需求');
          const linked = attachFeedback(before, sources, target.id);
          if (linked.ids.length) store.transaction(() => commit(before, linked.records, user, 'feedback.link', linked.ids, randomUUID(), '将客户反馈关联已有需求'));
          return send(200, { recordId: target.id });
        }
        const thread = await prepareFeedbackThread(store, sources);
        const current = resolveSources(store.records());
        if (current.some((row, index) => row.version !== sources[index].version)) fail(409, '反馈已更新，请重新整理');
        store.transaction(() => { store.saveThread(user.id, thread); store.audit(user.id, 'feedback.analyze', sources[0].id, '成功', '从客户反馈开始需求分析'); });
        return send(201, { threadId: thread.id });
      }
      if (route === '/api/requirement-analysis' && req.method === 'GET') {
        timing = requestTiming(res, 'requirement-analysis', correlationId, elapsed);
        const summary = requestUrl.searchParams.get('view') === 'summary';
        const page = analysisWorkspace.threads(user.id, user, conversationCursor(Object.fromEntries(requestUrl.searchParams)), summary);
        timing.mark('history');
        return await send(200, page, { compress: summary });
      }
      if (route === '/api/requirement-analysis/chat' && req.method === 'POST') {
        const thread = await analysisWorkspace.chat(user, await bodyOf(req),
          { run: withModelAudit(user, 'requirement-analysis') }, readCurrentUser);
        return send(200, { thread });
      }
      if (route === '/api/requirement-analysis/learning' && req.method === 'GET') {
        // 没有发布记录或草稿时无需读取业务表。两者同时存在时使用同一份权限依据。
        let records;
        const options = { threadId: requestUrl.searchParams.get('threadId') || undefined,
          readRecords: () => records ??= indexedRecords() };
        return send(200, { published: learning.published(user, options), draft: learning.latestDraft(user, options) });
      }
      if (['/api/requirement-analysis/learning/draft', '/api/requirement-analysis/learning/revise'].includes(route) && req.method === 'POST') {
        const input = await bodyOf(req), current = () => store.session(token) || fail(401, '请重新登录');
        const run = withModelAudit(user, 'analysis-learning', analysisLearningRuntimeOptions?.run);
        return route.endsWith('/revise') ? send(200, { revision: await learning.revise(user, input, current, run) })
          : send(201, { draft: await learning.draft(user, input, current, run) });
      }
      if (route === '/api/requirement-analysis/learning/source' && req.method === 'POST') {
        return send(200, { source: learning.source(user, await bodyOf(req)) });
      }
      if (route === '/api/requirement-analysis/learning/publish' && req.method === 'POST') {
        return send(200, { publication: learning.publish(user, await bodyOf(req)) });
      }
      function readPlanning(operation, workspace, requirementId) {
        timing = requestTiming(res, operation, correlationId, elapsed);
        const before = conversationCursor(Object.fromEntries(requestUrl.searchParams));
        const { records } = readWorkspaceSnapshot();
        timing.mark('records');
        const result = workspace.get(user, requirementId, before, requestUrl.searchParams.get('includeId'), records);
        timing.mark('detail');
        return send(200, result);
      }
      const versionPlanRoute = /^\/api\/product-version-planning\/([^/]+)(?:\/(chat|confirm))?$/.exec(route);
      if (versionPlanRoute) {
        const requirementId = decodeURIComponent(versionPlanRoute[1]);
        const action = versionPlanRoute[2];
        if (!action && req.method === 'GET') return readPlanning('product-version-planning', versionPlanning, requirementId);
        if (action === 'chat' && req.method === 'POST') {
          const input = await bodyOf(req);
          const run = withTurnSkills(withModelAudit(user, 'product-version-planning', productVersionPlanningRuntimeOptions?.run),
            user, input, readCurrentUser, 'product-version-planning', productVersionPlanningRuntimeOptions);
          const thread = await versionPlanning.chat(user, requirementId, input, run, readCurrentUser);
          return send(200, { thread });
        }
        if (action === 'confirm' && req.method === 'POST') return send(200, versionPlanning.confirm(user, requirementId, await bodyOf(req)));
      }
      const projectPlanRoute = /^\/api\/project-planning\/([^/]+)(?:\/(chat|confirm))?$/.exec(route);
      if (projectPlanRoute) {
        const requirementId = decodeURIComponent(projectPlanRoute[1]);
        const action = projectPlanRoute[2];
        if (!action && req.method === 'GET') return readPlanning('project-planning', planning, requirementId);
        if (action === 'chat' && req.method === 'POST') return send(200, { thread: await planning.chat(user, requirementId, await bodyOf(req), readCurrentUser) });
        if (action === 'confirm' && req.method === 'POST') return send(200, planning.confirm(user, requirementId, await bodyOf(req)));
      }
      const analysisRoute = /^\/api\/requirement-analysis\/([a-zA-Z0-9_-]+)(?:\/(materials|artifacts)\/([a-f0-9-]+))?$/.exec(route);
      if (analysisRoute && req.method === 'GET') {
        const [, threadId, collection, materialId] = analysisRoute;
        if (!materialId) {
          timing = requestTiming(res, 'requirement-analysis.detail', correlationId, elapsed);
          const thread = analysisWorkspace.thread(user, threadId);
          timing.mark('detail');
          return await send(200, { thread }, { compress: true });
        }
        const artifact = collection === 'artifacts';
        const file = artifact ? analysisWorkspace.artifact(user, threadId, materialId) : analysisWorkspace.material(user, threadId, materialId);
        if (artifact && requestUrl.searchParams.get('preview') === '1') {
          const preview = await previewOffice(file.format, file.content);
          store.audit(user.id, 'file.preview', threadId, '成功', '预览分析成果：' + file.name);
          return send(200, preview, { compress: true });
        }
        store.audit(user.id, 'file.download', threadId, '成功', (artifact ? '下载分析成果：' : '下载分析附件：') + file.name);
        res.writeHead(200, { 'Content-Type': file.type || 'application/octet-stream', 'Content-Length': file.content.length, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        return res.end(Buffer.from(file.content));
      }
      if (route === '/api/requirement-analysis/confirm' && req.method === 'POST') {
        if (user.role === 'viewer') fail(403, '请由需求经办人确认保存');
        const input = await bodyOf(req);
        if (typeof input.threadId !== 'string' || typeof input.itemId !== 'string') fail(400, '请先选择要确认的需求');
        const thread = analysisWorkspace.forConfirmation(user.id, input.threadId, user);
        const fingerprint = digest({ updatedAt: input.updatedAt, fields: input.fields });
        const previous = store.analysisConfirmation(thread.id, input.itemId);
        const before = store.records();
        const target = previous && recordOf(before, previous.recordId, user);
        if (target && previous.fingerprint === fingerprint && !target.deleted && !target.archived) {
          return send(200, { recordId: target.id, thread: analysisWorkspace.thread(user, thread.id) });
        }
        const { recordInput, snapshot } = prepareAnalysisConfirmation(thread, input, user.id);
        const knowledgeDependencies = sourceAccess.dependencies(thread);
        if (knowledgeDependencies.length) snapshot.knowledgeDependencies = knowledgeDependencies;
        let next;
        if (target) {
          editable(target, user, before);
          const status = before.find(record => record.id === target.data.currentStatus)?.data.nameZh;
          if (status !== '草稿' || before.some(record => !record.deleted && record.data.revisionOfRequirement === target.id)) {
            fail(409, '需求已进入评审流程，请打开需求详情办理后续变更', { conflict: 'review' });
          }
          if (target.version !== previous.recordVersion && input.reviewedVersion !== target.version) {
            fail(409, '需求详情已更新，请核对最新内容后再确认。', {
              conflict: 'record', version: target.version,
              latest: { title: target.data.nameZh, description: target.data.description ?? '', acceptanceCriteria: target.data.acceptanceCriteria ?? '' },
            });
          }
          next = { ...target, data: { ...target.data, ...recordInput.data } };
        } else {
          if (thread.feedbackIds?.length) recordInput.data.aboutEntity = thread.feedbackIds;
          next = prepareCreate(recordInput, before, user);
        }
        const confirmedAt = date();
        store.transaction(() => {
          const after = target ? before.map(record => record.id === next.id ? next : record) : [...before, next];
          const sources = thread.feedbackIds ? feedbackSources(thread.feedbackIds, id => recordOf(before, id, user), row => editable(row, user, before)) : [];
          const linked = attachFeedback(after, sources, next.id);
          const outcome = commit(before, linked.records, user, analysisConfirmationAction, [next.id, ...sources.map(row => row.id)], randomUUID(), target ? '更新需求评估草稿' : '确认分析并保存需求');
          const materials = snapshot.materials.map(material => {
            const fileId = material.feedbackId ? material.id : store.copyAnalysisMaterial(thread.id, material, next.id, user.id);
            return { ...material, ...(fileId && { downloadUrl: `/api/files/${fileId}` }) };
          });
          store.saveAnalysisOrigin(next.id, { ...snapshot, materials, confirmedAt, recordVersion: outcome.record.version, fingerprint });
          const requirements = thread.analysis.requirements.map(item => item.id === input.itemId ? snapshot.assessment : item);
          store.saveThread(user.id, {
            ...thread,
            ...(knowledgeDependencies.length && { knowledgeDependencies }),
            updatedAt: confirmedAt, assessmentAt: confirmedAt,
            ...(thread.review && { review: refreshCounts(thread.review, requirements) }),
            savedItems: { ...thread.savedItems, [input.itemId]: { recordId: next.id, savedAt: confirmedAt } },
            analysis: { ...thread.analysis, requirements },
          });
        });
        return send(target ? 200 : 201, { recordId: next.id, thread: analysisWorkspace.thread(user, thread.id) });
      }
      const originRoute = /^\/api\/records\/([^/]+)\/analysis-origin$/.exec(route);
      if (originRoute && req.method === 'GET') {
        const before = store.records();
        const record = recordOf(before, decodeURIComponent(originRoute[1]), user);
        const snapshot = store.analysisOrigin(record.id);
        if (!snapshot) return send(200, { origin: null });
        const { username, threadId, customerText, assessment, materials, confirmedAt } = snapshot;
        const feedbackIds = new Set([...(snapshot.feedbackIds || []), ...confirmedFeedbackIds(record.id, before),
          ...materials.flatMap(material => values(material.feedbackId))]);
        if (!canReadFeedbackIds(user, [...feedbackIds], before)) fail(404, '记录不存在或无访问权限');
        const storedSources = snapshot.feedbackSources || (feedbackIds.size
          ? (store.thread(username, threadId)?.messages || []).filter(message => feedbackIds.has(message.feedbackId))
            .map(message => ({ id: message.feedbackId, text: message.content }))
          : []);
        const feedbackSources = storedSources.filter(source => feedbackIds.has(source.id)).map(source => ({
          ...source, title: before.find(item => item.id === source.id)?.data.nameZh || source.id,
        }));
        const canReadAssessment = sourceAccess.canRead(user, snapshot, before);
        return send(200, {
          origin: { customerText, assessment: canReadAssessment ? assessment : null, materials, confirmedAt,
            confirmedBy: store.accounts().find(account => account.username === username)?.name || username,
            ...(skillHub?.sourceNamespace && canManageSkillSource(user, record.id) && { canManageSkillSource: true }),
            ...(!canReadAssessment && { assessmentRestricted: true }), ...(feedbackSources.length && { feedbackSources }),
            ...(canReadAssessment && username === user.id && store.thread(username, threadId) && { threadId }) },
        });
      }
      if (route === '/api/weekly-review/department' && req.method === 'GET') {
        return send(200, departmentWeeklyView({ user, records: store.records(), canRead, canWrite,
          date: requestUrl.searchParams.get('date'), organizationId: requestUrl.searchParams.get('organizationId') }));
      }
      const weeklyProject = /^\/api\/weekly-review\/project\/([^/]+)(?:\/(organize|revise|save))?$/.exec(route);
      if (weeklyProject && ((!weeklyProject[2] && req.method === 'GET') || (weeklyProject[2] && req.method === 'POST'))) {
        const input = req.method === 'POST' ? await bodyOf(req) : { date: requestUrl.searchParams.get('date') };
        user = store.session(token);
        if (!user) fail(401, '请先登录');
        const projectId = decodeURIComponent(weeklyProject[1]);
        const inspect = (actor = user) => {
          const before = store.records();
          const view = projectWeeklyView({ projectId, date: input.date, records: before, user: actor, canRead, canWrite });
          return { before, view: { ...view, basisToken: digest(view) } };
        };
        const { view } = inspect();
        if (!weeklyProject[2]) return send(200, view);
        if (input.basisToken !== view.basisToken) fail(409, '周报依据已更新，请重新打开核对');
        const reviewedView = () => {
          const actor = store.session(token) || fail(401, '请先登录');
          const fresh = inspect(actor).view;
          if (fresh.basisToken !== view.basisToken) fail(409, '周报依据已更新，请重新核对');
          return fresh;
        };
        stream?.setPreviewCheck(() => Boolean(reviewedView()));
        if (['revise', 'organize'].includes(weeklyProject[2])) currentAssistantUsage()?.recordStep('已查阅本周项目事实', {
          source: `所选项目在 ${view.period.start} 至 ${view.period.end} 的业务记录`, path: weeklyFactPath(view.facts),
          action: '按项目和周次汇总验收产出、里程碑偏差、阻塞及待协调事项',
          result: view.facts.length ? `有 ${view.facts.length} 条事实可用于本周报告。` : '这一周没有可用于整理的项目事实。',
        });
        if (weeklyProject[2] === 'revise') {
          const question = businessText(input.question, '周报调整要求'), draft = input.description;
          if (typeof draft !== 'string' || !draft.trim() || draft.length > 6000) fail(422, '请先填写或整理周报正文');
          const selection = typeof input.selection === 'string' ? input.selection : '';
          if (selection && !draft.includes(selection)) fail(409, '周报原文已更新，请重新选择要调整的内容');
          const history = Array.isArray(input.history) ? input.history.slice(-8).map(turn => ({
            question: String(turn?.question || '').slice(0, 1500), answer: String(turn?.answer || '').slice(0, 1500),
          })) : [];
          const run = withTurnSkills(withModelAudit(user, 'project-weekly-review', weeklyReportRuntimeOptions?.run),
            user, input, readCurrentUser, 'project-weekly-review', weeklyReportRuntimeOptions);
          const { value, runtime } = await run({ assistantId: 'project-weekly-review', sessionId: undefined,
            tools: [{ ...projectWeeklyEvidence(() => reviewedView().facts), reportsProgress: true }],
            systemPrompt: '你是项目周报助手。根据实际项目事实、对话和经办人当前的正文回答问题。需要调整时，只改用户要求的段落，保留其他手工编辑。没有查实的原因写待核对。返回 JSON {"answer":"简短回复","changes":[{"original":"逐字复制需要替换的原文","replacement":"修订的文字"}]}。每个 original 在正文中必须唯一；有选择原文时仅在所选范围内修改。仅解释时 changes 为空。',
            input: { project: view.project.title, period: view.period, question, history, draft, selection,
              facts: view.facts.slice(0, 20).map(fact => ({ category: fact.category, text: fact.text, sources: fact.references.map(ref => ref.title) })), totalFacts: view.facts.length },
          }, { ...(workDatabase && { dataRoot: resolve(dirname(filename), 'coremind') }), ...weeklyReportRuntimeOptions });
          user = store.session(token);
          if (!user) fail(401, '请先登录');
          if (inspect().view.basisToken !== view.basisToken) fail(409, '周报的业务依据已更新，请重新核对');
          if (typeof value?.answer !== 'string' || !value.answer.trim()) fail(502, '周报调整未完成，请重试');
          const result = { answer: value.answer.trim(), description: applyWeeklyEdits(draft, value.changes, selection),
            ...(runtime?.skillLoads?.length && { skillLoads: runtime.skillLoads }) };
          currentAssistantUsage()?.recordStep('已核对周报修改位置', { source: selection ? '经办人选中的周报原文' : '当前周报正文',
            action: '逐处确认替换位置唯一且在本次修改范围内',
            result: value.changes.length ? `已对照原文处理 ${value.changes.length} 处替换。` : '本轮只回复问题，正文未改动。' });
          const runRecord = saveAssistantRun(store, user, 'project-weekly-review', projectId + ':' + view.period.start, '调整周报',
            { text: question, draft, selection, history, basisToken: view.basisToken }, result, [projectId, ...view.facts.flatMap(fact => fact.references.map(ref => ref.id))]);
          return send(200, runRecord.result);
        }
        if (weeklyProject[2] === 'organize') {
          if (!view.facts.length) fail(422, '这一周暂无可用于整理的项目记录');
          const { run, ...options } = weeklyReportRuntimeOptions || {};
          const execute = withTurnSkills(withModelAudit(user, 'project-weekly-review', run), user, input,
            readCurrentUser, 'project-weekly-review', weeklyReportRuntimeOptions);
          const { value, runtime } = await execute({ assistantId: 'project-weekly-review', sessionId: randomUUID(),
            systemPrompt: '依据所给项目事实改写周报。仅返回 JSON 对象 {"rows":[{"index":事实序号,"text":"一条可回查的周报陈述"}]}。里程碑偏差由平台按原记录展示，请省略该类条目。其余条目按给定依据整理，保留日期、状态、数量和不确定性。不要新增验收、承诺、负责人或日期。没有把握时可省略该条，由系统保留原记录。每条不超过500字。',
            input: { project: view.project.title, period: view.period,
              facts: view.facts.slice(0, 30).map((item, index) => ({ index, category: item.category, text: item.text.slice(0, 700) })) },
          }, { ...(workDatabase && { dataRoot: resolve(dirname(filename), 'coremind') }), ...options });
          user = store.session(token);
          if (!user) fail(401, '请先登录');
          if (inspect().view.basisToken !== view.basisToken) fail(409, '整理期间周报依据已更新，请重新核对');
          if (!Array.isArray(value?.rows) || value.rows.length > 30) fail(502, '项目周报未整理完成，请重试');
          const edited = new Map(), seen = new Set();
          for (const item of value.rows) {
            if (!Number.isInteger(item?.index) || item.index < 0 || item.index >= Math.min(30, view.facts.length)
              || seen.has(item.index) || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 500) {
              fail(502, '项目周报未整理完成，请重试');
            }
            seen.add(item.index);
            if (view.facts[item.index].category !== '里程碑偏差') edited.set(item.index, item.text.trim());
          }
          const description = ['已验收产出', '里程碑偏差', '阻塞事项', '待协调事项'].map(category => {
            const lines = view.facts.flatMap((fact, index) => fact.category === category ? ['- ' + (edited.get(index) || fact.text)] : []);
            const omitted = lines.length - 5;
            return [category, ...lines.slice(0, 5).map(line => line.slice(0, 250)),
              ...(omitted > 0 ? ['另有 ' + omitted + ' 条原始记录可回查。'] : [])].join('\n');
          }).join('\n\n');
          const result = { description, ...(runtime?.skillLoads?.length && { skillLoads: runtime.skillLoads }) };
          currentAssistantUsage()?.recordStep('已按业务事项整理周报正文', { source: '本周项目事实及其对应出处',
            action: '将有效改写对回原始事实，其余使用原记录，按周报四类事项归类',
            result: `${edited.size} 条采用整理后的表述，${view.facts.length - edited.size} 条沿用原文；每类正文最多列出五条。` });
          const runRecord = saveAssistantRun(store, user, 'project-weekly-review', projectId + ':' + view.period.start, '整理周报',
            { text: '根据本周项目事实整理周报', basisToken: view.basisToken }, result, [projectId, ...view.facts.flatMap(fact => fact.references.map(ref => ref.id))]);
          return send(200, runRecord.result);
        }
        const description = businessText(input.description, '项目周报');
        const result = store.transaction(() => {
          const { before, view: fresh } = inspect();
          if (fresh.basisToken !== view.basisToken) fail(409, '周报依据已更新，请重新打开核对');
          const existing = before.find(item => item.type === 'Report' && !item.deleted && !item.archived && item.data.reportKind === projectWeeklyReportKind
            && values(item.data.aboutEntity)[0] === projectId && item.data.plannedStart === fresh.period.start);
          if (existing && existing.id !== fresh.saved?.id) fail(403, '请由有权查看该周报依据的主管维护');
          if (existing) editable(existing, user, before);
          const aboutEntity = [...new Set([projectId, ...fresh.facts.flatMap(item => item.references.map(ref => ref.id))])];
          const data = { nameZh: fresh.project.title + ' · ' + fresh.period.start + '项目周报', description,
            reportKind: projectWeeklyReportKind, aboutEntity, plannedStart: fresh.period.start, plannedEnd: fresh.period.end,
            ...(existing ? {} : { securityLevel: 'confidential', reportedDate: shanghaiDate() }) };
          const record = existing ? { ...existing, data: { ...existing.data, ...data } } : prepareCreate({ type: 'Report', data }, before, user);
          const after = existing ? before.map(item => item.id === record.id ? record : item) : [...before, record];
          checkReferences(record.data, after, user);
          return commit(before, after, user, existing ? 'record.update' : 'record.create', [record.id], randomUUID(), '已保存项目周报');
        });
        return send(200, { ...inspect().view, recordId: result.record.id });
      }
      if (route === '/api/assistant' && req.method === 'GET') {
        const records = indexedRecords();
        const contextId = requestUrl.searchParams.get('contextId');
        const capabilityId = requestUrl.searchParams.get('capabilityId');
        const contextType = requestUrl.searchParams.get('contextType');
        const beforeAt = requestUrl.searchParams.get('beforeAt');
        const beforeId = requestUrl.searchParams.get('beforeId');
        if (contextId) recordOf(records, contextId, user);
        if (contextType && !['Quote', 'Contract'].includes(contextType)) fail(400, '请从合同或报价打开历史对话');
        if ((beforeAt || beforeId) && (!beforeId || !Number.isFinite(Date.parse(beforeAt)))) fail(400, '请刷新历史对话后重试');
        const contextIds = contextType ? records.filter(item => item.type === contextType && !item.deleted && !item.archived && canRead(user, item, records)).map(item => item.id) : undefined;
        const project = thread => {
          const item = visibleThread(thread, records, user, canRead);
          return hasConversationBody(item) ? item : null;
        };
        const page = conversationPage(beforeAt ? { updatedAt: beforeAt, id: beforeId } : undefined,
          options => store.threads(user.id, 'workflow', contextId, capabilityId, { ...options, contextIds }), project);
        return send(200, {
          mode: 'workflow', capabilities: assistantCapabilities(user), dailyTaskIds: dailyTaskIds(user, records, canWrite),
          threads: includeConversation(page.threads, requestUrl.searchParams.get('includeId'), id => {
            const thread = store.thread(user.id, id);
            if (!thread || (thread.kind ?? 'workflow') !== 'workflow') return null;
            if (capabilityId !== null && thread.capabilityId !== capabilityId) return null;
            if (contextId !== null && (thread.contextId ?? '') !== contextId) return null;
            if (contextIds && !contextIds.includes(thread.contextId)) return null;
            return project(thread);
          }),
          nextCursor: page.nextCursor,
        });
      }
      if (route === '/api/work-reports' && req.method === 'GET') {
        return send(200, workReports.view(user, requestUrl.searchParams.get('date')));
      }
      if ((route === '/api/work-reports/draft' && req.method === 'PUT')
          || (['/api/work-reports/organize', '/api/work-reports/submit'].includes(route) && req.method === 'POST')) {
        const input = await bodyOf(req);
        const current = store.session(token);
        if (!current) fail(401, '请先登录');
        const result = route.endsWith('/draft') ? workReports.update(current, input)
          : route.endsWith('/submit') ? workReports.submit(current, input)
          : await workReports.organize(current, input, withModelAudit(current, 'employee-work-report', workReportRuntimeOptions?.run), readCurrentUser);
        if (!store.session(token)) fail(401, '请重新登录');
        if (route.endsWith('/organize')) {
          const view = workReports.view(current, input.date);
          const runRecord = saveAssistantRun(store, current, 'work-report.organize', view.date, '整理工作原文',
            { text: input.sourceText, version: input.version, preferredWorkId: input.preferredWorkId }, result,
            view.candidates.map(candidate => candidate.id));
          return send(200, runRecord.result);
        }
        return send(200, result);
      }
      const inquiryHistory = /^\/api\/indicator-inquiry\/([a-f0-9-]+)$/.exec(route);
      if (inquiryHistory && req.method === 'GET') {
        const thread = store.thread(user.id, inquiryHistory[1]);
        if (!inquiryReadable(thread, store.records(), user)) fail(404, '这条问数记录不可查看，请从指标页面重新查询');
        return send(200, thread.response);
      }
      if (route === '/api/indicator-inquiry' && ['GET', 'POST'].includes(req.method)) {
        const records = indexedRecords();
        const input = req.method === 'GET' ? Object.fromEntries(requestUrl.searchParams) : await bodyOf(req);
        if (input.threadId !== undefined && (typeof input.threadId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.threadId)))
          fail(400, '请选择有效的问数会话');
        const previous = input.threadId && store.thread(user.id, input.threadId);
        if (input.threadId && !inquiryReadable(previous, records, user)) fail(404, '这次问数不可查看，请重新提问');
        const legacy = previous?.response.facts;
        const selection = previous?.selection || (legacy ? { metricId: legacy.metric.id, scopeId: legacy.scope.id,
          periodId: legacy.period.id, keyResultId: legacy.target?.keyResult.id } : Object.fromEntries(
          ['contextId', 'metricId', 'scopeId', 'periodId', 'keyResultId'].map(key => [key, input[key] || undefined])));
        const view = indicatorInquiry({ ...selection, records: records.filter(item => canRead(user, item, records)) });
        if (req.method === 'GET') {
          const page = conversationPage(conversationCursor(input),
            options => store.threads(user.id, inquiryKind, null, null, options), thread => {
            if ((selection.contextId && !thread.referenceIds.includes(selection.contextId)) || !inquiryReadable(thread, records, user)) return null;
            const { id, question, askedAt, turns } = thread.response;
            return { id, question: turns?.[0]?.question || question, askedAt };
          });
          return send(200, { ...view, history: page.threads, nextCursor: page.nextCursor });
        }
        const question = typeof input.question === 'string' ? input.question.trim() : '';
        if (!question || question.length > 400) fail(422, '请填写 400 字以内的经营问题');
        const facts = view.facts;
        if (!facts) fail(422, '请选择指标、统计对象和统计期间');
        const turns = previous?.response.turns || (previous ? [{ question: previous.response.question, answer: previous.response.answer, askedAt: previous.response.askedAt }] : []);
        if (previous && input.turnCount !== turns.length) fail(409, '会话已有新回答，请从最近问数重新打开');
        const bound = { ...selection, ...view.selected };
        const readableNow = () => {
          const actor = store.session(token), all = indexedRecords();
          if (actor?.id !== user.id) fail(401, '请重新登录后查询');
          if (previous && !inquiryReadable(previous, all, actor)) fail(403, '统计范围已更新，请重新选择指标和统计对象');
          return all.filter(item => canRead(actor, item, all));
        };
        const checks = [];
        const checkRead = read => (...args) => {
          const result = read(readableNow(), ...args);
          checks.push({ hash: digest(result), read: visible => read(visible, ...args) });
          return result;
        };
        const initial = digest(view);
        const verifyInquirySources = () => {
          const visible = readableNow();
          return initial === digest(indicatorInquiry({ ...selection, records: visible }))
            && checks.every(({ hash, read }) => hash === digest(read(visible)));
        };
        stream?.setPreviewCheck(verifyInquirySources);
        currentAssistantUsage()?.recordStep('已查阅所选期间的指标依据', {
          source: `所选指标、统计对象及 ${facts.period.start} 至 ${facts.period.end} 的统计记录`,
          path: facts.observation ? '指标 → 所选对象和期间的观测记录' : undefined, action: '按指标、对象及期间匹配读数，并核对目标和可见来源',
          result: `当前状态为“${facts.status}”，有 ${facts.sources.length} 条可见来源；${facts.target ? '查到对应目标' : '未找到对应目标'}。`,
        });
        const result = await answerIndicatorInquiry(question, turns, { view,
          periods: checkRead(visible => indicatorInquiry({ ...bound, records: visible }).periods),
          read: checkRead((visible, periodId, comparisonPeriodId) => indicatorInquiry({ ...bound, periodId, comparisonPeriodId,
            keyResultId: periodId === bound.periodId ? bound.keyResultId : undefined, records: visible })),
          originals: checkRead((visible, periodFacts, ids) => ids.map(id => indicatorSourceDetails(periodFacts, id, visible)).filter(Boolean)),
        }, {
          ...(workDatabase && { dataRoot: resolve(dirname(filename), 'coremind') }), ...indicatorInquiryRuntimeOptions,
          run: withModelAudit(user, inquiryKind, indicatorInquiryRuntimeOptions?.run),
        });
        const referenceIds = [...new Set([selection.contextId, ...(previous?.referenceIds || []),
          ...indicatorInquiryRefs(facts).map(item => item.id), ...result.referenceIds].filter(Boolean))];
        const thread = { id: previous?.id || randomUUID(), kind: inquiryKind, referenceIds, selection: bound };
        const currentUser = store.session(token);
        if (!currentUser || currentUser.id !== user.id) fail(401, '请重新登录后查询');
        if (!inquiryReadable(thread, store.records(), currentUser)) fail(403, '统计范围已更新，请重新选择指标和统计对象');
        if (!verifyInquirySources()) fail(409, '指标或统计依据已更新，请重新查询');
        if (previous && (store.thread(user.id, previous.id)?.response.turns?.length || 1) !== turns.length)
          fail(409, '会话已有新回答，请从最近问数重新打开');
        const askedAt = date(), turn = { question, askedAt, answer: result.answer, citations: result.citations };
        currentAssistantUsage()?.recordStep('已复核问数答复的引用', { source: '本轮使用的指标读数、查询结果和原始依据',
          action: '按最新权限和本轮读取时的记录重新比对', result: `本轮答复列出 ${result.citations.length} 条引用。` });
        const response = { id: thread.id, ...turn, facts, turns: [...turns, turn], selection: bound };
        store.saveThread(user.id, { ...thread, updatedAt: askedAt, response });
        return send(200, response);
      }
      if (route === '/api/governance-review' && req.method === 'GET' || req.method === 'POST' &&
          ['/api/governance-review/inspect', '/api/governance-review/chat', '/api/governance-review/history'].includes(route)) {
        const input = req.method === 'GET' ? Object.fromEntries(requestUrl.searchParams) : await bodyOf(req);
        const selection = { contextId: input.contextId, catalogKind: input.catalogKind, catalogId: input.catalogId, candidate: input.candidate };
        const scope = governanceScope(selection, digest), capabilityId = 'governance.review';
        const records = indexedRecords();
        if (route.endsWith('/chat')) {
          return send(200, await discussBusiness({ capabilityId, contextId: scope, message: input.message, threadId: input.threadId,
            previousMessageId: input.previousMessageId, fields: input.findingId ? { findingId: input.findingId } : {} }, {
            store, currentUser: () => store.session(token) || fail(401, '请重新登录'), canRead, digest,
            read: (actor, latest, fields) => governanceFacts(visibleRecords(actor, latest), selection, fields),
            run: withModelAudit(user, capabilityId, governanceReviewRuntimeOptions?.run),
            dataRoot: governanceReviewRuntimeOptions?.dataRoot ?? (workDatabase ? resolve(dirname(filename), 'coremind') : undefined),
          }));
        }
        const view = inspectGovernance(records, user, selection);
        if (route.endsWith('/history')) {
          const thread = store.thread(user.id, input.threadId);
          if (!thread || thread.capabilityId !== capabilityId || thread.contextId !== scope) fail(404, '请选择当前核对范围内的对话');
          const item = visibleThread(thread, records, user, canRead);
          if (!hasConversationBody(item)) fail(404, '请选择当前核对范围内的对话');
          return send(200, { thread: item });
        }
        const page = conversationPage(conversationCursor(input),
          options => store.threads(user.id, 'workflow', scope, capabilityId, options), thread => {
          const item = visibleThread(thread, records, user, canRead);
          return hasConversationBody(item) ? { id: item.id, title: item.title } : null;
        });
        return send(200, { ...view, history: page.threads, nextCursor: page.nextCursor,
          ...(selection.candidate && { noteScope: scope }) });
      }
      if (['/api/governance-review/suggest', '/api/governance-review/save'].includes(route) && req.method === 'POST') {
        if (user.role !== 'admin') fail(403, '请由治理负责人办理核对');
        const input = await bodyOf(req);
        const { contextId, requestId, targetId } = input;
        const saving = route.endsWith('/save');
        const modification = businessText(input.modification, '拟修改内容');
        const review = (records, actor = user) => {
          const view = inspectGovernance(records, actor, saving ? { contextId } : input);
          if (saving && !view.canSave) fail(403, '请从可办理的治理档案保存核对结果');
          if (view.reviewToken !== input.reviewToken) fail(409, '治理依据已更新，请重新核对相关记录');
          if (targetId && !view.targets.some(item => item.id === targetId)) fail(422, '请选择本次要核对的映射对象');
          return view;
        };
        if (!saving) {
          const view = review(store.records());
          stream?.setPreviewCheck(() => Boolean(review(store.records(), readCurrentUser())));
          const revision = textRevision(input.revision);
          const { run = runCoreMindJson, ...runtimeOptions } = governanceReviewRuntimeOptions || {};
          const { value } = await withModelAudit(user, 'governance-review', run)({ assistantId: 'governance-review', sessionId: undefined,
            systemPrompt: '根据提供的本体目录、冲突记录和拟修改内容，拟订一段供治理负责人复核的中文说明。写明需要处理的冲突、涉及的字段和业务页面、建议核对或验证的原记录。按资料区分同名候选与正式身份，使用实际对象名称，材料未确认的事项写成待核对。' + (revision ? revisionPrompt : '只返回 JSON 对象 {"note":"核对说明"}。'),
            input: { 本体版本: view.modelVersion, 对象: view.context?.title || view.catalogSelection?.title,
              拟修改内容: modification, 拟映射对象: view.targets.find(item => item.id === targetId)?.title,
              冲突: view.findings.slice(0, 30).map(item => ({ 问题: item.title, 依据: item.detail, 记录: item.records.map(record => record.title) })),
              影响范围: view.affected.map(item => ({ 对象: item.label, 字段: item.fields.map(field => field.label), 页面: item.pages.map(page => page.label) })), ...revision },
          }, { ...(workDatabase && { dataRoot: resolve(dirname(filename), 'coremind') }), ...runtimeOptions });
          const note = revision ? revisedText(revision.原文, value.replacements) : typeof value.note === 'string' ? value.note.trim() : '';
          if (!note.trim() || note.length > 6000) fail(502, '核对说明未整理完整，请重新拟订');
          review(store.records());
          const current = store.session(token);
          if (current?.role !== 'admin') fail(403, '当前授权已更新，请重新打开治理档案');
          currentAssistantUsage()?.recordStep('已整理治理核对说明', { source: '当前本体目录、核对发现和受影响范围',
            path: view.findings.some(finding => finding.records.length) ? '治理发现 → 涉及的业务记录' : undefined, action: revision ? '将修改建议逐处匹配至治理说明原文' : '按冲突和影响范围起草说明，并复核本体和记录版本',
            result: `本次有 ${view.findings.length} 项发现，涉及 ${view.affected.length} 类影响对象；说明已拟好，等待经办人复核。` });
          const scope = input.candidate ? governanceScope(input, digest)
            : contextId || (input.catalogKind && input.catalogId ? input.catalogKind + ':' + input.catalogId : 'data');
          const runRecord = saveAssistantRun(store, current, 'governance.note', scope, '拟订治理说明',
            { text: revision?.修改意见 || modification, modification, targetId, revision, basisToken: view.reviewToken }, { note },
            [contextId, targetId, ...view.findings.flatMap(item => item.records.map(record => record.id))]);
          return send(200, runRecord.result);
        }
        const note = businessText(input.note, '核对说明');
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId)) fail(400, '请重新打开治理档案');
        const fingerprint = digest({ action: 'governance.review.save', input });
        const result = store.transaction(() => {
          const before = store.records();
          const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId);
          if (existing) {
            if (existing.username !== user.id || existing.fingerprint !== fingerprint) fail(409, '核对内容已更新，请重新保存');
            const previous = JSON.parse(existing.response);
            recordOf(before, previous.record.id, user);
            return { ...previous, replayed: true };
          }
          const view = review(before);
          const subject = recordOf(before, contextId, user);
          editable(subject, user, before);
          const target = view.targets.find(item => item.id === targetId);
          const currentTarget = before.find(item => item.id === subject.data.mapsToEntity);
          const refs = [...new Set([subject.id, ...(target ? [target.id] : []), ...(currentTarget ? [currentTarget.id] : []),
            ...view.findings.flatMap(item => item.records.map(ref => ref.id)), ...view.affected.flatMap(item => item.records.map(ref => ref.id))])];
          const description = [`拟修改内容\n${modification}`, target && `映射对象\n${currentTarget?.data.nameZh || currentTarget?.id || '未填写'} → ${target.title}`,
            `核对说明\n${note}`, `依据本体版本\n${view.modelVersion}`,
            ...view.findings.map(item => `${item.title}\n${item.detail}`),
            ...view.affected.map(item => `${item.label}\n${item.fields.map(field => field.label).join('、')}\n${item.pages.map(page => page.label).join('、')}`)].filter(Boolean).join('\n\n');
          const document = { ...prepareCreate({ type: 'Document', data: { nameZh: governanceEvidenceName, aboutEntity: refs } }, before, user), frozen: true };
          const evidence = { ...prepareCreate({ type: 'DocumentVersion', data: { nameZh: `${governanceEvidenceName} · 1.0`,
            documentVersionOf: document.id, versionLabel: '1.0', aboutEntity: refs, description, reportedDate: shanghaiDate(),
          } }, [...before, document], user), frozen: true };
          const data = { ...subject.data, ...(target && { mapsToEntity: target.id }), supportedBy: [...values(subject.data.supportedBy), evidence.id] };
          if (target && subject.data.mappingStatus !== 'Proposed') fail(409, '正式映射已核对，请从原档案查看依据');
          const after = [...before.map(item => item.id === subject.id ? { ...subject, data } : item), document, evidence];
          checkReferences(data, after, user);
          const response = commit(before, after, user, 'governance.review.save', [subject.id, evidence.id], requestId, '治理核对结果已保存');
          store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(requestId, user.id, fingerprint, JSON.stringify(response));
          return response;
        });
        return send(200, result);
      }
      const applicationRoute = /^\/api\/records\/([^/]+)\/application-preparation(?:\/(suggest|follow-up))?$/.exec(route);
      if (applicationRoute && ((!applicationRoute[2] && req.method === 'GET') || (applicationRoute[2] && req.method === 'POST'))) {
        const caseId = decodeURIComponent(applicationRoute[1]);
        const inspect = (records, actor = user) => applicationPreparation({ caseId, records, user: actor, canRead, canWrite });
        if (req.method === 'GET') {
          const view = inspect(store.records());
          return send(200, { ...view, basisToken: digest(view) });
        }
        const input = await bodyOf(req);
        const review = (records, actor = user) => {
          const view = inspect(records, actor);
          if (!view.canSave) fail(403, '请由申报经办人办理待办');
          if (input.basisToken !== digest(view)) fail(409, '申报要求、材料或期限已更新，请重新核对');
          return { view, basis: applicationFollowUpBasis(view, input) };
        };
        if (applicationRoute[2] === 'suggest') {
          const { view, basis } = review(store.records());
          stream?.setPreviewCheck(() => Boolean(review(store.records(), readCurrentUser())));
          currentAssistantUsage()?.recordStep('已核对申报要求与材料', { source: '本案适用要求、经办人所选材料、审查轮次和期限',
            path: basis.selections.size ? '申报事项 → 适用要求 → 所选材料' : basis.rules.length ? '申报事项 → 适用要求' : undefined,
            action: '逐项匹配已选择的要求与本案材料，汇集相关办理期限',
            result: `本次核对 ${basis.rules.length} 项要求，${basis.selections.size} 项已选材料，${basis.rules.length - basis.selections.size} 项待补材料；有 ${basis.deadlineNotes.length} 条期限信息。` });
          const draft = await draftApplicationFollowUp(view, basis, {
            ...(workDatabase && { dataRoot: resolve(dirname(filename), 'coremind') }), ...applicationPreparationRuntimeOptions,
            run: withModelAudit(user, 'application.note', applicationPreparationRuntimeOptions?.run),
            revision: input.revision,
          });
          review(store.records());
          const current = store.session(token);
          if (!current) fail(401, '请重新登录');
          currentAssistantUsage()?.recordStep('已整理申报待办草稿', { source: '本轮选用的申报要求与材料依据',
            action: input.revision ? '按经办人意见修订现有待办草稿并复核材料版本' : '拟订待办标题和办理说明，再核对材料和期限是否仍有效',
            result: '已整理待办标题和说明，等待经办人核对保存。' });
          const runRecord = saveAssistantRun(store, current, 'application.note', caseId, '拟订申报待办',
            { text: input.revision?.instruction || '根据申报要求拟订待办', basisToken: input.basisToken, revision: input.revision, sourceIds: basis.sourceIds },
            draft, [caseId, ...basis.sourceIds]);
          return send(200, runRecord.result);
        }
        const { requestId, dueOn } = input;
        const title = typeof input.title === 'string' ? input.title.trim() : '';
        const description = typeof input.description === 'string' ? input.description.trim() : '';
        if (!title || title.length > 240 || !description || description.length > 6000) fail(422, '请填写待办标题和办理说明');
        if (dueOn && !validCalendarDate(dueOn)) fail(422, '请选择有效的办理日期');
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId)) fail(400, '请重新打开申报待办');
        const fingerprint = digest({ caseId, action: 'application.follow-up.save', input });
        const confirmed = store.transaction(() => {
          const before = store.records();
          const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId);
          if (existing) {
            if (existing.username !== user.id || existing.fingerprint !== fingerprint) fail(409, '待办内容已变更，请重新核对');
            const previous = JSON.parse(existing.response);
            recordOf(before, previous.record.id, user);
            return { ...previous, replayed: true };
          }
          const { view, basis } = review(before);
          const deadline = basis.round ? basis.round.replyDueOn : view.programDeadline;
          if (dueOn && deadline && dueOn > deadline) fail(422, '待办日期不得晚于本次正式截止日');
          const task = prepareCreate({ type: 'Issue', data: { nameZh: title, affects: [caseId], aboutEntity: basis.round ? [basis.round.id] : [],
            governedBy: basis.rules.map(rule => rule.id), supportedBy: basis.sourceIds, recordBasis: applicationFollowUpKind,
            ...(dueOn && { plannedEnd: dueOn }), description: [description, ...basis.materialNotes].join('\n'),
          } }, before, user);
          const after = [...before, task];
          openFollowUp(after, task, user);
          const response = commit(before, after, user, 'application.follow-up.save', [task.id, caseId], requestId, '申报待办已保存');
          store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(requestId, user.id, fingerprint, JSON.stringify(response));
          return response;
        });
        return send(200, confirmed);
      }
      if (route === '/api/quote-preparation' && req.method === 'GET') {
        const opportunityId = requestUrl.searchParams.get('opportunityId') || undefined;
        const quoteId = requestUrl.searchParams.get('quoteId') || undefined;
        return send(200, inspectQuote(store.records(), user, opportunityId, quoteId));
      }
      if (['/api/quote-preparation/suggest', '/api/quote-preparation/save'].includes(route) && req.method === 'POST') {
        const input = await bodyOf(req);
        const { opportunityId, quoteId, requestId } = input;
        const review = (records, actor = user) => {
          const view = inspectQuote(records, actor, opportunityId, quoteId);
          if (!view.opportunity || view.opportunity.id !== opportunityId) fail(422, '请选择关联商机');
          if (view.basisToken !== input.basisToken) fail(409, '报价或测算依据已更新，请重新打开草稿核对');
          return view;
        };
        if (route.endsWith('/suggest')) {
          const view = review(store.records());
          stream?.setPreviewCheck(() => Boolean(review(store.records(), readCurrentUser())));
          const revision = textRevision(input.revision);
          currentAssistantUsage()?.recordStep('已核对报价说明的依据', { source: '所选商机、关联客户、客户需求和技术资料',
            path: [view.opportunity.customers.length && '商机 → 关联客户', view.requirements.length && '商机 → 需求或客户沟通记录',
              view.plans.length && '商机及关联业务 → 技术资料'].filter(Boolean).join('；'), action: '按当前商机筛选可见依据，提取交付范围和待确认项所需资料',
            result: `关联 ${view.opportunity.customers.length} 个客户，找到 ${view.requirements.length} 条需求、${view.plans.length} 份技术资料。` });
          const { run = runCoreMindJson, ...runtimeOptions } = quotePreparationRuntimeOptions || {};
          const source = item => ({ title: item.title, ...(item.revision && { 修订: item.revision }), description: item.description });
          const { value } = await withModelAudit(user, 'quote-preparation', run)({ assistantId: 'quote-preparation', sessionId: undefined,
            systemPrompt: '根据所给商机、客户需求和技术资料拟写中文报价说明。说明本次报价涵盖的交付范围、依据以及还需确认的范围。资料未说明或说法不一致的范围写成待确认事项。数量、单价、币种、税率和金额由经办人另行核对。' + (revision ? revisionPrompt : '只输出 JSON 对象 {"description":"报价说明"}。'),
            input: { 商机: source(view.opportunity), 客户: view.opportunity.customers.map(item => item.title),
              客户需求: view.requirements.map(source), 技术资料: view.plans.map(source), ...revision },
          }, { ...(workDatabase && { dataRoot: resolve(dirname(filename), 'coremind') }), ...runtimeOptions });
          const description = revision ? revisedText(revision.原文, value.replacements) : typeof value.description === 'string' ? value.description.trim() : '';
          if (!description.trim() || description.length > 6000) fail(502, '报价说明未整理完整，请重新拟订');
          const current = store.session(token) || fail(401, '请重新登录');
          review(store.records(), current);
          currentAssistantUsage()?.recordStep('已整理报价说明草稿', { source: revision ? '经办人当前的报价说明及修改意见' : '已核对的商机依据',
            action: revision ? '将修订定位到原文并复核报价依据版本' : '起草交付范围说明并复核报价依据版本',
            result: '已形成供经办人复核的说明，未写入正式报价。' });
          const runRecord = saveAssistantRun(store, current, 'quote.note', quoteId || opportunityId, '拟订报价说明',
            { text: revision?.修改意见 || '根据商机、客户需求和技术资料拟订报价说明', revision, basisToken: view.basisToken }, { description },
            [opportunityId, quoteId, ...view.opportunity.customers.map(item => item.id),
              ...view.requirements.flatMap(item => [item.id, ...item.evidence.map(proof => proof.id)]), ...view.plans.map(item => item.id)]);
          return send(200, runRecord.result);
        }
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId)) fail(400, '请重新打开报价草稿');
        const fingerprint = digest({ action: 'quote.prepare', input });
        const confirmed = store.transaction(() => {
          const before = store.records();
          const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId);
          if (existing) {
            if (existing.username !== user.id || existing.fingerprint !== fingerprint) fail(409, '报价草稿已变更，请重新核对');
            const previous = JSON.parse(existing.response);
            recordOf(before, previous.record.id, user);
            return { ...previous, replayed: true };
          }
          const view = review(before);
          const draft = parseQuoteDraft(input, view);
          const previous = quoteId && recordOf(before, quoteId, user);
          const versions = [...view.requirements, ...view.plans].flatMap(item => [item, ...item.evidence]);
          const support = versions.filter(item => item.type !== 'SourceRecord'
            && (isA(item.type, 'InformationObject') || isA(item.type, 'Resource'))).map(item => item.id);
          const related = [...new Set([...values(previous?.data.forOpportunity), opportunityId])];
          const customers = values(previous?.data.hasCustomer);
          const data = { ...previous?.data, nameZh: draft.title, description: draft.description,
            forOpportunity: related, hasCustomer: customers.length ? customers : view.opportunity.customers.map(item => item.id),
            supportedBy: [...new Set([...values(previous?.data.supportedBy), ...support])],
            effectiveFrom: draft.start, effectiveTo: draft.end,
          };
          if (!previous) data.businessCode = [`BJ-${shanghaiDate().replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`];
          const quote = previous ? { ...previous, data } : prepareCreate({ type: 'Quote', data }, before, user);
          const after = [...before.filter(item => item.id !== quote.id), quote];
          checkReferences(data, after, user);
          const oldLines = new Map(quoteLines(before, quote.id).map(line => [line.id, line]));
          const selectableCosts = new Set(view.costs.map(item => item.id));
          for (const line of draft.lines) {
            const old = oldLines.get(line.id);
            const originalEvidence = values(old?.data.supportedBy).filter(id => !selectableCosts.has(id));
            const lineData = { ...old?.data, nameZh: line.title, quotedItem: line.itemId, quoteLineOf: quote.id, amountFor: quote.id,
              quantity: line.quantity, unitCode: line.unitCode, unitPrice: line.unitPrice, currency: line.currency, taxBasis: line.taxBasis,
              amount: line.amount, amountKind: '报价金额', description: line.note,
              supportedBy: [...new Set([...originalEvidence, ...line.costIds])],
            };
            if (line.serviceTerm) lineData.serviceTerm = line.serviceTerm;
            else delete lineData.serviceTerm;
            if (old) {
              checkReferences(lineData, after, user);
              after[after.indexOf(old)] = { ...old, data: lineData };
              oldLines.delete(old.id);
            } else after.push(prepareCreate({ type: 'QuoteLine', data: lineData }, after, user));
          }
          for (const old of oldLines.values()) {
            if (referencesTo(old.id, after).length) fail(422, `「${old.data.nameZh || old.id}」已有业务引用，请恢复该明细后保存`);
            after[after.indexOf(old)] = { ...old, deleted: true, deletedAt: date(), deletedBy: user.id };
          }
          const response = commit(before, after, user, 'quote.prepare', [quote.id, opportunityId], requestId, '报价草稿已保存');
          store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(requestId, user.id, fingerprint, JSON.stringify(response));
          return response;
        });
        return send(200, confirmed);
      }
      if (req.method === 'GET' && ['/api/procurement-preparation', '/api/procurement-preparation/item'].includes(route)) {
        const records = store.records();
        const source = { records, user, canRead, canWrite, orderId: requestUrl.searchParams.get('orderId') ?? undefined };
        if (route.endsWith('/item')) {
          const basis = procurementEvidence({ ...source, filesForRecord, itemId: requestUrl.searchParams.get('itemId') });
          return send(200, { ...basis, basisToken: digest(basis) });
        }
        const options = procurementOptions(source);
        const order = options.draft && records.find(item => item.id === options.draft.id);
        return send(200, { ...options, ...(order && { draftToken: procurementDraftToken(order, records) }) });
      }
      if (route === '/api/procurement-preparation/save' && req.method === 'POST') {
        if (user.role === 'viewer') fail(403, '请由申请经办人准备采购申请');
        const input = await bodyOf(req);
        const { orderId, version, draftToken, projectId, requestId } = input;
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId)) fail(400, '请重新打开采购申请');
        if (!Array.isArray(input.lines) || !input.lines.length) fail(422, '请填写至少一项采购明细');
        const nameZh = businessText(input.title, '申请名称'), description = businessText(input.purpose, '采购用途');
        const fingerprint = digest({ action: 'procurement.prepare', input });
        const confirmed = store.transaction(() => {
          const before = store.records();
          const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId);
          if (existing) {
            if (existing.username !== user.id || existing.fingerprint !== fingerprint) fail(409, '申请已更新，请重新核对');
            const previous = JSON.parse(existing.response);
            recordOf(before, previous.record.id, user);
            return { ...previous, replayed: true };
          }
          const source = { records: before, user, canRead, canWrite, orderId };
          const options = procurementOptions(source);
          const previous = options.draft ? recordOf(before, options.draft.id, user) : null;
          if (previous) {
            checkVersion(previous, version);
            if (draftToken !== procurementDraftToken(previous, before)) fail(409, '申请明细已变更，请打开最新草稿后核对');
          }
          if (projectId && !options.projects.some(item => item.id === projectId)) fail(403, '请选择可办理的项目');
          const aboutEntity = projectId === undefined ? values(previous?.data.aboutEntity) : [
            ...new Set([...values(previous?.data.aboutEntity).filter(id => id !== options.draft?.projectId), ...values(projectId || null)]),
          ];
          const oldLines = new Map((previous ? procurementLines(before, previous.id) : []).map(item => [item.id, item]));
          const oldPricing = new Map([...oldLines.values()].map(line => [line.id, values(line.data.supportedBy)
            .map(id => before.find(item => item.id === id)).filter(item => item?.type === 'PriceRecord')]));
          const priorSuppliers = new Set([...oldPricing.values()].flat().map(item => item.data.priceSupplier));
          const chosenSuppliers = new Set(values(previous?.data.suppliedBy).filter(id => !priorSuppliers.has(id)));
          const sources = new Map(), seen = new Set();
          const lines = input.lines.map(line => {
            if (!line || typeof line !== 'object' || Array.isArray(line)) fail(422, '请检查采购明细');
            const old = line.id ? oldLines.get(line.id) : null;
            if (line.id && (!old || seen.has(line.id))) fail(409, '采购明细已变更，请打开最新草稿后核对');
            if (old) { editable(old, user, before); seen.add(old.id); }
            let basis = sources.get(line.itemId);
            if (!basis) {
              basis = procurementEvidence({ ...source, filesForRecord, itemId: line.itemId });
              sources.set(line.itemId, basis);
            }
            if (line.basisToken !== digest(basis)) fail(409, `「${basis.item.title}」的规格、库存或询价已更新，请重新核对`);
            const title = businessText(line.title, '明细名称'), unitCode = businessText(line.unitCode, '数量单位');
            const currency = businessText(line.currency, '币种').toUpperCase();
            const { quantity, unitPrice } = line;
            const amount = Math.round(quantity * unitPrice * 100) / 100;
            if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(amount))
              fail(422, '采购数量须大于零，预算单价须为有效金额');
            if (!/^[A-Z]{3}$/.test(currency)) fail(422, '请填写三字母币种代码');
            const price = line.priceId ? basis.prices.find(item => item.id === line.priceId && item.usable) : null;
            if (line.priceId && !price) fail(422, `请选择「${basis.item.title}」的适用询价`);
            if (price && (price.unitCode !== unitCode || price.currency !== currency)) fail(422, '数量单位和币种须与选用询价一致');
            const note = businessText(line.note ?? '', price ? '预算单价调整说明' : '预算金额依据', !price || price.unitPrice !== unitPrice);
            if (price?.supplier) chosenSuppliers.add(price.supplier.id);
            const priorQuoteFiles = new Set((oldPricing.get(old?.id) || []).flatMap(item => values(item.data.supportedBy)));
            const priorEvidence = values(old?.data.supportedBy).filter(id => id !== old?.data.purchasesItem && !priorQuoteFiles.has(id)
              && !['PriceRecord', 'InventoryRecord'].includes(before.find(item => item.id === id)?.type));
            const supportedBy = [...new Set([...priorEvidence, basis.item.id, ...basis.inventory.filter(item => item.unitCode === unitCode).map(item => item.id),
              ...(price ? [price.id, ...price.evidence.map(item => item.id)] : [])])];
            return { old, data: { nameZh: title, purchasesItem: basis.item.id, description: note, quantity, unitCode,
              currency, unitPrice, amount, amountKind: '采购预算', taxBasis: price?.taxBasis || undefined, supportedBy } };
          });
          const orderData = { ...previous?.data, nameZh, description, aboutEntity, suppliedBy: [...chosenSuppliers] };
          const order = previous ? { ...previous, data: orderData } : prepareCreate({ type: 'ProcurementOrder', data: orderData }, before, user);
          const proposed = [...before.filter(item => item.id !== order.id), order];
          if (!canWrite(user, order, proposed)) fail(403, '请在本人可办理的项目下保存申请');
          checkReferences(order.data, proposed, user);
          for (const { old, data } of lines) {
            const linked = { ...old?.data, ...data, procurementLineOf: order.id, amountFor: order.id };
            if (!linked.taxBasis) delete linked.taxBasis;
            if (old) {
              checkReferences(linked, proposed, user);
              proposed[proposed.findIndex(item => item.id === old.id)] = { ...old, data: linked };
            } else proposed.push(prepareCreate({ type: 'ProcurementLine', data: linked }, proposed, user));
          }
          for (const old of oldLines.values()) {
            if (seen.has(old.id)) continue;
            editable(old, user, before);
            if (referencesTo(old.id, proposed).length) fail(409, `「${old.data.nameZh || old.id}」已有业务引用，请保留原明细`);
            proposed[proposed.findIndex(item => item.id === old.id)] = { ...old, deleted: true, deletedAt: date(), deletedBy: user.id };
          }
          const response = commit(before, proposed, user, 'procurement.prepare', [order.id], requestId, '采购申请已保存');
          store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(requestId, user.id, fingerprint, JSON.stringify(response));
          return response;
        });
        return send(200, confirmed);
      }
      if (route === '/api/resource-scheduling' && req.method === 'GET') {
        if (!isManagementRole(user.role)) fail(403, '请由资源预约负责人办理');
        return send(200, resourceSchedulingOptions({ records: store.records(), user, canRead, canWrite,
          allocationId: requestUrl.searchParams.get('allocationId') ?? undefined }));
      }
      if (['/api/resource-scheduling/preview', '/api/resource-scheduling/confirm'].includes(route) && req.method === 'POST') {
        if (!isManagementRole(user.role)) fail(403, '请由资源预约负责人办理');
        const input = await bodyOf(req);
        const { resourceId, allocatedTo, start, end, quantity, unitCode, capacity, allocationId, reason, requestId, previewToken } = input;
        const query = { resourceId, allocatedTo, start, end, quantity, unitCode, capacity, allocationId };
        const review = records => resourceSchedule({ records, user, canRead, canWrite, query });
        const tokenFor = report => digest({ query, report, user: user.id });
        if (route.endsWith('/preview')) {
          const report = review(store.records());
          return send(200, { ...report, previewToken: tokenFor(report) });
        }
        if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 6000) fail(400, '请填写 1 至 6000 字的确认意见');
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId)) fail(400, '请重新核对资源预约');
        const fingerprint = digest({ action: 'resource-scheduling.confirm', query, reason: reason.trim() });
        const confirmed = store.transaction(() => {
          const before = store.records();
          const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId);
          if (existing) {
            if (existing.username !== user.id || existing.fingerprint !== fingerprint) fail(409, '预约内容已变更，请重新核对');
            const previous = JSON.parse(existing.response);
            recordOf(before, previous.record.id, user);
            return { ...previous, replayed: true };
          }
          const report = review(before);
          if (previewToken !== tokenFor(report)) fail(409, '预约占用或校准记录已更新，请重新核对');
          if (!report.canConfirm) fail(422, report.issues[0]);
          const draft = allocationId ? recordOf(before, allocationId, user) : null;
          if (draft) editable(draft, user, before);
          const beneficiary = recordOf(before, allocatedTo, user);
          const owner = before.find(item => item.id === (isA(beneficiary.type, 'Person') ? beneficiary.id : beneficiary.data.ownedBy)
            && !item.deleted && !item.archived && isA(item.type, 'Person') && canRead(user, item, before));
          const data = {
            ...draft?.data,
            nameZh: draft?.data.nameZh || `${report.resource.title} · ${report.beneficiary.title}`,
            allocatedResource: resourceId, allocatedTo, effectiveFrom: start, effectiveTo: nextCalendarDate(end),
            quantity, unitCode: unitCode.trim(),
            supportedBy: [...new Set([...values(draft?.data.supportedBy),
              ...report.calibrations.filter(item => item.covers).map(item => item.id), ...report.bookings.map(item => item.id)])],
          };
          const allocation = draft ? { ...draft, data } : prepareCreate({ type: 'ResourceAllocation',
            data: { ...data, ...(owner && { ownedBy: owner.id }) } }, before, user);
          const proposed = [...before.filter(item => item.id !== allocation.id), allocation];
          if (!canWrite(user, allocation, proposed)) fail(403, '请由使用方所属项目的负责人确认预约');
          checkReferences(allocation.data, proposed, user);
          const outcome = runAction(proposed.map(item => item.deleted ? { ...item, archived: true } : item),
            allocation.id, 'resource.reserve', { capacity, reason: reason.trim() }, user);
          const deleted = new Map(before.filter(item => item.deleted).map(item => [item.id, item]));
          const after = outcome.records.map(item => deleted.get(item.id) ?? item);
          const response = commit(before, after, user, 'resource.reserve', [allocation.id], requestId, '资源预约已确认');
          store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(requestId, user.id, fingerprint, JSON.stringify(response));
          return response;
        });
        return send(200, confirmed);
      }
      if (route === '/api/staffing-match' && req.method === 'GET') {
        if (!isManagementRole(user.role)) fail(403, '请由项目负责人办理人员安排');
        return send(200, { tasks: staffingTasks({ records: store.records(), user, canRead, canWrite }) });
      }
      if (['/api/staffing-match/preview', '/api/staffing-match/confirm'].includes(route) && req.method === 'POST') {
        if (!isManagementRole(user.role)) fail(403, '请由项目负责人办理人员安排');
        const { taskId, start, end, hours, personId, reason, previewToken, requestId } = await bodyOf(req);
        const query = { taskId, start, end, hours };
        const review = records => staffingMatch({ records, user, canRead, canWrite, query });
        const tokenFor = (report, candidate) => digest({ query, task: report.task, skills: report.requiredSkills,
          conditions: report.conditions, candidate, user: user.id });
        if (route.endsWith('/preview')) {
          const report = review(store.records());
          return send(200, { ...report, candidates: report.candidates.map(candidate => ({ ...candidate, previewToken: tokenFor(report, candidate) })) });
        }
        if (typeof personId !== 'string' || !personId) fail(400, '请选择安排人员');
        if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 6000) fail(400, '请填写 1 至 6000 字的确认意见');
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId)) fail(400, '请重新核对人员安排');
        const fingerprint = digest({ action: 'staffing.match.confirm', query, personId, reason: reason.trim() });
        const confirmed = store.transaction(() => {
          const before = store.records();
          const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId);
          if (existing) {
            if (existing.username !== user.id || existing.fingerprint !== fingerprint) fail(409, '办理内容已变更，请重新核对人员安排');
            const previous = JSON.parse(existing.response);
            recordOf(before, previous.record.id, user);
            return { ...previous, replayed: true };
          }
          const report = review(before);
          const candidate = report.candidates.find(item => item.person.id === personId);
          if (!candidate || previewToken !== tokenFor(report, candidate)) fail(409, '能力依据或排期已更新，请重新匹配');
          if (candidate.status === 'unavailable') fail(422, '该人员在所选期间不可安排，请调整日期或人员');
          const supportedBy = [...new Set([...candidate.assessments, ...candidate.allocations].map(item => item.id))];
          const allocation = prepareCreate({ type: 'WorkAllocation', data: {
            nameZh: `${report.task.title} · ${candidate.person.title}`,
            workFor: taskId, workAssignee: personId, effectiveFrom: start, effectiveTo: nextCalendarDate(end),
            effortValue: hours, effortUnit: 'person-hour', supportedBy,
          } }, before, user);
          const outcome = runAction([...before.map(item => item.deleted ? { ...item, archived: true } : item), allocation],
            allocation.id, 'work.assign', { reason: reason.trim() }, user);
          const deleted = new Map(before.filter(item => item.deleted).map(item => [item.id, item]));
          const after = outcome.records.map(item => deleted.get(item.id) ?? item);
          const response = commit(before, after, user, 'work.assign', [allocation.id], requestId, '人员安排已确认');
          store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(requestId, user.id, fingerprint, JSON.stringify(response));
          return response;
        });
        return send(200, confirmed);
      }
      const projectExecutionRoute = /^\/api\/assistant\/project-execution\/([^/]+)$/.exec(route);
      if (projectExecutionRoute && req.method === 'GET') {
        const contextId = decodeURIComponent(projectExecutionRoute[1]);
        return send(200, projectExecutionCandidates({ records: store.records(), user, contextId, canRead, canWrite }));
      }
      const deliveryCheckRoute = /^\/api\/assistant\/delivery-check\/([^/]+)(\/receipt)?$/.exec(route);
      if (deliveryCheckRoute && (deliveryCheckRoute[2] ? req.method === 'POST' : req.method === 'GET')) {
        const contextId = decodeURIComponent(deliveryCheckRoute[1]);
        const input = deliveryCheckRoute[2] ? await bodyOf(req) : null;
        const records = store.records();
        const receiptAccess = (u, record, all) => !!record && (canWrite(u, record, all) || canRunRecordAction(u, record, all, 'delivery.accept'));
        const scope = { records, user, contextId, canRead, canWrite: receiptAccess, filesForRecord };
        const candidates = deliveryCheckCandidates(scope);
        if (!input) return send(200, candidates);
        if (!candidates.canUploadReceipt) fail(403, '无权为此交付批次上传签收原件');
        const { file, content } = uploadedFile(input, contextId, user);
        const duplicate = candidates.receiptOptions.find(receipt => filesForRecord(receipt.recordId)
          .some(item => item.id === receipt.id && item.sha256 === file.sha256));
        if (duplicate) return send(200, { candidates, receiptId: duplicate.id });
        const document = prepareCreate({ type: 'Document', data: { nameZh: file.name, aboutEntity: [contextId] } }, records, user);
        file.recordId = document.id;
        const next = [...records, document];
        store.transaction(() => {
          commit(records, next, user, 'file.upload', [document.id, contextId], randomUUID(), '上传交付签收原件');
          saveFile(file, content);
        });
        return send(201, { candidates: deliveryCheckCandidates({ ...scope, records: next }), receiptId: file.id });
      }
      const costCheckRoute = /^\/api\/assistant\/cost-check\/([^/]+)$/.exec(route);
      if (costCheckRoute && req.method === 'GET') {
        const contextId = decodeURIComponent(costCheckRoute[1]);
        return send(200, costCheckCandidates(costCheckAccess({ records: store.records(), user, contextId, canRead, canWrite })));
      }
      if (route === '/api/assistant/chat' && req.method === 'POST') {
        const input = await bodyOf(req);
        if (typeof input?.capabilityId !== 'string' || !input.capabilityId.trim())
          fail(400, '请选择要办理的助手事项');
        if ([input.threadId, input.contextId, input.previousMessageId].some(id => id != null && typeof id !== 'string'))
          fail(400, '请重新选择业务记录或历史对话');
        if ([input.replacesProposalId, input.reviewOf].some(id => id !== undefined && (typeof id !== 'string' || !id.trim())))
          fail(400, '请重新选择要调整的草稿');
        if (input.message !== undefined && (typeof input.message !== 'string' || input.message.length > 6000))
          fail(400, '办理问题须为不超过 6000 个字符的文本');
        if (input.fields !== undefined && (!input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)))
          fail(400, '办理字段格式无效');
        if ([input.compose, input.discuss, input.sourceOnly].some(flag => flag !== undefined && typeof flag !== 'boolean'))
          fail(400, '办理方式无效，请重新选择');
        if (input.reviewOf) {
          const options = { 'requirement.change-impact': changeImpactRuntimeOptions, 'test.design': testDesignRuntimeOptions,
            'inspection.rectify': inspectionRectificationRuntimeOptions }[input.capabilityId];
          const audited = withModelAudit(user, input.capabilityId, options?.run);
          const run = input.capabilityId === testDesignCapability.id
            ? withTurnSkills(audited, user, input, readCurrentUser, 'test-design', options) : audited;
          return send(200, await continueReview(input, { store, currentUser: () => store.session(token) || fail(401, '请重新登录'),
            canRead, canWrite, digest, run, canReadSkillHistory: canReadAnalysisSources,
            dataRoot: options?.dataRoot ?? (workDatabase ? resolve(dirname(filename), 'coremind') : undefined) }));
        }
        if (input.discuss === true && [...discussionCapabilities, 'procurement.prepare', 'value.measure'].includes(input.capabilityId)) {
          const asOf = replayCapabilities.has(input.capabilityId) ? shanghaiDate() : undefined;
          const read = (actor, records, fields, progress) => {
            const args = { records, fields, user: actor, capabilityId: input.capabilityId, contextId: input.contextId, message: input.message, canRead, canWrite, asOf, progress };
            if (asOf) return readDiscussionBasis(args);
            if (['procurement.prepare', 'value.measure'].includes(input.capabilityId)) return readFormEvidence(input.capabilityId, { ...args, filesForRecord }, fields);
            const result = specialistTasks.has(args.capabilityId)
              ? specialistTasks.reply({ ...args, filesForRecord }, costCheckAccess)
              : assistantReply({ ...args, includeCostLedger: true });
            return { content: result.content, references: result.references, ledger: result.costLedger, costCheck: result.costCheck,
              versionRelease: result.versionRelease, deliveryCheck: result.deliveryCheck };
          };
          const auditedRun = withModelAudit(user, input.capabilityId, businessDiscussionRuntimeOptions?.run);
          const replay = asOf && {
            fields: (fields, refs, result) => replayFields(input.capabilityId, fields, refs, result),
            complete: ({ actor, reads, sourceIds, latest, answer, references, runtime }) => makeReplayReceipt({
              args: { user: actor, records: latest, capabilityId: input.capabilityId, contextId: input.contextId, asOf, canRead },
              reply: { content: answer, references, ...(input.capabilityId === 'cost.period' && { costPeriod: input.fields || {} }) },
              sourceIds, reads, runtime, digest,
            }),
          };
          let completedRun;
          let result;
          try {
            result = await discussBusiness(input, { store, currentUser: () => store.session(token) || fail(401, '请重新登录'), replay,
              canRead, read, digest, run: replay ? async (...args) => {
                completedRun = undefined;
                const reply = await auditedRun(...args);
                completedRun = reply?.runtime?.framework === 'CoreMind' ? reply.runtime.runId ?? '' : '';
                return reply;
              } : auditedRun,
              dataRoot: businessDiscussionRuntimeOptions?.dataRoot ?? (workDatabase ? resolve(dirname(filename), 'coremind') : undefined) });
          } catch (error) {
            const outcome = ({ 401: '登录状态已变更', 403: '办理权限已变更', 409: '业务依据或会话已变更', 502: '业务依据校验未通过' })[error.status];
            if (completedRun !== undefined && outcome) {
              const correlation = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(completedRun)
                ? '，运行编号 ' + completedRun : '';
              store.audit(user.id, 'assistant.business.result', input.capabilityId, '失败', outcome + correlation);
            }
            throw error;
          }
          return send(200, result);
        }
        if (input.capabilityId === 'knowledge.search') return send(200, await chatWithKnowledge(input, {
          personalCommand: (question, requestId) => memoryCommand(user, question, requestId),
          sharedSearch: sharedMemory?.search,
          indexedSearch: weknora && searchIndexedKnowledge,
          store, currentUser: () => store.session(token) || fail(401, '请重新登录'), canRead, readAttachments: readKnowledgeAttachments,
          canReadSkillHistory: canReadAnalysisSources,
          run: withTurnSkills(withModelAudit(user, 'knowledge.search', knowledgeRuntimeOptions?.run),
            user, input, readCurrentUser, 'knowledge-search', knowledgeRuntimeOptions),
          dataRoot: knowledgeRuntimeOptions?.dataRoot ?? (workDatabase ? resolve(dirname(filename), 'coremind') : undefined),
        }));
        let records = store.records();
        const previous = input.threadId && store.thread(user.id, input.threadId);
        if (input.threadId && (!previous || (previous.kind && previous.kind !== 'workflow'))) fail(404, '对话不存在或无访问权限');
        const replacing = Object.hasOwn(input, 'replacesProposalId');
        const adjustmentHash = replacing && createHash('sha256').update(JSON.stringify([
          input.capabilityId, input.contextId || null, input.message, input.fields, input.compose === true,
        ])).digest('hex');
        const replacementSource = current => {
          const source = current?.messages.find(item => item.proposal?.id === input.replacesProposalId);
          const draftType = assistantDraftType(input.capabilityId);
          const proposal = source?.proposal;
          if (typeof draftType !== 'string' || !proposal?.operations.length || (proposal.kind && proposal.kind !== input.capabilityId)
            || proposal.operations.some(item => item.type !== draftType)) fail(404, '找不到要调整的草稿，请重新打开对话');
          if (user.role === 'viewer' || source.proposal.personId !== user.personId) fail(403, '请由原经办人调整草稿');
          if (source.proposal.status !== 'pending' && source.proposal.replacement?.inputHash !== adjustmentHash)
            fail(409, '原草稿已办理，请刷新历史对话后继续');
          return source;
        };
        if (replacing && replacementSource(previous).proposal.replacement)
          return send(200, { thread: visibleThread(previous, records, user, canRead) });
        const changedRecordContext = previous && [input.capabilityId, previous.capabilityId].some(usesRecordHistory)
          && (previous.capabilityId !== input.capabilityId || (previous.contextId || null) !== (input.contextId || null));
        let thread = previous && !changedRecordContext ? previous : { id: randomUUID(), title: '', messages: [], createdAt: date() };
        const rule = input.capabilityId !== 'daily.compose' || input.compose !== true;
        const asOf = rule && replayCapabilities.has(input.capabilityId) ? shanghaiDate() : undefined;
        const args = { records, user, capabilityId: input.capabilityId, contextId: input.contextId, message: input.message, fields: input.fields, canRead, canWrite, asOf, progress: currentAssistantUsage() };
        const modelForCapability = options => {
          const audited = withModelAudit(user, input.capabilityId, options?.run);
          const run = input.capabilityId === testDesignCapability.id
            ? withTurnSkills(audited, user, input, readCurrentUser, 'test-design', options) : audited;
          return {
            run: (request, ...settings) => {
              recordReviewSources(args.progress, request);
              return run(request, ...settings);
            },
            currentArgs: () => ({ ...args, user: readCurrentUser() || fail(401, '请重新登录'), records: store.records() }),
          };
        };
        const daily = input.capabilityId === 'daily.compose' && input.compose === true ? await composeDailyReply(args, modelForCapability(dailyRuntimeOptions)) : null;
        const priorRisk = input.capabilityId === projectExecutionCapability.id && previous?.capabilityId === input.capabilityId && previous.contextId === input.contextId
          && previous.messages.findLast(item => item.execution)?.execution.risks[0]?.id === input.fields?.taskId ? previous : null;
        const riskHistory = priorRisk ? visibleThread(priorRisk, records, user, canRead).messages.slice(-12) : [];
        if (priorRisk && input.previousMessageId && priorRisk.messages.at(-1)?.id !== input.previousMessageId
          && riskHistory.at(-1)?.id !== input.previousMessageId) fail(409, '会话已更新，请重新打开项目风险核对');
        const checkRiskSources = ids => {
          const actor = store.session(token), live = store.records();
          if (actor?.id !== user.id || !isManagementRole(actor.role) || !canWrite(actor, live.find(item => item.id === input.contextId), live))
            fail(403, '当前项目办理范围已更新，请重新核对');
          for (const id of ids) {
            const source = live.find(item => item.id === id);
            if (!source || source.deleted || source.archived || !canRead(actor, source, live)) fail(403, '项目依据的查看范围已更新，请重新核对');
            if (source.version !== records.find(item => item.id === id)?.version) fail(409, '项目依据已更新，请重新核对');
          }
        };
        const historicalRiskIds = riskHistory.flatMap(item => [
          ...(item.references || []).map(ref => ref.id), ...(item.businessReadIds || []),
        ]);
        const checkRiskPreviewSources = ids => {
          checkRiskSources([...new Set([...ids, ...historicalRiskIds])]);
          if (priorRisk && store.thread(user.id, priorRisk.id)?.messages.at(-1)?.id !== priorRisk.messages.at(-1)?.id)
            fail(409, '会话已更新，请重新打开项目风险核对');
        };
        const risk = input.capabilityId === projectExecutionCapability.id;
        const runSpecialist = () => {
          const options = {
            [projectExecutionCapability.id]: projectExecutionRuntimeOptions, [changeImpactCapability.id]: changeImpactRuntimeOptions,
            [testDesignCapability.id]: testDesignRuntimeOptions, [inspectionRectificationCapability.id]: inspectionRectificationRuntimeOptions,
          };
          const runtime = Object.hasOwn(options, input.capabilityId) ? modelForCapability(options[input.capabilityId]) : costCheckAccess;
          return specialistTasks.reply({ ...args, filesForRecord, ...(risk && {
            checkSources: checkRiskSources, checkPreviewSources: checkRiskPreviewSources,
            history: riskHistory.map(({ role, content, execution: detail }) => ({ role, content, assessment: detail?.risks[0]?.assessment, suggestion: detail?.risks[0]?.suggestion })),
          }) }, runtime);
        };
        const reply = daily?.reply ?? (specialistTasks.has(input.capabilityId) ? await runSpecialist() : assistantReply(args));
        const { execution, changeImpact: change, testDesign: design, inspectionRectification: rectification,
          deliveryCheck: delivery, costCheck: cost } = reply;
        if (execution) {
          const refs = [...new Set([...reply.references.map(ref => ref.id), ...historicalRiskIds])];
          checkRiskPreviewSources(refs);
          reply.businessReadIds = refs;
        }
        if (design && reply.runtime?.skillLoads?.length) reply.skillLoads = reply.runtime.skillLoads;
        if (cost?.canSave) {
          reply.proposal = {
            id: randomUUID(), kind: costCheckCapability.id, catalogVersion: catalog.version, status: 'pending', contextId: input.contextId,
            preconditions: reply.references.map(ref => ({ id: ref.id, version: records.find(item => item.id === ref.id).version })),
            operations: [costReportOperation(reply)],
          };
          reply.steps.push({ label: '保存投入成本核对结果', status: 'pending' });
        }
        const focused = daily || execution || change || design || rectification;
        recordReviewChecks(args.progress, reply);
        const reviewLabel = execution ? '核对项目进展与风险' : change ? '核对需求变更影响' : design ? '拟订测试用例'
          : rectification ? '拟订整改与复验' : delivery ? '核对交付验收' : cost ? '核对投入成本' : '';
        const original = (execution && input.message?.trim()) || reviewLabel || (daily?.originalContent ?? input.message.trim());
        if ((focused || replacing) && thread === previous) thread = store.thread(user.id, previous.id);
        if (execution && priorRisk) {
          const older = thread.messages.findLast(item => item.execution && item.proposal)?.proposal;
          if (older?.status === 'pending') { older.status = 'cancelled'; older.replacement = { proposalId: reply.proposal.id }; }
        }
        if (replacing) {
          const source = replacementSource(thread);
          if (source.proposal.replacement) return send(200, { thread: visibleThread(thread, store.records(), user, canRead) });
          if (!reply.proposal) fail(409, '未生成新草稿，请重新整理');
          source.proposal.status = 'cancelled';
          source.proposal.replacement = { proposalId: reply.proposal.id, inputHash: adjustmentHash };
          source.steps = source.steps.map(step => step.status === 'pending' ? { label: '已由新草稿替换', status: 'cancelled' } : step);
        }
        if (!thread.title) thread.title = execution?.risks[0].title || change?.change.title || design?.revision.title
          || rectification?.finding.title || delivery?.batch.title || cost?.scope.title
          || (daily ? reply.proposal.operations[0].data.nameZh : original.split(/\r?\n/)[0].slice(0, 48));
        thread.capabilityId = input.capabilityId; thread.contextId = input.contextId || null; thread.updatedAt = date();
        if (reply.proposal) reply.proposal.personId = user.personId;
        if (asOf) reply.replay = makeReplayReceipt({ args, reply, sourceIds: reply.references.map(ref => ref.id), digest });
        if (execution || change || rectification) reply.businessReplay = makeBusinessReplay({
          capability: input.capabilityId, user, reply, records, digest,
          sourceIds: [input.contextId, ...(reply.businessReadIds ?? reply.references.map(ref => ref.id))],
        });
        currentAssistantUsage()?.status(reply.proposal ? '正在保存本轮对话和待确认的草稿' : '正在保存本轮答复和引用出处');
        thread.messages.push({ id: randomUUID(), role: 'user', content: original, createdAt: date(), steps: [], references: daily || execution ? reply.references : [] }, { ...reply, createdAt: date() });
        const action = reviewLabel || (daily ? '整理日报正文' : `工作流查询与草稿：${input.capabilityId}`);
        store.transaction(() => { store.saveThread(user.id, thread); store.audit(user.id, 'assistant.chat', input.contextId || '', '成功', action); });
        return send(200, { thread: visibleThread(thread, focused ? store.records() : records, user, canRead) });
      }
      const assistantAction = /^\/api\/assistant\/proposals\/([a-f0-9-]+)\/(confirm|cancel)$/.exec(route);
      if (assistantAction && req.method === 'POST') {
        const input = await bodyOf(req);
        if (typeof input.threadId !== 'string') fail(400, '请重新打开对话后操作');
        const thread = store.thread(user.id, input.threadId);
        const message = thread?.messages.find(item => item.proposal?.id === assistantAction[1]);
        if (!thread || !message) fail(404, '找不到待确认的草稿，请重新打开对话');
        const proposal = message.proposal, records = store.records();
        const costCheck = proposal.kind === costCheckCapability.id;
        if (assistantAction[2] === 'cancel') {
          if (proposal.status === 'applied') fail(409, '草稿已保存，请打开记录继续办理');
          if (proposal.status !== 'cancelled') {
            if (proposal.previousReviewId) {
              const before = thread.messages.find(entry => entry.proposal?.id === proposal.previousReviewId)?.proposal;
              if (before?.replacement?.proposalId === proposal.id) { before.status = 'pending'; delete before.replacement; }
            }
            proposal.status = 'cancelled'; thread.updatedAt = date();
            message.steps = message.steps.map(step => step.status === 'pending' ? { label: '已取消本次保存', status: 'cancelled' } : step);
            store.transaction(() => { store.saveThread(user.id, thread); store.audit(user.id, 'assistant.cancel', proposal.contextId || '', '成功', '取消业务草稿提案'); });
          }
          return send(200, { thread: visibleThread(thread, records, user, canRead), message: '已取消保存', recordIds: [] });
        }
        if (proposal.status === 'cancelled') fail(409, proposal.replacement ? '该草稿已替换，请保存新草稿' : '已取消保存，请重新整理草稿');
        if (proposal.status === 'applied') return send(200, { thread: visibleThread(thread, records, user, canRead), message: costCheck ? '核对结果已保存' : '草稿已保存', recordIds: proposal.recordIds.filter(id => canRead(user, records.find(r => r.id === id), records)) });
        if (user.role === 'viewer') fail(403, '请由业务经办人确认保存');
        if (proposal.personId !== user.personId) fail(409, '经办人已变更，请重新整理草稿');
        if (proposal.catalogVersion !== catalog.version) fail(409, '业务表单已更新，请重新整理草稿');
        for (const condition of proposal.preconditions) {
          const current = recordOf(records, condition.id, user);
          if (current.deleted || current.archived || current.version !== condition.version)
            fail(409, `关联记录「${current.data.nameZh || current.id}」已变更，${costCheck ? '请重新核对' : '请重新整理草稿'}`);
        }
        const testDesign = proposal.kind === testDesignCapability.id;
        if (!testDesign && proposal.contextId && !canWrite(user, recordOf(records, proposal.contextId, user), records)) fail(403, '当前对象的办理权限已变化');
        const edited = proposal.original && Object.hasOwn(input, 'description');
        if (edited && (typeof input.description !== 'string' || !input.description.trim() || input.description.length > 6000)) fail(400, '日报正文须为1至6000个字符');
        const followUpArgs = { records, user, contextId: proposal.contextId, canRead, canWrite };
        const currentCost = costCheck ? specialistTasks.reply({ ...followUpArgs, capabilityId: costCheckCapability.id, fields: { budgetId: message.costCheck.budget.id } }, costCheckAccess) : null;
        if (currentCost && (!currentCost.costCheck.canSave || canonical(currentCost.costCheck) !== canonical(message.costCheck)))
          fail(409, '预算、工时或费率已更新，请重新核对投入成本');
        const changeFollowUp = proposal.kind === changeImpactCapability.id;
        const rectificationFollowUp = proposal.kind === inspectionRectificationCapability.id;
        const confirmedDesign = testDesign ? prepareTestDesign(followUpArgs, message.testDesign, input.cases) : null;
        let followUp;
        if (changeFollowUp) followUp = prepareChangeFollowUp(followUpArgs, message.changeImpact, input.followUp);
        if (proposal.kind === projectExecutionCapability.id) followUp = prepareProjectFollowUp(followUpArgs, message.execution, input.followUp);
        if (rectificationFollowUp) followUp = prepareInspectionRectification(followUpArgs, message.inspectionRectification, input.followUp);
        const result = store.transaction(() => {
          if (edited) proposal.operations[0].data.description = input.description.trim();
          if (followUp) proposal.operations = [followUp];
          if (confirmedDesign) {
            proposal.operations = confirmedDesign.operations;
            message.testDesign.cases = confirmedDesign.cases;
          }
          if (currentCost) proposal.operations = [costReportOperation(currentCost)];
          const after = [...records], created = [];
          for (const operation of proposal.operations) {
            if (operation.kind !== 'create') fail(403, '助手只允许创建已确认的业务草稿');
            const next = prepareCreate(operation, after, user);
            if (currentCost) {
              next.data.currentStatus = records.find(item => item.id === currentCost.costCheck.budget.id).data.currentStatus;
              next.frozen = true;
            }
            after.push(next); created.push(next);
            if (followUp) openFollowUp(after, next, user);
          }
          const recordIds = created.map(item => item.id);
          if (rectificationFollowUp) linkInspectionRectification(after, proposal.contextId, created[0], user);
          const auditLabel = followUp ? (rectificationFollowUp ? '已安排巡检整改任务' : changeFollowUp ? '已安排需求变更跟进任务' : '已安排项目跟进任务')
            : confirmedDesign ? `确认保存${created.length}项测试用例` : costCheck ? '保存投入成本核对结果' : `确认保存${created.length}项业务草稿`;
          const subjectIds = rectificationFollowUp || costCheck ? [...recordIds, proposal.contextId] : recordIds;
          const outcome = commit(records, after, user, 'assistant.confirm', subjectIds, `assistant-${proposal.id}`, auditLabel);
          proposal.status = 'applied'; proposal.recordIds = recordIds; thread.updatedAt = date();
          message.steps = message.steps.map(step => step.status === 'pending' ? { label: costCheck ? '投入成本核对结果已保存' : '业务草稿已保存', status: 'completed' } : step);
          const content = followUp ? `已安排「${followUp.data.nameZh}」`
            : confirmedDesign ? `已保存 ${created.length} 条测试用例。` : costCheck ? '已保存投入成本核对结果。' : `已保存${created.length}项草稿。打开记录可继续办理。`;
          thread.messages.push({ id: randomUUID(), role: 'assistant', content, createdAt: date(), steps: [], references: created.map(item => ({ id: item.id, name: item.data.nameZh, type: item.type })) });
          store.saveThread(user.id, thread);
          return { thread: visibleThread(thread, after, user, canRead), message: outcome.message, recordIds };
        });
        return send(200, result);
      }
      if (route === '/api/accounts') {
        if (user.role !== 'admin') fail(403, '仅系统管理员可以管理账号');
        if (req.method === 'GET') return send(200, { accounts: store.accounts() });
        if (req.method === 'POST') {
          const input = await bodyOf(req);
          if (typeof input.username !== 'string' || !accountUsernamePattern.test(input.username)) fail(400, '账号须为3至40位字母、数字、点、横线或下划线');
          let credentials;
          if (input.password !== undefined) {
            if (store.accounts().some(account => account.username === input.username)) fail(400, '此入口不修改已有账号密码');
            if (typeof input.password !== 'string' || input.password.length < 10 || input.password.length > 200) fail(400, '新账号密码须为10至200个字符');
            credentials = await passwordCredentials(input.password);
          }
          user = store.session(token);
          if (!user) fail(401, '请先登录');
          if (user.role !== 'admin') fail(403, '仅系统管理员可以管理账号');
          const accounts = store.accounts();
          const existing = accounts.find(account => account.username === input.username);
          if (existing && input.password !== undefined) fail(400, '此入口不修改已有账号密码');
          const accountChanged = () => fail(409, '账户授权已有更新，请核对最新授权后再保存', {
            currentAccount: store.accounts().find(account => account.username === input.username),
          });
          if (existing && input.version !== existing.version) accountChanged();
          const next = { ...existing, ...input, active: input.active ?? existing?.active ?? true };
          if (typeof next.name !== 'string' || !next.name.trim() || next.name.length > 80) fail(400, '请输入有效姓名');
          if (typeof next.role !== 'string' || !Object.hasOwn(accountRoleNames, next.role)) fail(400, '账号角色无效');
          if (typeof next.active !== 'boolean') fail(400, '请选择启用或停用');
          const before = store.records();
          if (!before.some(r => r.id === next.personId && isA(r.type, 'Person') && !r.archived && !r.deleted)) fail(400, '账号必须关联有效人员档案');
          const managesOrganization = workDatabase && isManagementRole(next.role);
          const validScope = managesOrganization && canChooseManagementOrganization(next.role, next.personId, next.managementOrgId, before);
          if (next.role === 'director' && !validScope) fail(400, '请为研发中心总监选择所属部门的上级管理组织');
          if (input.managementOrgId != null && !validScope) fail(400, managesOrganization ? '请选择本人所属部门或下级组织' : '请选择可管理组织的账号角色');
          const managementOrgId = managesOrganization ? next.managementOrgId ?? null : null;
          const managedOrganization = validScope && before.find(item => item.id === managementOrgId);
          if (workDatabase && existing && next.personId !== existing.personId) fail(409, '账号沿用原人员档案，请为另一位人员开通个人账号');
          if (workDatabase && accounts.some(account => account.personId === next.personId && account.username !== next.username)) fail(409, '该人员已有账号，请在账号列表维护');
          if (!existing && !credentials) fail(400, '新账号密码须为10至200个字符');
          if (next.expiresAt != null && next.expiresAt !== '' && (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(next.expiresAt) || !Number.isFinite(Date.parse(next.expiresAt)))) fail(400, '请选择有效的授权到期时间');
          const expiresAt = next.expiresAt ? Date.parse(next.expiresAt) : null;
          if (input.username === user.id && (!next.active || next.role !== 'admin' || expiresAt)) fail(409, '不能停用当前管理员或使当前管理授权失效');
          const result = store.transaction(() => {
            if (!store.saveAccount({ ...next, expiresAt, managementOrgId }, credentials, existing?.version)) accountChanged();
            const scope = validScope ? managedOrganization?.data.nameZh : managementOrgId ? '管理组织已失效' : '随人员所属部门';
            return commit(before, [...before], user, existing ? 'account.update' : 'account.create', [next.personId], randomUUID(), `${existing ? '调整' : '创建'}账号${next.username}，角色${next.role}${managesOrganization ? `，管理范围：${scope}` : ''}，${next.active ? '启用' : '停用'}${expiresAt ? `，授权截止${shanghaiDateTime(expiresAt)}` : ''}`);
          });
          return send(existing ? 200 : 201, { ...result, account: store.accounts().find(account => account.username === next.username) });
        }
      }
      if (route === '/api/audit' && req.method === 'GET') {
        const params = requestUrl.searchParams;
        const all = indexedRecords();
        const visibleIds = readableRecords(user, all).map(record => record.id);
        const recordId = params.get('record') || '';
        if (recordId && !visibleIds.includes(recordId)) fail(404, '找不到该记录');
        const positiveInt = key => {
          const value = Number(params.get(key));
          return Number.isSafeInteger(value) && value > 0 ? value : null;
        };
        const before = positiveInt('before');
        return send(200, store.auditPage({ user, workDatabase, visibleIds, recordId, before, after: before ? null : positiveInt('after'),
          query: (params.get('q') || '').trim(), action: params.get('action') || '', outcome: params.get('outcome') || '',
          page: positiveInt('page') || 1, actionLabel: action => auditActionName({ action }, workflowCatalog) }));
      }
      if (route === '/api/workbench' && req.method === 'GET') return send(200, readWorkbench(user).desk);
      if (route === '/api/state' && req.method === 'GET') {
        timing = requestTiming(res, 'state', correlationId, elapsed);
        // 版本变化时还包括读取、反序列化和建立内存索引，不能当作纯 SQL 时间。
        const snapshot = readWorkspaceSnapshot();
        const all = snapshot.records;
        timing.mark('records');
        const records = visibleRecords(user, all), ids = new Set(records.map(r => r.id));
        timing.mark('scope');
        const live = all.filter(record => !record.deleted);
        const notifications = [...inboxNotifications(user, records, all), ...knowledgeReviewNotices(user, records, all)];
        const createTypes = user.role === 'viewer' ? [] : Object.keys(catalog.classes).filter(type => !systemRecords.has(type)
          && (user.role === 'admin' || (!governanceRecords.has(type) && !isSensitivePersonnelRecord(type) && (!workDatabase || !isOrganizationAuthority(type)))));
        const planningRequirementIds = planning.eligibleRequirementIds(records);
        const module = requestUrl.searchParams.get('module');
        const readableHistory = thread => ids.has(thread.contextId) && hasConversationBody(visibleThread(thread, all, user, canRead));
        const inspectionHistory = isManagementRole(user.role) && moduleIncludesType(module, 'InspectionFinding')
          ? store.workflowContextIds(user.id, inspectionRectificationCapability.id, readableHistory) : new Set();
        const recycledKnowledgeDrafts = recycledKnowledge(user, all, ids);
        const state = { records: requestUrl.searchParams.get('compactKnowledge') === '1' ? records.map(omitKnowledgeBody) : records,
          recycledKnowledgeDrafts, user, workDatabase, catalogVersion: catalog.version, createTypes, versionPlanningRequirementIds: planningRequirementIds, projectPlanningRequirementIds: planningRequirementIds,
          canUseWence: !!wenceProfile(user, administrator, all, store.accounts()),
          canManageAssistantFeedback: feedbackAdmin(user, administrator),
          canConfigureModels: feedbackAdmin(user, administrator),
          canUseSkills: !!skillCenter,
          canMaintainSkills: !!skillCenter && feedbackAdmin(user, administrator),
          dailyTaskIds: dailyTaskIds(user, all, canWrite),
          workReportTaskIds: workReports.taskIds(user, all),
          dailyHistoryIds: moduleIncludesType(module, 'Task')
            ? [...store.workflowContextIds(user.id, 'daily.compose', readableHistory)] : [],
          testDesignRevisionIds: testDesignRevisionIds(user, all, canRead, canWrite),
          inspectionRectificationFindingIds: inspectionRectificationFindingIds(user, all, canRead, canWrite),
          inspectionRectificationHistoryIds: records.filter(item => !item.deleted && !item.archived && item.type === 'InspectionFinding'
            && inspectionHistory.has(item.id)).map(item => item.id),
          costCheckContextIds: isManagementRole(user.role) ? live.filter(record => canCheckCost(user, record, all)).map(record => record.id) : [],
          valueMeasurementIds: isManagementRole(user.role) ? live.filter(record => record.type === 'ValueCalculation' && !record.archived && canWrite(user, record, all)).map(record => record.id) : [],
          staffingTaskIds: staffingTasks({ records: all, user, canRead, canWrite }).map(item => item.id),
          resourceSchedulingIds: isManagementRole(user.role) ? records.filter(item => reservableResource(item) || schedulableReservation(item, all, user, canWrite)).map(item => item.id) : [],
          procurementPreparationIds: records.filter(item => item.type === 'ProcurementOrder' && canPrepareProcurement(item, all, user, canWrite)).map(item => item.id),
          applicationPreparationIds: records.filter(item => item.type === 'ApplicationCase' && !item.deleted && !item.archived).map(item => item.id),
          quotePreparationOpportunityIds: records.filter(item => canPrepareOpportunityQuote(item, all, user)).map(item => item.id),
          quotePreparationQuoteIds: records.filter(item => canPrepareExistingQuote(item, all, user)).map(item => item.id),
          indicatorInquiryIds: live.filter(item => !item.archived && ids.has(item.id) && indicatorContextTypes.has(item.type)).map(item => item.id),
          governanceReviewIds: records.filter(item => !item.deleted && !item.archived && governanceReviewTypes.has(item.type)
            && !isRegisteredRecordSource(item) && !isBuiltInSourceChannel(item)).map(item => item.id),
          ...(requestUrl.searchParams.get('includeAudit') !== '0' && {
            audit: store.auditPage({ user, workDatabase, visibleIds: [...ids], size: 300 }).items,
          }),
          notifications, workflowCatalog };
        timing.mark('workspace');
        if (module) {
          if (module === 'home') state.recentlyUpdated = recentlyUpdatedRecords(state.records, catalog);
          prepareModuleResponse(state, module, requestUrl.searchParams, digest, snapshot.id);
          timing.mark('projection');
        }
        if (requestUrl.searchParams.get('includeCatalog') === '1') state.catalog = catalog;
        return await send(200, state, { compress: true });
      }
      if (route === '/api/export' && req.method === 'POST') {
        const selection = readExportSelection(await bodyOf(req));
        user = readCurrentUser();
        if (!user) fail(401, '请先登录');
        const all = indexedRecords();
        const visible = readableRecords(user, all);
        const recycled = selection.scope === 'recycle' ? recycledKnowledge(user, all, new Set(visible.map(record => record.id))) : [];
        const result = selectExportRecords(selection, visible, recycled);
        store.audit(user.id, 'export', '', '成功', `导出${selection.scope === 'recycle' ? '回收站' : '业务列表'}${result.records.length}条记录`);
        return send(200, result);
      }
      if (route === '/api/export' && req.method === 'GET') {
        const all = indexedRecords();
        const visible = visibleRecords(user, all);
        if (requestUrl.searchParams.get('recycle') === '1') {
          const records = [...visible.filter(record => record.deleted), ...recycledKnowledge(user, all, new Set(visible.map(record => record.id)))]
            .map(({ id, type, deletedAt, data }) => ({ id, type, deletedAt, deleted: true,
              data: { nameZh: data.nameZh, ownedBy: data.ownedBy, currentStatus: data.currentStatus } }));
          const references = new Set(records.flatMap(({ data }) => [data.ownedBy, data.currentStatus]).filter(Boolean));
          const labels = visible.filter(record => references.has(record.id))
            .map(({ id, data }) => ({ id, data: { nameZh: data.nameZh } }));
          store.audit(user.id, 'export', '', '成功', `导出回收站授权范围内${records.length}条记录`);
          return send(200, { records, labels });
        }
        const records = visible.map(({ canEdit, canDelete, canRestore, ...r }) => r);
        store.audit(user.id, 'export', '', '成功', `导出授权范围内${records.length}条记录`);
        return send(200, { version: catalog.version, exportedAt: date(), exportedBy: user.name, records });
      }
      if (route === '/api/roster/preview' && req.method === 'POST') {
        if (user.role !== 'admin') fail(403, '仅系统管理员可以预览人员名册');
        const input = await bodyOf(req);
        const source = await parseRosterSpreadsheet(input).catch(error => fail(422, error.message));
        return send(200, previewRoster(source.rows, store.records()));
      }
      if (route === '/api/import/excel-template' && req.method === 'GET') {
        if (user.role !== 'admin') fail(403, '仅数据管理员可以下载导入模板');
        const type = requestUrl.searchParams.get('type');
        if (!Object.hasOwn(catalog.classes, type) || systemRecords.has(type)) fail(400, '请选择有效的业务对象类型');
        const schema = catalog.schema.$defs[type];
        const fields = new Set([...(schema.required || []), ...Object.keys(schema.properties)]);
        fields.delete('entityId'); fields.delete('nameZh');
        const headings = ['编号', '业务类型', '名称'];
        for (const key of fields) {
          if (importColumnKeys.get(key) !== key) continue;
          const label = catalog.attributes[key]?.name || catalog.relations[key]?.name;
          headings.push(importColumnKeys.get(label) === key ? label : key);
        }
        const template = await businessSpreadsheetTemplate(headings).catch(() => fail(503, '暂时无法生成 Excel 模板，请稍后重试。'));
        return send(200, template);
      }
      if (route === '/api/import/excel' && req.method === 'POST') {
        if (user.role !== 'admin') fail(403, '仅数据管理员可以导入');
        const input = await bodyOf(req);
        if (!Object.hasOwn(catalog.classes, input.type)) fail(400, '请选择有效的业务对象类型');
        const parsed = await parseBusinessSpreadsheet(input).catch(error => fail(422, error.message));
        const columns = parsed.headings.map((label, index) => ({ label, index, key: label ? importColumnKeys.get(label) : null }))
          .filter(column => column.label);
        const unknown = [...new Set(columns.filter(column => !column.key).map(column => column.label))];
        if (unknown.length) fail(422, `无法识别的列：${unknown.join('、')}，请按模板表头填写`);
        const idColumn = columns.find(column => column.key === 'id');
        if (!idColumn) fail(422, 'Excel 缺少“编号”列');
        const typeColumn = columns.find(column => column.key === 'type');
        const records = [], errors = [];
        for (const row of parsed.rows) {
          const id = row.cells[idColumn.index];
          const type = (typeColumn && row.cells[typeColumn.index]) || input.type;
          if (!id) { errors.push({ row: row.row, error: '缺少编号' }); continue; }
          if (!Object.hasOwn(catalog.classes, type)) { errors.push({ row: row.row, id, error: `无法识别的业务类型：${type}` }); continue; }
          const data = { entityId: id };
          const fields = catalog.schema.$defs[type].properties;
          for (const column of columns) {
            if (['id', 'type'].includes(column.key)) continue;
            const value = row.cells[column.index];
            if (value === '') continue;
            try { data[column.key] = excelCellValue(value, fields[column.key]); }
            catch (error) { errors.push({ row: row.row, id, field: column.key, error: error.message }); }
          }
          records.push({ id, type, data, row: row.row });
        }
        if (errors.length) fail(422, 'Excel 有内容无法转换，请按行号核对后重试。', errors);
        if (!records.length) fail(422, 'Excel 没有可导入的数据行');
        return send(200, { records, rows: parsed.rows.length, errors });
      }
      if (['/api/import/preview', '/api/import'].includes(route) && req.method === 'POST') {
        if (user.role !== 'admin') fail(403, '仅数据管理员可以导入');
        const input = await bodyOf(req);
        if (!Array.isArray(input.records) || input.records.length > 10000) fail(400, '请按导入模板填写记录，单次最多导入10,000条');
        const sourceName = input.sourceName ?? '手工提交 JSON';
        if (workDatabase && (typeof sourceName !== 'string' || !sourceName.trim() || sourceName.length > 240 || /[\r\n\x00]/.test(sourceName))) fail(400, '请填写有效的导入来源名称');
        const requestId = randomUUID();
        const before = store.records(), existing = new Map(before.map(r => [r.id, r]));
        const added = [], duplicates = [], errors = [], seen = new Set();
        const inputRows = new Map();
        const importContent = data => canonical(workDatabase ? recordDataForImportComparison(data, existing) : data);
        for (const [index, item] of input.records.entries()) {
          const excelRow = Number.isSafeInteger(item?.row) && item.row > 0 ? item.row : undefined;
          const row = excelRow ?? index + 1;
          if (!item || typeof item.id !== 'string' || typeof item.type !== 'string' || !Object.hasOwn(catalog.classes, item.type) || !item.data || typeof item.data !== 'object' || Array.isArray(item.data)) { errors.push({ row, error: '缺少记录编号、业务类型或内容' }); continue; }
          if (seen.has(item.id)) { errors.push({ row, id: item.id, error: '导入文件内编号重复' }); continue; } seen.add(item.id);
          const old = existing.get(item.id);
          if (old?.deleted) { errors.push({ row, id: item.id, error: '记录已删除，请在回收站恢复原记录' }); continue; }
          if (workDatabase && item.data.isSynthetic != null && item.data.isSynthetic !== false) { errors.push({ row, id: item.id, error: '请选择真实业务记录导入' }); continue; }
          if (old) { if (old.type === item.type && importContent(old.data) === importContent(item.data)) duplicates.push(item.id); else errors.push({ row, id: item.id, error: '编号已存在且内容冲突，请在对象档案办理更正' }); continue; }
          if (item.type === 'EntityReference' && item.data.mappingStatus !== 'Proposed') { errors.push({ row, id: item.id, field: 'mappingStatus', error: '请导入待核对映射，再办理来源核对' }); continue; }
          if (item.type === 'ExternalWorkOrder' && item.data.actualEnd != null) { errors.push({ row, id: item.id, field: 'actualEnd', error: '导入工单后办理关闭并登记实际关单日' }); continue; }
          const importedState = before.find(r => r.id === item.data.currentStatus);
          if (systemRecords.has(item.type) || item.frozen || item.archived || item.deleted || item.deletedAt || item.deletedBy || (item.data.currentStatus && importedState?.data.nameZh !== '草稿')) { errors.push({ row, id: item.id, error: '请选择草稿记录导入，审批等已办记录请在对应业务中查询' }); continue; }
          added.push(record(item.type, item.id, workDatabase ? { ...item.data, isSynthetic: item.data.isSynthetic } : item.data));
          inputRows.set(item.id, { row, excelRow });
        }
        const validateAdded = pending => {
          const rows = [...before, ...pending];
          const combined = workDatabase ? registerRecordSources(before, rows, { user, action: 'import', requestId, importFile: sourceName }) : rows;
          validateAll(combined);
          for (const addedRecord of pending) {
            try {
              checkLineDraft(addedRecord, combined);
              checkReferences(addedRecord.data, combined, user);
            } catch (error) {
              error.recordId ??= addedRecord.id;
              throw error;
            }
          }
        };
        const importError = error => ({ row: inputRows.get(error.recordId)?.row, id: error.recordId, field: error.field, error: error.message });
        if (route.endsWith('/preview')) {
          // 预检逐条排除已定位的问题记录，一次列出所有错行；实际导入仍要求全部通过。
          let pending = [...added], passed = false;
          for (let attempt = 0; attempt < 200 && pending.length; attempt++) {
            try { validateAdded(pending); passed = true; break; }
            catch (error) {
              errors.push(importError(error));
              if (!error.recordId) break;
              const remaining = pending.filter(item => item.id !== error.recordId);
              if (remaining.length === pending.length) break;
              pending = remaining;
            }
          }
          if (!passed && pending.length) errors.push({ error: '部分记录未完成校验，请修正后重新检查' });
        } else {
          try { validateAdded(added); }
          catch (error) { errors.push(importError(error)); }
        }
        const rejectedIds = new Set(errors.map(item => item.id).filter(Boolean));
        const validRows = added.filter(item => !rejectedIds.has(item.id));
        const responseRecords = (route.endsWith('/preview') ? validRows : added).map(item => {
          const row = inputRows.get(item.id)?.excelRow;
          return row === undefined ? item : { ...item, row };
        });
        const summary = { added: validRows.length, duplicates: duplicates.length, rejected: errors.length, errors,
          records: responseRecords, valid: errors.length === 0 };
        if (route.endsWith('/preview')) return send(200, summary);
        if (errors.length) fail(422, `导入未完成：${errors[0].error}`, errors);
        if (!added.length) return send(200, { ...summary, message: '没有新增记录，重复记录已跳过' });
        const result = store.transaction(() => commit(before, [...before, ...added], user, 'import', added.map(r => r.id), requestId, `导入${added.length}条记录`, sourceName));
        return send(200, { ...summary, ...result });
      }
      if (route === '/api/records' && req.method === 'POST') {
        const input = await bodyOf(req), requestId = input.requestId ?? randomUUID();
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId)) fail(400, '请重新打开发起新建的页面');
        const fingerprint = digest({ action: 'record.create', type: input.type, data: input.data });
        const result = store.transaction(() => {
          const before = store.records();
          const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId);
          if (existing) {
            if (existing.username !== user.id) fail(409, '请重新打开发起新建的页面');
            const previous = JSON.parse(existing.response);
            if (existing.fingerprint !== fingerprint) {
              const original = previous.record && before.find(item => item.id === previous.record.id);
              const details = canRead(user, original, before) && !original.deleted
                ? { recordId: original.id } : undefined;
              fail(409, '这次提交已处理，请核对原记录', details);
            }
            recordOf(before, previous.record.id, user);
            return { ...previous, replayed: true };
          }
          const created = prepareCreate(input, before, user);
          const response = commit(before, [...before, created], user, 'record.create', [created.id], requestId,
            `新建${created.data.nameZh || catalog.classes[created.type].name}`);
          if (input.requestId != null) {
            store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(requestId, user.id, fingerprint, JSON.stringify(response));
          }
          return response;
        });
        return send(result.replayed ? 200 : 201, result);
      }
      const measurementRoute = /^\/api\/records\/([^/]+)\/value-measurement(\/preview)?$/.exec(route);
      if (measurementRoute && ((!measurementRoute[2] && req.method === 'GET') || (measurementRoute[2] && req.method === 'POST'))) {
        const contextId = decodeURIComponent(measurementRoute[1]);
        if (measurementRoute[2]) {
          const { actionId, input } = await bodyOf(req);
          return send(200, valuePreview({ contextId, records: store.records(), user, canRead, canWrite }, actionId, input));
        }
        return send(200, valueMeasurement({ contextId, records: store.records(), user, canRead, canWrite }));
      }
      const objectRoute = /^\/api\/records\/([^/]+)(?:\/(archive|restore|actions|files)(?:\/([^/]+))?)?$/.exec(route);
      if (objectRoute) {
        const id = decodeURIComponent(objectRoute[1]), section = objectRoute[2], actionId = objectRoute[3] && decodeURIComponent(objectRoute[3]);
        const input = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await bodyOf(req) : null;
        if (section === 'actions' && actionId && req.method === 'POST') {
          const result = store.transaction(() => {
            const before = store.records(), target = recordOf(before, id, user);
            if (target.deleted) fail(409, '记录已删除，请先在回收站恢复');
            if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{8,160}$/.test(input.requestId)) fail(400, '请刷新记录后重新办理');
            if (!canRunRecordAction(user, target, before, actionId, input.input || {})) fail(403, '无此对象的办理权限');
            const fingerprint = digest({ id, actionId, input: input.input || {} });
            const existing = store.db.prepare('SELECT * FROM requests WHERE id=?').get(input.requestId);
            if (existing) {
              if (existing.username !== user.id || existing.fingerprint !== fingerprint) fail(409, '办理内容已变更，请刷新记录后重试');
              return { ...JSON.parse(existing.response), replayed: true };
            }
            checkVersion(target, input.version);
            if (target.archived) fail(409, '已归档对象不可办理');
            const live = before.filter(r => !r.deleted);
            const available = getActions(target, live, user).find(a => a.id === actionId);
            if (!available?.enabled) fail(403, available?.reason || '此对象不支持此操作');
            const lineBlock = lineAccessReason(user, before)(id, actionId);
            if (lineBlock) fail(403, lineBlock);
            if (['value.calculate', 'value.confirm'].includes(actionId) && input.previewToken !== undefined) {
              const preview = valuePreview({ contextId: id, records: before, user, canRead, canWrite }, actionId, input.input);
              if (preview.previewToken !== input.previewToken) fail(409, '测算依据已更新，请重新复算');
            }
            for (const field of available.fields || []) if (field.type === 'reference' && input.input?.[field.key]) recordOf(live, input.input[field.key], user);
            let signedPriceFile;
            if (actionId === 'contract.register-price') {
              const { lines, files, reason } = priceOptions(target, before, user);
              if (reason) fail(422, reason);
              const line = lines.find(option => option.value === input.input?.quoteLineId);
              const file = files.find(option => option.id === input.input?.fileId);
              if (!line || !file) fail(422, '请重新选择同一客户的已批准报价明细和本合同的签约原件。');
              signedPriceFile = { ...file, quoteLineId: line.value };
            }
            // 回收站记录保留编号占位，业务引擎按归档态忽略，返回后还原原始历史元数据。
            const outcome = runAction(before.map(r => r.deleted ? { ...r, archived: true } : r), id, actionId, input.input || {}, user, signedPriceFile);
            const beforeById = new Map(before.map(item => [item.id, item]));
            outcome.records = outcome.records.map(current => beforeById.get(current.id)?.deleted ? beforeById.get(current.id) : current);
            for (const changed of outcome.records) {
              const old = beforeById.get(changed.id);
              if (old && canonical([old.data, old.frozen, old.archived]) === canonical([changed.data, changed.frozen, changed.archived])) continue;
              const confirmedRelease = actionId === 'version.release.confirm' && old?.type === 'Release' && old.id === outcome.details?.releaseId;
              if (old && !confirmedRelease && !(old.id === id && (testRequestActions.has(actionId) || isSensitivePersonnelRecord(old.type)))
                  && !systemRecords.has(old.type) && !canWrite(user, old, before)) fail(403, `动作涉及无权维护的对象：${old.id}`);
              const actionEvidence = systemRecords.has(changed.type) || changed.type === 'Review'
                || (['Document', 'DocumentVersion'].includes(changed.type) && values(changed.data.aboutEntity).includes(id));
              if (!old && isManagementRole(user.role) && !testRequestActions.has(actionId) && (user.managementOrgId === undefined || !actionEvidence)) {
                const projects = projectScope(changed, outcome.records);
                const canManageProjects = user.managementOrgId !== undefined
                  ? managerCanMaintain(user, changed, outcome.records, projects)
                  : projects.every(projectId => outcome.records.find(r => r.id === projectId)?.data.ownedBy === user.personId);
                if (projects.length && !canManageProjects) fail(403, '动作不能在只读项目中生成业务记录');
              }
              checkReferences(changed.data, outcome.records, user);
            }
            const auditIds = actionId === 'test.request.submit' ? [id, outcome.details.requestId] : [id];
            const response = commit(before, outcome.records, user, actionId, auditIds, input.requestId, outcome.message || available.label);
            if (outcome.details) response.details = outcome.details;
            store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(input.requestId, user.id, fingerprint, JSON.stringify(response));
            return response;
          });
          return send(200, result);
        }
        const before = store.records();
        const deletedDraft = section === 'restore' && req.method === 'POST'
          ? before.find(record => record.id === id && canRestoreKnowledgeDraft(user, record)) : undefined;
        const target = deletedDraft || recordOf(before, id, user);
        if (section === 'actions' && req.method === 'GET') {
          const actions = target.deleted ? [] : getActions(target, before.filter(r => !r.deleted), user);
          const lineBlock = lineAccessReason(user, before);
          return send(200, { actions: actions.map(action => {
            if (!canRunRecordAction(user, target, before, action.id))
              return { ...action, blockers: undefined, applicable: false, enabled: false, reason: '无此对象的办理权限' };
            const blocked = action.enabled && lineBlock(id, action.id);
            if (blocked) return { ...action, enabled: false, reason: blocked };
            if (action.id === 'contract.register-price' && action.enabled) {
              const { lines, files, reason } = priceOptions(target, before, user);
              return { ...action, enabled: !reason, reason, fields: action.fields.map(field =>
                field.key === 'quoteLineId' ? { ...field, type: 'select', options: lines }
                  : field.key === 'fileId' ? { ...field, type: 'select', options: files.map(file => ({ value: file.id, label: file.label })) } : field) };
            }
            if (action.blockers) return { ...action, blockers: action.blockers.map(item => ({
              ...item, recordIds: item.recordIds.filter(recordId => canRead(user, before.find(record => record.id === recordId), before)),
            })) };
            if (action.id !== 'test.request.execute') return action;
            const caseIds = before.filter(item => item.type === 'TestCase' && values(target.data.aboutEntity).includes(item.id)
              && canRead(user, item, before) && canRunRecordAction(user, target, before, action.id, { caseId: item.id })).map(item => item.id);
            return { ...action, fields: action.fields.map(field => field.key === 'caseId' ? { ...field, optionIds: caseIds } : field) };
          }) });
        }
        if (section === 'files' && req.method === 'GET') return send(200, { files: filesForRecord(id) });
        if (!section && req.method === 'GET') return send(200, { record: visibleRecord(user, target, before) });
        if ((!section && req.method === 'DELETE') || (section === 'restore' && req.method === 'POST')) {
          if (!deletedDraft && !canWrite(user, target, before)) fail(403, '无权删除或恢复此对象');
          checkVersion(target, input.version);
          if (systemRecords.has(target.type) || isFrozenRecord(target, before)) fail(403, '正式办理、审计及冻结记录不能删除或恢复');
          checkLineDraft(target, before);
          const restoring = section === 'restore';
          if (restoring ? !target.deleted : target.deleted) fail(409, restoring ? '记录不在回收站，无需恢复' : '记录已在回收站');
          if (deletedDraft) checkKnowledgeDraftRestore(deletedDraft, before);
          if (restoring) checkReferences(target.data, before.map(r => r.id === id ? { ...r, deleted: false } : r), user);
          else {
            const referencing = referencesTo(id, before);
            if (referencing.length) {
              const names = referencing.slice(0, 3).map(r => canRead(user, r, before) ? `「${r.data.nameZh || r.id}」` : '受限业务记录').join('、');
              fail(409, `仍被${names}${referencing.length > 3 ? `等${referencing.length}条记录` : ''}引用，请先处理关联后删除`);
            }
            if (store.accounts().some(account => account.personId === id)) fail(409, '该人员仍关联登录账号，请保留人员身份和办理历史');
            if (isManagedOrganization(target) && store.accounts().some(account => account.managementOrgId === id))
              fail(409, '该组织仍用于账户授权，请先调整账户管理范围');
          }
          const next = { ...target, deleted: !restoring, deletedAt: restoring ? null : date(), deletedBy: restoring ? null : user.id };
          const candidate = before.map(r => r.id === id ? next : r);
          if (restoring) checkPendingWorkLog(next, candidate, user);
          const result = store.transaction(() => commit(before, candidate, user, restoring ? 'record.restore' : 'record.delete', [id], randomUUID(), `${restoring ? '恢复' : '删除'}${target.data.nameZh || id}`));
          const record = visibleRecords(user, candidate.map(r => r.id === id ? result.record : r)).find(r => r.id === id);
          return send(200, { ...result, record });
        }
        if (!section && req.method === 'PUT') {
          editable(target, user, before);
          if (!Number.isInteger(input.version) || target.version !== input.version) {
            fail(409, '同事已更新这条记录，请核对最新内容后保存', { code: 'record-version-conflict' });
          }
          const data = mergeRecordEdit(input, target, before, user);
          if (data.entityId !== id) fail(400, '统一标识不可修改');
          if (data.currentStatus !== target.data.currentStatus) fail(403, '状态只能通过业务动作变更');
          if (target.type === 'TestExecution' && (data.executionRequest || null) !== (target.data.executionRequest || null))
            fail(403, '请从提测单登记执行和结果');
          if (target.type === 'ExternalWorkOrder' && (data.actualEnd ?? null) !== (target.data.actualEnd ?? null))
            fail(403, '请在客户工单的办理操作中登记实际关单日');
          if (target.type === 'EntityReference' && data.mappingStatus !== target.data.mappingStatus) fail(403, '请通过来源与身份映射核对登记结果');
          if (target.type === 'EntityReference' && target.data.mappingStatus === 'Confirmed'
              && ['sourceNamespace', 'sourceKey', 'mapsToEntity'].some(key => canonical(target.data[key]) !== canonical(data[key])))
            fail(409, '正式映射已核对，请打开原档案查看确认依据');
          if (user.role !== 'admin' && (data.securityLevel !== target.data.securityLevel || (!workDatabase && data.isSynthetic !== target.data.isSynthetic))) fail(403, '不能修改数据访问级别或来源性质');
          if (workDatabase) { data.isSynthetic = target.data.isSynthetic; data.sourcedFrom = target.data.sourcedFrom; }
          if (isA(target.type, 'Requirement')) {
            const sources = confirmedFeedbackIds(id, before);
            if (sources.length) data.aboutEntity = [...new Set([...values(data.aboutEntity), ...sources])];
          } else if (target.type === 'Feedback') {
            const requirements = confirmedFeedbackLinks(before).filter(link => link.feedbackIds.includes(id)).map(link => link.requirementId);
            if (requirements.length) data.convertedToRequirement = [...new Set([...values(data.convertedToRequirement), ...requirements])];
          }
          if (target.type === 'ContractObligation') {
            const priceRefs = source => values(source.supportedBy).filter(ref => isSignedPrice(recordById(before, ref))).sort();
            if (canonical(priceRefs(data)) !== canonical(priceRefs(target.data)))
              fail(409, '请从合同义务的“登记签约价格”办理价格变更。');
          }
          if (target.type === 'Issue' && target.data.recordBasis === applicationFollowUpKind
              && ['recordBasis', 'affects', 'aboutEntity', 'governedBy', 'supportedBy'].some(key => canonical(data[key]) !== canonical(target.data[key])))
            fail(409, '申报待办保留原核对依据，请在申报页核对新增材料');
          const next = { ...target, data };
          const candidate = before.map(item => item.id === id ? next : item);
          if (!canWrite(user, next, candidate)) fail(403, '不能把记录转移到未获授权的对象范围');
          if (canonical(data.belongsToOrg) !== canonical(target.data.belongsToOrg)) checkProjectOrganization(user, next, candidate);
          checkLineDraft(next, before);
          checkPendingWorkLog(next, candidate, user);
          if (target.type === 'ValueCalculation') prepareValueCalculation(next, target, candidate, user);
          const result = store.transaction(() => commit(before, candidate, user, 'record.update', [id], randomUUID(), `更新${target.data.nameZh || id}`));
          return send(200, { ...result, record: visibleRecords(user, candidate.map(item => item.id === id ? result.record : item)).find(item => item.id === id) });
        }
        if (section === 'archive' && req.method === 'POST') {
          checkVersion(target, input.version); editable(target, user, before);
          if (workDatabase && store.accounts().some(account => account.personId === id)) fail(409, '该人员仍关联登录账号，请保留人员身份和办理历史');
          if (isManagedOrganization(target) && store.accounts().some(account => account.managementOrgId === id))
            fail(409, '该组织仍用于账户授权，请先调整账户管理范围');
          const referencing = referencesTo(id, before);
          if (referencing.length) fail(409, `仍有${referencing.length}条有效记录引用此对象，请先处理关联`);
          const candidate = before.map(r => r.id === id ? { ...r, archived: true } : r);
          const result = store.transaction(() => commit(before, candidate, user, 'record.archive', [id], randomUUID(), `归档${target.data.nameZh || id}`));
          const record = visibleRecords(user, candidate.map(r => r.id === id ? result.record : r)).find(r => r.id === id);
          return send(200, { ...result, record });
        }
      }
      if (route === '/api/files' && req.method === 'POST') {
        const input = await bodyOf(req), before = store.records(), target = recordOf(before, input.recordId, user);
        editable(target, user, before);
        const { file, content } = uploadedFile(input, target.id, user);
        const old = store.db.prepare('SELECT id,name,size,sha256 FROM files WHERE recordId=? AND sha256=?').get(target.id, file.sha256);
        if (old) return send(200, { file: old, message: '相同内容已存在' });
        store.transaction(() => { saveFile(file, content); commit(before, [...before], user, 'file.upload', [target.id], randomUUID(), `上传附件：${file.name}`); });
        if (target.knowledgeLibrary) void syncKnowledgeFiles(target.id);
        return send(201, { file, message: '附件已保存' });
      }
      const fileRoute = /^\/api\/files\/([a-f0-9-]+)$/.exec(route);
      if (fileRoute && req.method === 'GET') {
        const file = store.db.prepare('SELECT * FROM files WHERE id=?').get(fileRoute[1]);
        if (!file) fail(404, '附件不存在'); recordOf(store.records(), file.recordId, user);
        const bytes = Buffer.from(file.content);
        const inline = requestUrl.searchParams.get('inline') === '1' && /\.pdf$/iu.test(file.name) && bytes.subarray(0, 1024).includes('%PDF-');
        store.audit(user.id, inline ? 'file.preview' : 'file.download', file.recordId, '成功', `${inline ? '预览' : '下载'}附件：${file.name}`);
        res.writeHead(200, { 'Content-Type': inline ? 'application/pdf' : 'application/octet-stream', 'Content-Length': file.size,
          'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        return res.end(bytes);
      }
      if (route.startsWith('/api/')) fail(404, '接口不存在');
      if (!['GET', 'HEAD'].includes(req.method)) fail(405, '不支持此请求方法');
      return await serveStatic(req, res, resolve(root, 'dist/client'), route);
    } catch (error) {
      if (stream?.guided) return send(409, { error: '正在按补充要求调整', details: { assistantGuide: correlationId } });
      const missingFile = error.code === 'ENOENT';
      const status = error.status || (missingFile ? 404 : error.name === 'ValidationError' ? 422 : 500);
      const message = missingFile ? '暂时无法打开该页面，请稍后重试' : status === 500 ? '操作未完成，请稍后重试' : error.message;
      if (status >= 500) console.error(JSON.stringify({ event: 'http.request.error', status, durationMs: elapsed(),
        requestId: correlationId, operation: httpOperation(route), method: req.method, scope: route?.startsWith('/api/') ? 'api' : 'page',
        category: error.code === 'ERR_SQLITE_ERROR' ? 'database' : 'internal' }));
      if (user && !['GET', 'HEAD'].includes(req.method)) {
        try {
          store.audit(user.id, route, '', '失败', message);
        } catch {
          console.error(JSON.stringify({ event: 'http.request.audit.error', status, durationMs: elapsed(), requestId: correlationId, operation: httpOperation(route) }));
        }
      }
      send(status, { error: message, ...(status !== 500 && error.details && { details: error.details }),
        ...(status !== 500 && error.recordId && { recordId: error.recordId, field: error.field }) });
    }
  }
  // 用户阅读后切换业务页面时复用连接，不改变请求体、响应或流式办理的超时。
  server.keepAliveTimeout = 30_000;
  server.once('listening', () => watchEventLoop(server));
  const attemptExpiry = setInterval(() => pruneExpiredAttempts(attempts), attemptWindowMs);
  attemptExpiry.unref();
  server.once('close', () => clearInterval(attemptExpiry));
  return { server, store, syncMemory: async options => {
    const personal = await personalMemory.sync(options);
    const shared = await sharedMemory.sync(options);
    if (shared.pending) fail(503, '还有组织共享记忆尚未同步，请稍后重试。');
    return { personal, shared: shared.changed };
  }, syncKnowledge: async (options = {}) => {
    if (!weknora) fail(503, '请先配置 WeKnora 服务');
    const ids = ordinaryKnowledgeSources(store.records()).filter(row => row.knowledgeLibrary).map(row => row.id);
    await weknora.sync(ids, options);
    await weknora.prune(retiredKnowledge);
    const status = await weknora.status(ids);
    return { records: ids.length, documents: status.ready + status.pending + status.failed, ...status };
  }, close: () => new Promise(resolveClose => server.close(() => { store.close(); resolveClose(); })) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const work = process.argv.includes('--work');
  const port = work ? Number(process.env.RD_NEXUS_PORT || 4188) : 4188;
  const bind = work && process.env.RD_NEXUS_BIND || '127.0.0.1';
  const publicOrigin = work ? process.env.RD_NEXUS_ORIGIN : undefined;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('RD_NEXUS_PORT 须填写 1 至 65535 的端口号');
  if (bind !== '127.0.0.1' && !publicOrigin) throw new Error('使用内网地址监听时，请在 RD_NEXUS_ORIGIN 填写用户访问的 HTTP 地址');
  const dataDirectory = resolve(root, process.env.RD_NEXUS_DATA_DIR || 'data');
  const skillHub = process.env.RD_NEXUS_SKILLHUB_URL && {
    url: process.env.RD_NEXUS_SKILLHUB_URL, namespace: process.env.RD_NEXUS_SKILLHUB_NAMESPACE,
    readToken: process.env.RD_NEXUS_SKILLHUB_READ_TOKEN,
    tokenKey: process.env.RD_NEXUS_SKILLHUB_TOKEN_KEY,
    sourceNamespace: process.env.RD_NEXUS_SKILLHUB_SOURCE_NAMESPACE, sourceToken: process.env.RD_NEXUS_SKILLHUB_SOURCE_TOKEN,
    reviewers: (process.env.RD_NEXUS_SKILL_REVIEWERS || '').split(',').map(id => id.trim().toLowerCase()).filter(Boolean),
    serviceAccounts: {
      maintainer: { username: process.env.RD_NEXUS_SKILLHUB_MAINTAINER_USER, password: process.env.RD_NEXUS_SKILLHUB_MAINTAINER_PASSWORD },
      reviewer: { username: process.env.RD_NEXUS_SKILLHUB_REVIEWER_USER, password: process.env.RD_NEXUS_SKILLHUB_REVIEWER_PASSWORD },
    },
  };
  const app = work
    ? createApp({ filename: resolve(dataDirectory, 'work.sqlite'), publicOrigin, deploymentHold: deploymentHoldPath(dataDirectory), skillHub,
      initialAdmin: { username: process.env.RD_CENTER_ADMIN_USERNAME, name: process.env.RD_CENTER_ADMIN_NAME } })
    : createApp({ seed: seedRecords, skillHub });
  app.server.listen(port, bind, () => console.log(`研发管理服务：${publicOrigin || `http://127.0.0.1:${port}`}`));
  app.server.on('error', error => { console.error(error.message); app.store.close(); process.exitCode = 1; });
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { if (!closing) { closing = true; app.close().then(() => { process.exitCode = 0; }); } });
}
