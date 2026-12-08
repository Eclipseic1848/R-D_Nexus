import { assistantReply } from './assistant.mjs';
import { readApplicationDeadlines } from '../applications/application-discussion.mjs';
import { catalog } from '../ontology/catalog.mjs';
import { readOperationsBrief, selectedBriefObservation } from '../operations/operations-brief-discussion.mjs';
import { validCalendarDate } from '../../shared/time/time.mjs';

export const replayCapabilities = new Set(['ops.brief', 'cost.period', 'requirement.impact', 'application.deadlines', 'version.check']);
const isFingerprint = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
const isFields = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function replayFields(capabilityId, fields, references = [], readResult) {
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
  return result;
}

export function makeReplayReceipt({ args, reply, sourceIds, reads, runtime, digest }) {
  const ids = new Set([args.contextId, ...sourceIds].filter(Boolean));
  const modelRunId = runtime?.framework === 'CoreMind' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(runtime.runId)
    ? runtime.runId : undefined;
  return {
    version: 1, capabilityId: args.capabilityId, contextId: args.contextId || null, businessDate: args.asOf,
    scope: digest(scope(args.user)), catalogVersion: catalog.version, finalState: 'completed',
    sources: args.records.filter(record => ids.has(record.id)).map(record => [record.id, record.version]),
    output: digest(finalResult(reply)),
    ...(reads ? { reads, modelRunId } : { fields: replayFields(args.capabilityId, args.fields || {}) }),
  };
}

export function replayRecordedTurn({ receipt, question, original, owner, records, canRead, canWrite, digest, executeRule = assistantReply }) {
  if (receipt.version !== 1 || receipt.finalState !== 'completed' || !replayCapabilities.has(receipt.capabilityId)
    || !validCalendarDate(receipt.businessDate) || !receipt.catalogVersion || typeof receipt.catalogVersion !== 'string'
    || !isFingerprint(receipt.scope) || !isFingerprint(receipt.output) || !Array.isArray(receipt.sources)
    || receipt.sources.some(source => !Array.isArray(source) || typeof source[0] !== 'string' || !Number.isInteger(source[1]))
    || !question?.content || (receipt.reads === undefined ? !isFields(receipt.fields)
      : !Array.isArray(receipt.reads) || !receipt.reads.length
        || receipt.reads.some(read => !isFields(read?.fields) || !isFingerprint(read.fingerprint)))) return 'evidenceMissing';
  // 留存答复的完整性独立于当前岗位和业务来源，可先按写入时的摘要检查。
  if (digest(finalResult(original)) !== receipt.output) return 'storedResultChanged';
  if (!owner) return 'permissionChanged';
  const byId = new Map(records.map(row => [row.id, row]));
  const sources = receipt.sources.map(([id]) => byId.get(id));
  if (receipt.scope !== digest(scope(owner)) || sources.some(row => row && !row.deleted && !row.archived && !canRead(owner, row, records)))
    return 'permissionChanged';
  if (sources.some((row, i) => !row || row.deleted || row.archived || row.version !== receipt.sources[i][1]))
    return 'sourcesChanged';
  if (receipt.catalogVersion !== catalog.version) return 'catalogChanged';
  const args = { records, user: owner, capabilityId: receipt.capabilityId, contextId: receipt.contextId,
    message: question.content, asOf: receipt.businessDate, canRead, canWrite };
  try {
    if (receipt.reads)
      return receipt.reads.every(({ fields, fingerprint }) => digest(readDiscussionBasis({ ...args, fields })) === fingerprint)
        ? 'basisReconstructed' : 'basisChanged';
    return digest(finalResult(executeRule({ ...args, fields: receipt.fields }))) === receipt.output
      ? 'reconstructed' : 'basisChanged';
  } catch (error) {
    if ([403, 404].includes(error.status)) return 'permissionChanged';
    if (error.status === 400) return 'basisChanged';
    return 'executionError';
  }
}
