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
