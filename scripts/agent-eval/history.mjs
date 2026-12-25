import { readStoredRecords } from '../../server/storage/store.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { assistantCapabilities, assistantReply } from '../../server/assistants/assistant.mjs';
import { formCapabilities, replayCapabilities, replayRecordedTurn } from '../../server/assistants/assistant-replay.mjs';
import { businessReplayCapabilities, checkBusinessReplay } from '../../server/assistants/business-replay.mjs';
import { assistantRunFingerprint } from '../../server/conversations/conversation-history.mjs';
import { applicationPreparation } from '../../server/applications/application-preparation.ts';
import { canRead, canWrite, digest } from '../../server/index.mjs';
import { shanghaiDate } from '../../shared/time/time.mjs';
import { projectWeeklyView } from '../../server/operations/weekly-review.ts';
import { summarizeHistoryCoverage } from './history-accounting.mjs';
import { storedFailureClass } from './model-audit.mjs';

const capabilities = new Set([...assistantCapabilities({ role: 'manager' }).map(row => row.id),
  'governance.note', 'governance.review', 'quote.note', 'application.note', 'project-weekly-review',
  'work-report.organize', 'procurement.prepare', 'value.measure']);
const kinds = new Set(['workflow', 'assistant-run', 'requirement-analysis', 'project-planning',
  'product-version-planning', 'indicator-inquiry', 'workbench', 'wence']);
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const hasText = value => typeof value === 'string' && !!value.trim();
const bump = (counts, key, by = 1) => { counts[key] = (counts[key] || 0) + by; };
const ms = start => Math.round((performance.now() - start) * 100) / 100;
const defaultDb = resolve('data/workspace.sqlite');

export function parseStoredThread(json) {
  try {
    const thread = JSON.parse(json);
    return isObject(thread) ? thread : null;
  } catch { return null; }
}

export function historyErrors(h) {
  const errors = [];
  if (summarizeHistoryCoverage(h).discrepancy) errors.push('历史回执与提问轮次不匹配，无法核清每一轮');
  if (h.malformed || h.unknown || h.storedContract.invalid || h.analysisEvidence.invalid || h.analysisEvidence.quoteNotInStoredSource
    || h.ruleReplay.invalidResult || h.ruleReplay.executionError || h.runFingerprint.mismatch
    || h.runFingerprint.invalidReceipt || h.runBasisReplay.executionError) errors.push('历史数据或业务契约校验失败');
  for (const [type, counts] of Object.entries(h.recordedReplay)) {
    if (counts.evidenceMissing) errors.push(`${type} 有 ${counts.evidenceMissing} 份已保存的回执缺少必要依据`);
    if (counts.contractMismatch) errors.push(`${type} 有 ${counts.contractMismatch} 份留存结果与本轮表单不符`);
    if (counts.storedResultChanged) errors.push(`${type} 有 ${counts.storedResultChanged} 轮答复与保存时的摘要不符`);
    if (counts.executionError) errors.push(`${type} 有 ${counts.executionError} 轮历史回执重算出错`);
  }
  for (const [type, counts] of Object.entries(h.businessReplay ?? {})) {
    if (counts.evidenceMissing || counts.storedResultChanged) errors.push(`${type} 有 ${(counts.evidenceMissing || 0)
      + (counts.storedResultChanged || 0)} 轮业务回执不完整或摘要不符`);
  }
  return errors;
}

function historicalCalls(db) {
  const calls = { succeeded: 0, failed: 0, unknown: 0, failureClasses: {} };
  const times = [];
  const rows = db.prepare(`SELECT result, substr(detail,1,instr(detail,' 毫秒')+2) AS timing,
    CASE WHEN result='失败' AND instr(detail,'，失败分类 ')>0 THEN substr(detail,instr(detail,'，失败分类 '),16) END AS classification
    FROM audit WHERE action='assistant.model.run'`);
  for (const row of rows.iterate()) {
    bump(calls, row.result === '成功' ? 'succeeded' : row.result === '失败' ? 'failed' : 'unknown');
    if (row.result === '失败') {
      bump(calls.failureClasses, storedFailureClass(row.classification) || '历史未分类');
    }
    const match = /^模型调用耗时 (\d+) 毫秒/u.exec(row.timing);
    if (match) times.push(Number(match[1]));
  }
  times.sort((a, b) => a - b);
  const percentile = value => times.length ? times[Math.ceil(times.length * value) - 1] : null;
  return { ...calls, measured: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

function shape(thread, kind) {
  if (kind === 'assistant-run') {
    return { turns: 1, valid: isObject(thread.input) && isObject(thread.result)
      && Object.keys(thread.result).some(key => key !== 'replyMeta') };
  }
  if (kind === 'indicator-inquiry') {
    const turns = thread.response?.turns ?? (thread.response ? [thread.response] : []);
    return { turns: Array.isArray(turns) ? turns.length : 0, valid: Array.isArray(turns) && turns.length > 0
      && turns.every(turn => hasText(turn?.question) && hasText(turn?.answer)) };
  }
  const messages = thread.messages;
  if (!Array.isArray(messages)) return { turns: 0, valid: false };
  const users = messages.filter(row => row?.role === 'user');
  const answers = messages.filter(row => row?.role === 'assistant');
  const answered = answers.length > 0;
  const valid = users.length > 0 && messages.every(row => row && (row.role === 'user'
    ? hasText(row.content || row.message) || (Array.isArray(row.materialIds) && row.materialIds.length > 0)
    : row.role === 'assistant' && hasText(row.content || row.message)));
  // 反馈转入需求分析时会先保存原话，尚未发起生成的会话单列。
  if (!answered && valid && kind === 'requirement-analysis' && Array.isArray(thread.feedbackIds)
    && thread.feedbackIds.length && thread.feedbackIds.every(hasText)) {
    return { turns: users.length, pending: true };
  }
  let structured = true;
  if (kind === 'requirement-analysis') structured = Array.isArray(thread.analysis?.requirements)
    && thread.analysis.requirements.every(item => hasText(item?.title) && hasText(item?.id) && Array.isArray(item.evidence ?? []))
    && Array.isArray(thread.materials ?? []) && (thread.materials ?? []).every(material => isObject(material)
      && Array.isArray(material.excerpts) && material.excerpts.every(isObject));
  if (kind === 'project-planning') structured = Array.isArray(thread.plan?.tasks) && Array.isArray(thread.plan?.milestones)
    && [...thread.plan.tasks, ...thread.plan.milestones].every(item => hasText(item?.key) && hasText(item?.title));
  if (kind === 'product-version-planning') structured = Array.isArray(thread.items) && thread.items.length > 0
    && thread.items.every(item => hasText(item?.key) && hasText(item?.title));
  return { turns: users.length, valid: !!(valid && answered && structured) };
}

function checkAnalysisEvidence(thread, counts, linkedSource) {
  const sources = new Map(thread.messages.filter(turn => turn.role === 'user').map(turn => [turn.id, turn.content]));
  for (const material of thread.materials || []) {
    for (const excerpt of material.excerpts || []) sources.set(excerpt.id, excerpt.text);
  }
  const normalize = value => value.replace(/\s+/gu, ' ').trim();
  for (const item of thread.analysis.requirements) {
    for (const evidence of item.evidence || []) {
      if (!hasText(evidence?.sourceId) || !hasText(evidence?.quote)) { bump(counts, 'invalid'); continue; }
      const text = sources.get(evidence.sourceId);
      if (typeof text === 'string') {
        bump(counts, normalize(text).includes(normalize(evidence.quote)) ? 'exactQuote' : 'quoteNotInStoredSource');
      } else {
        const linked = linkedSource(evidence.sourceId, thread.id);
        if (!linked) bump(counts, 'sourceUnavailable');
        else bump(counts, normalize(linked).includes(normalize(evidence.quote)) ? 'exactQuoteOnLinkedSource' : 'differentOnCurrentLinkedSource');
      }
    }
  }
}

// 旧会话没有生成时的来源快照。只说明哪些字段不同，不猜测当时改了哪条业务数据。
function compareLegacy(original, result) {
  if (!Array.isArray(original.references)) return 'noReferenceList';
  const textChanged = original.content !== result.content;
  if (isDeepStrictEqual(original.references, result.references)) return 'textOnly';
  const ids = entries => new Set(entries.map(entry => entry?.id));
  if (!isDeepStrictEqual(ids(original.references), ids(result.references)))
    return textChanged ? 'textAndSourceSet' : 'sourceSetOnly';
  return textChanged ? 'textAndReferenceDetails' : 'referenceDetailsOnly';
}

function replayQuery(thread, owner, records, read, counts, times, hash, rowid, executeRule, difference) {
  for (let i = 0; i < thread.messages.length; i++) {
    const question = thread.messages[i];
    if (question.role !== 'user') continue;
    const original = thread.messages[i+1];
    if (original && Object.hasOwn(original, 'replay')) continue;
    // 有 businessReadIds 的轮次走模型追问，首轮也可能有相同的 capabilityId。
    if (original?.role !== 'assistant' || original.businessReadIds || question.businessReadIds) {
      bump(counts, 'unavailableModelOrUnpaired'); continue;
    }
    if (thread.capabilityId === 'cost.period' && !original.costPeriod) {
      bump(counts, 'unavailableInputFields'); continue;
    }
    if (!owner) { bump(counts, 'unavailableOwner'); continue; }
    const start = performance.now();
    try {
      const args = { records, user: owner, capabilityId: thread.capabilityId,
        contextId: thread.contextId, message: question.content, fields: original.costPeriod || {}, canRead: read, canWrite };
      const result = executeRule(args);
      const matches = reply => reply.content === original.content && isDeepStrictEqual(reply.references, original.references);
      const references = result.references.map(item => item.id);
      const valid = hasText(result.content) && new Set(references).size === references.length
        && (!thread.contextId || references.includes(thread.contextId));
      if (valid) hash.update(JSON.stringify([thread.id ?? rowid, question.id ?? i, thread.capabilityId, result.content, result.references]) + '\n', 'utf8');
      if (!valid) bump(counts, 'invalidResult');
      else if (matches(result)) bump(counts, 'matched');
      else {
        const dated = ['ops.brief', 'application.deadlines'].includes(thread.capabilityId) && Number.isFinite(Date.parse(original.createdAt));
        const comparison = dated ? executeRule({ ...args, asOf: shanghaiDate(original.createdAt) }) : result;
        if (dated && matches(comparison)) bump(counts, 'matchedWithHistoricalDate');
        else {
          bump(counts, 'differentOnCurrentSnapshot');
          difference(i, thread.capabilityId, 'legacyMissingReceipt', compareLegacy(original, comparison));
        }
      }
    } catch (error) {
      bump(counts, [403, 404].includes(error.status) ? 'unavailableCurrentScope' : 'executionError');
    } finally { times.push(ms(start)); }
  }
}

function checkRunFingerprint(thread) {
  if (thread.fingerprint == null) return 'notRecorded';
  if (typeof thread.fingerprint !== 'string' || !/^[0-9a-f]{64}$/u.test(thread.fingerprint) || !Array.isArray(thread.sourceIds) || !thread.sourceIds.every(hasText)
    || !isObject(thread.input) || !isObject(thread.result) || (Array.isArray(thread.result.rows) && !thread.result.rows.every(isObject))) return 'invalidReceipt';
  // 回复时间、模型用量和评价在 saveThread 时追加，不属于生成时的业务结果。
  const result = { ...thread.result };
  delete result.replyMeta;
  return assistantRunFingerprint(thread.input, thread.sourceIds, result) === thread.fingerprint ? 'matched' : 'mismatch';
}

function replayRunBasis(thread, user, records, read) {
  if (!hasText(thread.input?.basisToken) || !hasText(thread.contextId)) return 'unavailableParameters';
  if (!user) return 'unavailableOwner';
  const args = { user, records, canRead: read, canWrite };
  try {
    let view;
    if (thread.capabilityId === 'application.note') view = applicationPreparation({ ...args, caseId: thread.contextId });
    else {
      // 周报在保存回执时把项目和当周起日写入 contextId。
      const scope = /^(.+):(\d{4}-\d{2}-\d{2})$/u.exec(thread.contextId);
      if (!scope) return 'unavailableParameters';
      view = projectWeeklyView({ ...args, projectId: scope[1], date: scope[2] });
    }
    return digest(view) === thread.input.basisToken ? 'matched' : 'differentOnCurrentSnapshot';
  } catch (error) { return [403, 404].includes(error.status) ? 'unavailableCurrentScope' : 'executionError'; }
}

export function evaluateHistory(filename = defaultDb, { seeded = resolve(filename) === defaultDb, executeRule = assistantReply } = {}) {
  const start = performance.now();
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
    // 旧历史库只有 JSON。带封存批次的库必须与业务接口使用同一套归档和签批读取规则。
    const loadRecords = () => tables.has('record_batch_archives') ? readStoredRecords(db)
      : db.prepare('SELECT json FROM records ORDER BY rowid').all().map(row => JSON.parse(row.json));
    if (!tables.has('assistant_threads')) throw new Error('指定库没有助手历史表');
    const report = { format: 'rd-agent-history-v1', rows: 0, deleted: 0, unknown: 0, malformed: 0,
      userTurnsOrRuns: 0, storedContract: { valid: 0, invalid: 0, pending: 0 }, byType: {}, ruleReplay: {}, unavailableTurns: {},
      analysisEvidence: {}, runFingerprint: {}, runBasisReplay: {}, modelCallAudit: tables.has('audit') ? historicalCalls(db) : null,
      recordedReplay: {}, queryDifferences: [], businessFailureAfterModel: {}, relatedRows: {} };
    if (tables.has('audit')) {
      const failures = db.prepare("SELECT subject, detail FROM audit WHERE action='assistant.business.result' AND result='失败'");
      for (const { subject, detail } of failures.iterate()) {
        if (!replayCapabilities.has(subject)) continue;
        const cause = /^(登录状态已变更|办理权限已变更|业务依据或会话已变更|业务依据校验未通过)(?:，|$)/u.exec(detail)?.[1] || '未分类';
        bump(report.businessFailureAfterModel[subject] ??= {}, cause);
      }
    }
    for (const name of ['analysis_learning', 'work_report_drafts']) {
      if (tables.has(name)) report.relatedRows[name] = db.prepare('SELECT count(*) AS n FROM ' + name).get().n;
    }
    const origin = tables.has('analysis_origins') && db.prepare('SELECT json FROM analysis_origins WHERE recordId=? AND threadId=?');
    const learned = tables.has('analysis_learning') && db.prepare("SELECT json FROM analysis_learning WHERE id=? AND status='published'");
    function linkedSource(id, threadId) {
      if (origin && id.startsWith('confirmed-')) {
        const row = origin.get(id.slice('confirmed-'.length), threadId);
        const assessment = row && JSON.parse(row.json).assessment;
        if (!assessment) return null;
        // 与需求分析输入的人工确认字段和单位一致，复核原文可跨字段。
        const labels = { title: '需求名称', scope: '确认范围', acceptanceCriteria: '验收条件', people: '人员估算',
          hours: '工时估算', cost: '成本估算', estimateBasis: '人工估算依据' };
        return Object.entries(labels).filter(([key]) => assessment[key]).map(([key, label]) => label + '：' + assessment[key]).join('\n');
      }
      if (learned && id.startsWith('knowledge-')) {
        const row = learned.get(id.slice('knowledge-'.length));
        const knowledge = row && JSON.parse(row.json).knowledge;
        if (knowledge) return knowledge.body + '\n适用范围：' + knowledge.scope;
      }
      return null;
    }
    const times = [];
    const outputHash = createHash('sha256');
    let records;
    const accounts = new Map(), access = new Map();
    function owner(username) {
      if (!accounts.has(username)) {
        const row = db.prepare('SELECT username AS id, name, role, personId, managementOrgId FROM users WHERE username=? AND active=1 AND (expiresAt IS NULL OR expiresAt>?)').get(username, Date.now());
        if (row && seeded) delete row.managementOrgId;
        accounts.set(username, row);
      }
      return accounts.get(username);
    }
    function read(user, record, all) {
      if (!access.has(user)) access.set(user, new Map());
      const decisions = access.get(user);
      if (!decisions.has(record.id)) decisions.set(record.id, canRead(user, record, all));
      return decisions.get(record.id);
    }
    for (const { rowid, username, json } of db.prepare('SELECT rowid,username,json FROM assistant_threads ORDER BY rowid').iterate()) {
      report.rows++;
      const thread = parseStoredThread(json);
      if (!thread) { report.malformed++; continue; }
      const kind = thread.kind ?? 'workflow';
      // 同一快照可按会话和提问位置回查，不把编号、姓名、原文或查询条件写入报告。
      const difference = (i, capabilityId, status, changed) => {
        report.queryDifferences.push({ turnKey: digest([thread.id ?? rowid, i]).slice(0, 24), capabilityId, status });
        if (changed) bump((report.legacyDifferences ??= {})[capabilityId] ??= {}, changed);
      };
      if (kind === 'deleted-thread') { report.deleted++; continue; }
      if (!kinds.has(kind)) { report.unknown++; continue; }
      const type = ['assistant-run', 'workflow'].includes(kind) ? kind + '/' + (capabilities.has(thread.capabilityId) ? thread.capabilityId : 'other') : kind;
      const group = report.byType[type] ??= { rows: 0, turns: 0, valid: 0, invalid: 0, pending: 0 };
      const { turns, valid, pending } = shape(thread, kind);
      const state = pending ? 'pending' : valid ? 'valid' : 'invalid';
      group.rows++; group.turns += turns; group[state]++; report.storedContract[state]++;
      report.userTurnsOrRuns += turns;
      if (kind === 'assistant-run') {
        const fingerprint = checkRunFingerprint(thread);
        bump(report.runFingerprint, fingerprint);
        bump(group.runFingerprint ??= {}, fingerprint);
        if (valid && ['application.note', 'project-weekly-review'].includes(thread.capabilityId)) {
          let basis = 'unavailableSnapshot';
          if (tables.has('records') && tables.has('users')) {
            records ??= loadRecords();
            basis = replayRunBasis(thread, owner(username), records, read);
          }
          bump(report.runBasisReplay, basis);
          bump(group.runBasisReplay ??= {}, basis);
        }
      }
      if (valid && kind === 'requirement-analysis') checkAnalysisEvidence(thread, report.analysisEvidence, linkedSource);
      const businessCapability = kind === 'workflow' ? thread.capabilityId : kind;
      if (businessReplayCapabilities.includes(businessCapability) && Array.isArray(thread.messages)) {
        const counts = (report.businessReplay ??= {})[businessCapability] ??= {};
        for (const reply of thread.messages.filter(message => message?.role === 'assistant')) {
          if (!Object.hasOwn(reply, 'businessReplay')) { bump(counts, 'legacyNoReceipt'); continue; }
          if (!tables.has('records') || !tables.has('users')) { bump(counts, 'snapshotUnavailable'); continue; }
          records ??= loadRecords();
          bump(counts, checkBusinessReplay({ capability: businessCapability, owner: owner(username), reply,
            records, canRead: read, digest }));
        }
      }
      if (kind === 'workflow' && Array.isArray(thread.messages)) {
        for (const [i, original] of thread.messages.entries()) {
          if (original?.role !== 'assistant') continue;
          const receipt = original.replay;
          if (Object.hasOwn(original, 'replay') && !replayCapabilities.has(receipt?.capabilityId)) {
            const group = replayCapabilities.has(thread.capabilityId) ? thread.capabilityId : 'other';
            bump(report.recordedReplay[group] ??= {}, 'evidenceMissing');
            difference(i - 1, group, 'evidenceMissing');
            continue;
          }
          const capability = receipt?.capabilityId ?? thread.capabilityId;
          if (!replayCapabilities.has(capability)) continue;
          if (!receipt && formCapabilities.has(capability)) continue;
          const counts = report.recordedReplay[capability] ??= {};
          if (!receipt) { bump(counts, 'legacyNoReceipt'); continue; }
          const prior = thread.messages[i - 1];
          records ??= loadRecords();
          const status = replayRecordedTurn({ receipt, original, question: prior?.role === 'user' ? prior : null,
            owner: owner(username), records, canRead: read, canWrite, digest, executeRule });
          bump(counts, status);
          if (!['reconstructed', 'basisReconstructed'].includes(status)) difference(i - 1, capability, status);
        }
      }
      if (valid && kind === 'workflow' && replayCapabilities.has(thread.capabilityId)) {
        if (formCapabilities.has(thread.capabilityId)) {
          // 旧表单没有保存原始参数，不能用草稿结果反推输入，也不能重复统计有回执的轮次。
          const missing = thread.messages.filter((m, i, all) => m.role === 'user' && !Object.hasOwn(all[i + 1] ?? {}, 'replay')).length;
          if (missing) bump(report.unavailableTurns, 'originalFormOrModeNotRetained', missing);
        } else {
          records ??= loadRecords();
          replayQuery(thread, owner(username), records, read, group.ruleReplay ??= {}, times, outputHash, rowid, executeRule, difference);
        }
      } else {
        const reason = pending ? 'notGenerated' : !valid ? 'invalidStoredShape' : 'businessTableLacksFullInputOrIndependentOracle';
        bump(report.unavailableTurns, reason, turns);
      }
    }
    for (const group of Object.values(report.byType)) {
      for (const [key, n] of Object.entries(group.ruleReplay || {})) bump(report.ruleReplay, key, n);
    }
    report.ruleOutputDigest = outputHash.digest('hex');
    report.ruleElapsedMs = Number(times.reduce((a, b) => a + b, 0).toFixed(2));
    report.elapsedMs = ms(start);
    return report;
  } finally { db.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { database: { type: 'string' }, out: { type: 'string' }, seeded: { type: 'boolean' } } });
  const filename = resolve(values.database || defaultDb);
  if (values.out && [filename, filename + '-shm', filename + '-wal', filename + '-journal'].includes(resolve(values.out))) {
    throw new Error('报告须选择独立的新 JSON 文件');
  }
  const report = evaluateHistory(filename, { seeded: values.seeded });
  const json = JSON.stringify(report, null, 2) + '\n';
  if (values.out) writeFileSync(values.out, json, { encoding: 'utf8', flag: 'wx' });
  process.stdout.write(json);
  const errors = historyErrors(report);
  if (errors.length) { process.stderr.write(errors.join('\n') + '\n'); process.exitCode = 1; }
}
