import { assistantReply } from './assistant.mjs';
import { readApplicationDeadlines } from '../applications/application-discussion.mjs';
import { catalog } from '../ontology/catalog.mjs';
import { readOperationsBrief, selectedBriefObservation } from '../operations/operations-brief-discussion.mjs';
import { validCalendarDate } from '../../shared/time/time.mjs';
import { projectTaskTitles } from '../../shared/projects/project-task-titles.mjs';

export const formCapabilities = new Set(['requirement.draft', 'project.tasks', 'daily.compose', 'contract.quote-diff']);
export const replayCapabilities = new Set(['ops.brief', 'cost.period', 'requirement.impact', 'application.deadlines', 'version.check', ...formCapabilities]);
const isFingerprint = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
const isFields = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function replayFields(capabilityId, fields, references = [], readResult) {
  if (capabilityId === 'contract.quote-diff') return fields.counterpartId ? { counterpartId: fields.counterpartId } : {};
  if (capabilityId === 'requirement.draft') return { nameZh: fields.nameZh?.trim(), acceptanceCriteria: fields.acceptanceCriteria.trim() };
  if (capabilityId === 'project.tasks') return fields.taskTitles ? { taskTitles: fields.taskTitles.trim() } : {};
  if (capabilityId === 'daily.compose') return { effortValue: Number(fields.effortValue), reportedDate: fields.reportedDate || undefined };
  if (capabilityId === 'cost.period') return { periodStart: fields.periodStart, periodEnd: fields.periodEnd };
  if (capabilityId === 'application.deadlines' && readResult && fields.caseId)
    return { caseId: references.some(ref => ref.id === fields.caseId) ? fields.caseId : true };
  if (capabilityId === 'ops.brief' && fields.observationId)
    return { observationId: readResult?.[selectedBriefObservation] ??
      (references.some(ref => ref.id === fields.observationId) ? fields.observationId : true) };
  return {};
}

export function readDiscussionBasis(args) {
  if (args.capabilityId === 'ops.brief') return readOperationsBrief(args.user, args.records, args.fields, args.canRead, args.asOf);
  if (args.capabilityId === 'application.deadlines')
    return readApplicationDeadlines(args.user, args.records, args.fields, args.canRead, args.canWrite, args.contextId, args.asOf);
  const { content, references, costLedger, versionRelease } = assistantReply({ ...args, includeCostLedger: true });
  if (versionRelease) return { content, references, versionRelease };
  return { content, references, ledger: costLedger };
}

function scope(user) {
  return [user.role, user.personId ?? null, user.managementOrgId ?? null];
}

function finalResult(reply) {
  const result = [reply.content, reply.references, reply.operationsBrief ?? null,
    reply.costPeriod ? replayFields('cost.period', reply.costPeriod) : null];
  // 版本检查同时展示结构化发布清单，旧类型继续使用原摘要格式。
  if (reply.versionRelease) result.push(reply.versionRelease);
  // 确认状态、落库编号和随机主键不参与复算，保留业务字段及顺序。
  if (reply.proposal) result.push(reply.proposal.operations?.map(({ kind, type, data }) => {
    const business = { ...data };
    delete business.entityId;
    return [kind, type, business];
  }));
  return result;
}

// 只绑定重算实际使用的条件和来源版本，不保留问题原文、表单扩展字段或业务快照。
function queryFingerprint({ capabilityId, contextId, businessDate, fields, reads, sources, input }, digest) {
  return digest({ capabilityId, contextId, businessDate, fields, reads, sources, input });
}

const sourceSet = (result, digest) => digest(result.references.map(ref => ref.id).sort());

function replaySources(args, sourceIds) {
  const ids = new Set([args.contextId, ...sourceIds].filter(Boolean));
  const sources = args.records.filter(record => ids.has(record.id));
  // 状态名称参与筛选，却不一定作为出处展示。仅核对引用原件的状态，不另查整库权限。
  if (args.capabilityId !== 'requirement.impact') {
    const statuses = new Set(sources.map(row => row.data?.currentStatus).filter(id => id && !ids.has(id)));
    for (const row of args.records) {
      if (!statuses.size) break;
      if (statuses.delete(row.id) && !row.archived && !row.deleted && args.canRead(args.user, row, args.records)) sources.push(row);
    }
  }
  return sources;
}

// 从提交的表单独立核对产出，避免同一生成器重复算错也算通过。
function matchesForm(receipt, original, message, owner) {
  const { capabilityId, fields, contextId } = receipt;
  if (capabilityId === 'contract.quote-diff') {
    const ids = new Set(original.references.map(ref => ref.id));
    return ids.has(contextId) && (!fields.counterpartId || ids.has(fields.counterpartId));
  }
  const rows = original.proposal?.operations.map(op => op.data) ?? [];
  if (!rows.length || rows.some(row => row.ownedBy !== owner.personId)) return false;
  if (capabilityId === 'project.tasks') {
    const titles = projectTaskTitles(fields.taskTitles || message);
    return titles.length === rows.length && rows.every((row, i) => row.nameZh === titles[i] && row.taskInProject === contextId);
  }
  const [row] = rows;
  if (rows.length !== 1 || row.description !== message) return false;
  if (capabilityId === 'requirement.draft') return row.acceptanceCriteria === fields.acceptanceCriteria
    && row.nameZh === (fields.nameZh || message.split(/\r?\n/u)[0].slice(0, 120)) && (row.aboutEntity?.[0] ?? null) === contextId;
  return row.workFor === contextId && row.workAssignee === owner.personId && row.effortValue === fields.effortValue
    && row.reportedDate === (fields.reportedDate || receipt.businessDate);
}

export function makeReplayReceipt({ args, reply, sourceIds, reads, runtime, digest }) {
  const sources = replaySources(args, [...sourceIds, ...(reply.proposal?.preconditions ?? []).map(row => row.id)]);
  const form = !reads && formCapabilities.has(args.capabilityId);
  const modelRunId = runtime?.framework === 'CoreMind' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(runtime.runId)
    ? runtime.runId : undefined;
  const receipt = {
    version: form ? 3 : 2, capabilityId: args.capabilityId, contextId: args.contextId || null, businessDate: args.asOf,
    ...(form && { input: digest(args.message.trim()) }),
    scope: digest(scope(args.user)), catalogVersion: catalog.version, finalState: 'completed',
    sources: sources.map(record => [record.id, record.version]),
    output: digest(finalResult(reply)),
    ...(reads ? { reads, modelRunId } : { fields: replayFields(args.capabilityId, args.fields || {}) }),
  };
  return { ...receipt, query: queryFingerprint(receipt, digest) };
}

export function replayRecordedTurn({ receipt, question, original, owner, records, canRead, canWrite, digest, executeRule = assistantReply }) {
  const form = receipt?.version === 3;
  const detailed = form || receipt?.version === 2;
  if ((!detailed && receipt?.version !== 1) || receipt.finalState !== 'completed' || !replayCapabilities.has(receipt.capabilityId)
    || !validCalendarDate(receipt.businessDate) || !receipt.catalogVersion || typeof receipt.catalogVersion !== 'string'
    || !isFingerprint(receipt.scope) || !isFingerprint(receipt.output) || !Array.isArray(receipt.sources)
    || receipt.sources.some(source => !Array.isArray(source) || typeof source[0] !== 'string' || !Number.isInteger(source[1]))
    || !question?.content || (receipt.reads === undefined ? !isFields(receipt.fields)
      : !Array.isArray(receipt.reads) || !receipt.reads.length
        || receipt.reads.some(read => !isFields(read?.fields) || !isFingerprint(read.fingerprint)
          || (detailed && !isFingerprint(read.sourceSet))))) return 'evidenceMissing';
  if (form !== (formCapabilities.has(receipt.capabilityId) && !receipt.reads)
    || (form && (typeof question.content !== 'string' || receipt.input !== digest(question.content.trim())))) return 'evidenceMissing';
  if (detailed && receipt.query !== queryFingerprint(receipt, digest)) return 'evidenceMissing';
  // 留存答复的完整性独立于当前岗位和业务来源，可先按写入时的摘要检查。
  if (form && (!Array.isArray(original.references) || (original.proposal && (!Array.isArray(original.proposal.operations)
    || original.proposal.operations.some(op => !isFields(op?.data)))))) return 'evidenceMissing';
  if (digest(finalResult(original)) !== receipt.output) return 'storedResultChanged';
  if (!owner) return 'permissionChanged';
  const byId = new Map(records.map(row => [row.id, row]));
  const sources = receipt.sources.map(([id]) => byId.get(id));
  if (receipt.scope !== digest(scope(owner)) || sources.some(row => row && !row.deleted && !row.archived && !canRead(owner, row, records)))
    return 'permissionChanged';
  if (sources.some(row => !row || row.deleted)) return detailed ? 'sourcesDeleted' : 'sourcesChanged';
  if (sources.some(row => row.archived)) return detailed ? 'sourcesArchived' : 'sourcesChanged';
  if (sources.some((row, i) => row.version !== receipt.sources[i][1])) return 'sourcesChanged';
  if (receipt.catalogVersion !== catalog.version) return 'catalogChanged';
  const args = { records, user: owner, capabilityId: receipt.capabilityId, contextId: receipt.contextId,
    message: question.content, asOf: receipt.businessDate, canRead, canWrite };
  try {
    if (receipt.reads) {
      let changed = false;
      for (const read of receipt.reads) {
        const result = readDiscussionBasis({ ...args, fields: read.fields });
        if (detailed && sourceSet(result, digest) !== read.sourceSet) return 'sourceSetChanged';
        if (digest(result) !== read.fingerprint) {
          if (!detailed) return 'basisChanged';
          changed = true;
        }
      }
      return changed ? 'basisChanged' : 'basisReconstructed';
    }
    if (form && !matchesForm(receipt, original, question.content.trim(), owner)) return 'contractMismatch';
    const result = executeRule({ ...args, fields: receipt.fields });
    if (digest(finalResult(result)) === receipt.output) return 'reconstructed';
    if (!detailed) return 'basisChanged';
    if (sourceSet(result, digest) !== sourceSet(original, digest)) return 'sourceSetChanged';
    // 版本受不可见的发布条件影响，申报汇总的展示出处有上限，不能凭相同出处推定全部输入相同。
    if (args.capabilityId === 'version.check' || (args.capabilityId === 'application.deadlines' && !args.contextId))
      return 'basisChanged';
    // 原先不可读或已归档的状态重新参与筛选时，展示的出处可能没有变化。
    const recordedIds = new Set(sources.map(row => row.id));
    if (replaySources(args, result.references.map(ref => ref.id)).some(row => !recordedIds.has(row.id))) return 'basisChanged';
    return 'calculationChanged';
  } catch (error) {
    if ([403, 404].includes(error.status)) return 'permissionChanged';
    if (error.status === 400) return 'basisChanged';
    return 'executionError';
  }
}
