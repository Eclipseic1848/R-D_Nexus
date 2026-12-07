import { verifiedCaseEvidence } from '../../shared/quality/test-design-coverage.ts';

const list = value => Array.isArray(value) ? value : [];
const clean = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const add = (counts, key, n = 1) => { counts[key] = (counts[key] || 0) + n; };
const originalStatus = (proof, sources) => {
  const original = clean(sources.get(proof?.sourceId)), quote = clean(proof?.quote);
  return !original ? 'WithoutOriginal' : quote.length >= 3 && original.includes(quote) ? 'Verified' : 'NotInOriginal';
};

export function planSources(turn) {
  const sources = new Map(list(turn.input.turns).filter(row => row?.role === 'user' && row.id).map(row => [row.id, row.content]));
  for (const { name, body } of turn.outputs) {
    if (!['read_requirement_source', 'read_project_source'].includes(name)) continue;
    for (const row of list(body?.documents)) if (row?.id && clean(row.text)) sources.set(row.id, row.text);
  }
  return sources;
}

export function comparePlanDraft(turn, candidate, stored, counts) {
  const userTurnId = list(turn.input.turns).findLast(row => row?.role === 'user')?.id;
  if (!stored?.plan || !userTurnId || stored.userTurnId !== userTurnId) return add(counts, 'planDraftWithoutSameTurn');
  add(counts, 'planDraftCompared');
  if (stored.humanEdited) add(counts, 'planDraftHumanProcessed');
  const sources = planSources(turn);
  for (const kind of ['tasks', 'milestones']) {
    const remaining = list(stored.plan[kind]).map(item => ({ ...item, evidence: [...list(item.evidence)] }));
    for (const item of remaining) {
      add(counts, 'planFinalItems');
      if (!item.evidence.length) add(counts, 'planFinalItemsWithoutEvidence');
      for (const proof of item.evidence) add(counts, 'planFinalQuotes' + originalStatus(proof, sources));
    }
    for (const raw of list(candidate.plan?.[kind])) {
      const byKey = raw?.key ? remaining.filter(item => item.key === raw.key) : [];
      const matches = byKey.length ? byKey : remaining.filter(item => clean(item.title) === clean(raw?.title));
      for (const proof of list(raw?.evidence)) {
        const item = matches.length === 1 ? matches[0] : undefined;
        const i = item?.evidence.findIndex(other => other.sourceId === proof?.sourceId && clean(other.quote) === clean(proof?.quote)) ?? -1;
        if (i >= 0) item.evidence.splice(i, 1);
        const outcome = matches.length > 1 ? 'Ambiguous' : i < 0 ? 'Absent' : 'Retained';
        add(counts, 'planRawQuotes' + outcome);
        add(counts, 'planRaw' + originalStatus(proof, sources) + outcome);
      }
    }
    add(counts, 'planFinalQuotesAddedOrCarried', remaining.reduce((n, item) => n + item.evidence.length, 0));
  }
}

export function compareTestDraft(input, candidate, stored, counts) {
  const design = stored?.design;
  if (!input.revision?.id || design?.revision?.id !== input.revision.id ||
    !clean(input.revision.acceptanceCriteria) || input.revision.acceptanceCriteria !== design.revision.acceptanceCriteria ||
    !Array.isArray(input.scenarios) || !Array.isArray(design?.cases)) return add(counts, 'testDraftWithoutSameTurn');
  add(counts, 'testDraftCompared');
  if (stored.humanEdited) add(counts, 'testDraftHumanProcessed');
  const remaining = [], covered = new Set();
  for (const item of design.cases) {
    const validFields = ['title', 'steps', 'expected', 'quote'].every(key => clean(item[key])) && input.revision.acceptanceCriteria.includes(item.quote);
    add(counts, validFields ? 'testFinalCasesWithOriginalQuoteAndSteps' : 'testFinalCasesInvalid');
    const valid = validFields ? verifiedCaseEvidence(item.coverage, item.steps, item.expected, input.scenarios) : [];
    add(counts, 'testFinalClaimsVerified', valid.length);
    add(counts, 'testFinalClaimsUnverified', list(item.coverage).length - valid.length);
    for (const claim of valid) covered.add(claim.scenarioId);
    remaining.push({ item, valid });
  }
  add(counts, 'testFinalScenarios', input.scenarios.length);
  add(counts, 'testFinalScenariosWithEvidence', covered.size);
  if (input.scenarios.length) add(counts, covered.size === input.scenarios.length ? 'testDraftAllScenariosAnchored' : 'testDraftMissingScenarioEvidence');
  for (const raw of list(candidate.cases)) {
    const title = typeof raw?.title === 'string' ? raw.title.trim() : '';
    const quote = typeof raw?.quote === 'string' ? raw.quote.trim() : '';
    const matches = remaining.filter(({ item }) => item.title === title && item.quote === quote);
    for (const claim of list(raw?.coverage)) {
      if (matches.length !== 1) { add(counts, matches.length ? 'testRawClaimsAmbiguous' : 'testRawClaimsWithoutCase'); continue; }
      const { valid } = matches[0];
      const i = valid.findIndex(row => row.scenarioId === claim?.scenarioId &&
        row.step === claim.step && row.expected === claim.expected);
      if (i >= 0) { valid.splice(i, 1); add(counts, 'testRawClaimsRetained'); continue; }
      const sameScenario = valid.filter(row => row.scenarioId === claim?.scenarioId);
      if (sameScenario.length === 1 && list(raw.coverage).filter(row => row?.scenarioId === claim?.scenarioId).length === 1) {
        valid.splice(valid.indexOf(sameScenario[0]), 1);
        const previous = typeof raw.steps === 'string' && typeof raw.expected === 'string'
          && verifiedCaseEvidence([claim], raw.steps, raw.expected, input.scenarios).length > 0;
        add(counts, stored.humanEdited ? 'testRawClaimsChangedAfterHandling' : previous ? 'testRawValidClaimsChanged' : 'testRawClaimsCorrected');
      } else add(counts, 'testRawClaimsAbsent');
    }
  }
  add(counts, 'testFinalClaimsAdded', remaining.reduce((n, row) => n + row.valid.length, 0));
}
