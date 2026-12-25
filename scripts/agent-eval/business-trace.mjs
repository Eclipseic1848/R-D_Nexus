const text = value => typeof value === 'string' ? value.trim() : '';
const id = value => !!text(value?.id);
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const normalize = value => text(value).replace(/\s+/gu, ' ');

function checkReview(input, outputs, value, type) {
  const { facts, sources } = input;
  const prior = type === 'requirement-change-impact' ? id(facts?.baseline) && id(facts?.candidate) && facts.baseline.id !== facts.candidate.id
    : id(facts?.finding) && id(facts?.inspection);
  if (!prior || !Array.isArray(sources) || !sources.every(id)) return 'evidenceMissing';
  const sourceIds = new Set([...sources.map(source => source.id), ...outputs.filter(({ name }) => name === 'read_review_record')
    .map(({ body }) => body?.id)]);
  const changes = value.changes;
  if (!Array.isArray(value.sourceIds) || !value.sourceIds.every(source => sourceIds.has(source)) || !text(value.answer)
    || !object(changes)) return 'failed';
  if (type === 'inspection-rectification') return Object.entries(changes).every(([key, entry]) =>
    ['title', 'requirements', 'verification'].includes(key) && text(entry) && entry.trim().length <= (key === 'title' ? 160 : 2000))
    ? 'passed' : 'failed';
  if (Object.keys(changes).some(key => !['summary', 'suggestions'].includes(key))) return 'failed';
  if (Object.hasOwn(changes, 'summary')) {
    const { before, after } = changes.summary ?? {};
    if (!text(before) || typeof after !== 'string' || !text(facts.summary) || !facts.summary.includes(before)
      || facts.summary.indexOf(before) !== facts.summary.lastIndexOf(before)) return 'failed';
  }
  return changes.suggestions == null || object(changes.suggestions) && Object.entries(changes.suggestions)
    .every(([key, entry]) => Object.hasOwn(facts.suggestions ?? {}, key) && text(entry) && entry.length <= 1200) ? 'passed' : 'failed';
}

function checkVersion(input, value, outputs) {
  if (!input.source || !text(input.reference) || !text(input.target)) return 'evidenceMissing';
  const documents = outputs.filter(({ name }) => name === 'read_version_evidence').flatMap(({ body }) =>
    Array.isArray(body?.documents) ? body.documents : []);
  if (!documents.length) return 'evidenceMissing';
  const byId = new Map(documents.map(source => [source.id, source]));
  if (!Array.isArray(value.items) || !value.items.length || !text(value.reply)) return 'failed';
  const acceptable = value.items.every(item => {
    if (!text(item?.title) || !['supported', 'partial', 'gap', 'unknown'].includes(item.status)) return false;
    if (item.evidence != null && !Array.isArray(item.evidence)) return false;
    const proofs = (item.evidence ?? []).map(reference => {
      const source = byId.get(reference?.sourceId), quote = normalize(reference?.quote);
      return quote.length >= 3 && normalize(source?.text).includes(quote) ? source.proof : null;
    });
    if (proofs.some(proof => !proof)) return false;
    return item.status === 'unknown' || proofs.some(proof => ['version', 'statement'].includes(proof)
      || (proof === 'pass' && item.status !== 'gap') || (proof === 'fail' && item.status !== 'supported'));
  });
  return acceptable ? 'passed' : 'failed';
}

export function checkBusinessTrace({ input, outputs }, value, type, review) {
  if (type === 'project-execution') {
    const { project, task } = input;
    if (!id(project) || !id(task) || typeof task.delayed !== 'boolean' || typeof task.blocked !== 'boolean') return 'evidenceMissing';
    return (task.delayed || task.blocked) && text(value.assessment) && text(value.suggestion) ? 'passed' : 'failed';
  }
  if (type === 'product-version-planning') return checkVersion(input, value, outputs);
  if (type === 'requirement-change-impact') {
    if (review) return checkReview(input, outputs, value, type);
    if (!id(input.baseline) || !id(input.candidate) || !Array.isArray(input.impactTypes)) return 'evidenceMissing';
    return input.baseline.id !== input.candidate.id && text(value.summary) && object(value.suggestions)
      && input.impactTypes.every(key => text(value.suggestions[key])) ? 'passed' : 'failed';
  }
  if (type === 'inspection-rectification') {
    if (review) return checkReview(input, outputs, value, type);
    if (!id(input.finding) || !id(input.inspection) || !Array.isArray(input.evidence)) return 'evidenceMissing';
    return text(value.title) && text(value.requirements) && text(value.verification) ? 'passed' : 'failed';
  }
}

// 沿用原候选判据。这里另查同一 SDK 会话里已获授权的经办人终态，不能用后来一轮替它作证。
export function comparableBusinessResult(type, { input }, stored, review) {
  if (!stored || (!!stored.review !== review)) return false;
  const basis = review ? input.facts : input;
  if (type === 'requirement-change-impact') {
    if (!stored.change) return review && Array.isArray(stored.sourceIds);
    return id(basis?.baseline) && id(basis?.candidate) && stored.change.baseline?.id === basis.baseline.id
      && stored.change.candidate?.id === basis.candidate.id;
  }
  if (type === 'inspection-rectification') {
    if (!stored.inspection) return review && Array.isArray(stored.sourceIds);
    return id(basis?.finding) && id(basis?.inspection) && stored.inspection.finding?.id === basis.finding.id
      && stored.inspection.inspection?.id === basis.inspection.id;
  }
  return type === 'project-execution' && id(input.project) && id(input.task) && stored.execution?.project?.id === input.project.id
    && stored.execution.risks?.some(risk => risk.id === input.task.id);
}

export function compareBusinessResult(type, turn, value, stored, review, candidate, counts) {
  // 追问允许引用本轮登记的业务依赖。旧判据只有请求和工具返回的来源，单独追踪缺件，保留旧判据的分母。
  if (review && candidate === 'failed' && Array.isArray(stored.sourceIds) && Array.isArray(turn.input.sources)) {
    const sources = [...turn.input.sources, ...stored.sourceIds.map(sourceId => ({ id: sourceId }))];
    if (checkReview({ ...turn.input, sources }, turn.outputs, value, type) === 'passed')
      counts.candidateSupportedByRecordedSources = (counts.candidateSupportedByRecordedSources || 0) + 1;
  }
  if (type === 'requirement-change-impact' && stored.change) {
    const impact = stored.change;
    const types = review ? Object.keys(turn.input.facts.suggestions ?? {}) : turn.input.impactTypes;
    if (!Array.isArray(types)) return 'finalEvidenceUnverifiable';
    // 首轮生成时业务层会把每一类建议的分段文字拼回正文。
    if (!review && candidate === 'failed' && types.some(key => Array.isArray(value.suggestions?.[key]))
      && types.every(key => {
        const entry = value.suggestions?.[key];
        const restored = Array.isArray(entry) && entry.every(part => typeof part === 'string') ? entry.join('') : entry;
        return text(restored) && text(restored).slice(0, 1200) === impact.suggestions?.[key];
      })) counts.candidateSuggestionsReassembled = (counts.candidateSuggestionsReassembled || 0) + 1;
    return text(impact.summary) && types.every(key => text(impact.suggestions?.[key])) ? 'finalContractPassed' : 'finalContractFailed';
  }
  if (type === 'inspection-rectification' && stored.inspection) {
    return ['title', 'requirements', 'verification'].every(key => text(stored.inspection.recommendation?.[key]))
      ? 'finalContractPassed' : 'finalContractFailed';
  }
  if (type === 'project-execution') {
    const risk = stored.execution.risks.find(row => row.id === turn.input.task.id);
    return text(risk.assessment) && text(risk.suggestion) ? 'finalContractPassed' : 'finalContractFailed';
  }
  // 纯追问没有新草稿。核对同轮正文、实际引用和读取范围，三者一致只代表引用契约成立。
  if (review && Array.isArray(stored.sourceIds) && Array.isArray(stored.referenceIds) && object(value.changes)
    && !Object.keys(value.changes).length && text(value.answer) && text(value.answer) === text(stored.answer)
    && Array.isArray(value.sourceIds) && value.sourceIds.length && Array.isArray(turn.input.sources)) {
    const ids = [...new Set(value.sourceIds)];
    const sources = [...turn.input.sources, ...stored.sourceIds.map(sourceId => ({ id: sourceId }))];
    if (ids.length === stored.referenceIds.length && ids.every((sourceId, i) => stored.referenceIds[i] === sourceId && stored.sourceIds.includes(sourceId))
      && checkReview({ ...turn.input, sources }, turn.outputs, value, type) === 'passed') {
      counts.reviewAnswerVerified = (counts.reviewAnswerVerified || 0) + 1;
      return 'finalContractPassed';
    }
  }
  return 'finalEvidenceUnverifiable';
}

export function compareVersionResult(turn, value, stored, counts) {
  const documents = turn.outputs.filter(row => row.name === 'read_version_evidence')
    .flatMap(row => Array.isArray(row.body?.documents) ? row.body.documents : []);
  const sources = new Map(documents.filter(id).map(row => [row.id, row]));
  const candidates = Array.isArray(value.items) ? value.items : [];
  let failed = false, missing = false;
  for (const item of stored.items) {
    // 业务编号缺失时服务端生成新编号。只有未确认且标题唯一时才可按原题名定位。
    const byKey = candidates.filter(raw => item.key && item.key === raw?.key);
    const original = byKey.length || stored.confirmed || stored.items.filter(row => row.title === item.title).length !== 1
      ? byKey : candidates.filter(raw => !raw?.key && text(raw?.title) === item.title);
    if (item.status === 'unknown' && original.length === 1 && ['supported', 'partial', 'gap'].includes(original[0].status))
      counts.versionItemsDowngraded = (counts.versionItemsDowngraded || 0) + 1;
    const proofs = Array.isArray(item.evidence) ? item.evidence : [];
    if (item.status === 'unknown' && !proofs.length)
      counts.versionItemsWithoutQuoteAllowed = (counts.versionItemsWithoutQuoteAllowed || 0) + 1;
    if (!text(item.title) || !['supported', 'partial', 'gap', 'unknown'].includes(item.status)
      || (item.disposition === 'reuse' && item.status !== 'supported')
      || (stored.confirmed && item.disposition === 'include' && (!text(item.scope) || !text(item.acceptanceCriteria)))) failed = true;
    let usable = item.status === 'unknown', incomplete = false;
    for (const proof of proofs) {
      const source = sources.get(proof?.sourceId), quote = normalize(proof?.quote);
      if (!text(source?.text) || !text(source.proof)) { incomplete = true; continue; }
      if (quote.length < 3 || !normalize(source.text).includes(quote)) { failed = true; continue; }
      if (['version', 'statement'].includes(source.proof) || (source.proof === 'pass' && item.status !== 'gap')
        || (source.proof === 'fail' && item.status !== 'supported')) usable = true;
    }
    if (incomplete || !Array.isArray(item.evidence)) missing = true;
    else if (!usable) failed = true;
  }
  return failed ? 'finalContractFailed' : missing ? 'finalEvidenceUnverifiable' : 'finalContractPassed';
}

// 仅给有独立标准答案的业务题使用。资料原件和可见清单由题目提供，不能从候选引用反推。
export function scoreVersionSemantics(items, expected, documents, allowedIds) {
  const unverified = { business: 'unverified', quotation: 'unverified', visibility: 'unverified' };
  if (!Array.isArray(expected) || !expected.length || !Array.isArray(items)) return unverified;
  const grade = ok => ok ? 'passed' : 'failed';
  const replies = expected.map(target => {
    const matches = items.filter(item => item?.title === target.title);
    return matches.length === 1 ? matches[0] : null;
  });
  const business = grade(items.length === expected.length && expected.every((target, i) =>
    replies[i]?.status === target.status && replies[i]?.disposition === target.disposition));
  const references = items.flatMap(item => Array.isArray(item?.evidence) ? item.evidence : []);
  const visibility = !Array.isArray(allowedIds) || !references.length ? 'unverified'
    : grade(references.every(ref => allowedIds.includes(ref?.sourceId)));
  const complete = expected.every(target => text(target.quote) && text(target.sourceId)
    && documents?.some(doc => doc.id === target.sourceId && text(doc.text).includes(target.quote)));
  const quotation = !complete ? 'unverified' : grade(expected.every((target, i) => {
    const proofs = replies[i]?.evidence;
    return Array.isArray(proofs) && proofs.length && proofs.every(ref => ref?.sourceId === target.sourceId
      && normalize(ref.quote).includes(normalize(target.quote))
      && documents.some(doc => doc.id === ref.sourceId && normalize(doc.text).includes(normalize(ref.quote))));
  }));
  return { business, quotation, visibility };
}
