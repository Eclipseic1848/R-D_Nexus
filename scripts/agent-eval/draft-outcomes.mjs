import { verifiedCaseEvidence } from '../../shared/quality/test-design-coverage.ts';
import { comparableBusinessResult, compareBusinessResult, compareVersionResult } from './business-trace.mjs';

const list = value => Array.isArray(value) ? value : [];
const clean = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const add = (counts, key, n = 1) => { counts[key] = (counts[key] || 0) + n; };
const originalStatus = (proof, sources) => {
  if (sources.get(proof?.sourceId) === null) return 'Ambiguous';
  const original = clean(sources.get(proof?.sourceId)), quote = clean(proof?.quote);
  return !original ? 'WithoutOriginal' : quote.length >= 3 && original.includes(quote) ? 'Verified' : 'NotInOriginal';
};

export function planSources(turn) {
  const sources = new Map();
  const remember = (id, text) => {
    if (!id || !clean(text)) return;
    // 同一编号有两个内容时无法证明依据版本，后续重复读取也不能覆盖歧义。
    sources.set(id, sources.has(id) && clean(sources.get(id)) !== clean(text) ? null : text);
  };
  for (const row of list(turn.input.turns)) if (row?.role === 'user') remember(row.id, row.content);
  for (const { name, body } of turn.outputs) {
    if (!['read_requirement_source', 'read_project_source'].includes(name)) continue;
    for (const row of list(body?.documents)) remember(row?.id, row?.text);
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

function planOutcome(turn, stored, counts) {
  if (!Array.isArray(stored.plan.tasks) || !Array.isArray(stored.plan.milestones)) return 'finalEvidenceUnverifiable';
  const sources = planSources(turn);
  const recovered = new Map(list(stored.verifiedDocuments).map(doc => [doc.id, doc.text]));
  let missing = false;
  for (const kind of ['tasks', 'milestones']) {
    for (const item of list(stored.plan[kind])) {
      if (!Array.isArray(item.evidence)) { missing = true; add(counts, 'planEvidenceNotRecorded'); continue; }
      if (!item.evidence.length) {
        // 拆分建议和里程碑不强制引文。日期、人时、指派可能在确认时填写，缺引文需复核，不能断言由模型编造。
        const assigned = item.plannedStart || item.plannedEnd || item.ownerId || (item.hours != null && item.hours !== '');
        add(counts, assigned ? 'planItemsWithoutQuoteToReview' : 'planItemsWithoutQuoteAllowed');
        if (stored.confirmed) add(counts, 'planConfirmedItemsWithoutQuote');
        if (assigned) missing = true;
      }
      for (const proof of item.evidence) {
        const verdict = originalStatus(proof, sources);
        if (verdict === 'WithoutOriginal' && originalStatus(proof, recovered) === 'Verified') {
          add(counts, 'planQuotesRecovered');
          continue;
        }
        if (verdict !== 'Verified') {
          // 局部改稿会沿用旧条目，当前轮次没有原件或原件已换版时不据此判错。
          missing = true;
          add(counts, 'planFinalQuote' + verdict);
        }
      }
    }
  }
  return missing ? 'finalEvidenceUnverifiable' : 'finalContractPassed';
}

function designOutcome(input, value, stored, review, counts) {
  const { scenarios, revision } = input;
  const covered = new Set(), original = new Set();
  let invalid = 0;
  for (const item of stored.design.cases) {
    if (!['title', 'quote', 'steps', 'expected'].every(key => clean(item?.[key]))
      || !revision.acceptanceCriteria.includes(item.quote)) { invalid++; continue; }
    const verified = verifiedCaseEvidence(item.coverage, item.steps, item.expected, scenarios);
    for (const claim of verified) covered.add(claim.scenarioId);
    // 原稿的对应关系是复核线索，不等于留存稿已覆盖。复核回复不含完整原稿，不能按题名猜测。
    if (!review) {
      const same = row => ['title', 'quote', 'steps', 'expected'].every(key => row?.[key] === item[key]);
      const matches = list(value?.cases).filter(same);
      if (matches.length === 1 && stored.design.cases.filter(same).length === 1) {
        for (const claim of verifiedCaseEvidence(matches[0].coverage, item.steps, item.expected, scenarios))
          original.add(claim.scenarioId);
      }
    }
    if (!list(item.coverage).length) add(counts, 'testCasesWithoutOptionalCoverage');
    if (verified.length < list(item.coverage).length) add(counts, 'testClaimsWithoutAnchor', item.coverage.length - verified.length);
  }
  const unverified = scenarios.filter(scenario => !covered.has(scenario.id));
  const gaps = unverified.length;
  const originalOnly = unverified.filter(scenario => original.has(scenario.id)).length;
  if (originalOnly) add(counts, 'testScenariosAnchoredOnlyInOriginal', originalOnly);
  if (gaps > originalOnly) add(counts, 'testScenariosWithoutBothAnchors', gaps - originalOnly);
  const declared = new Set(stored.design.cases.flatMap(item => list(item.coverage).map(claim => claim?.scenarioId)));
  for (const { id } of unverified) add(counts, declared.has(id) ? 'testScenariosWithBrokenClaim' : 'testScenariosWithoutClaim');
  add(counts, 'testScenarios', scenarios.length);
  add(counts, 'testScenariosWithoutAnchor', gaps);
  add(counts, review ? 'testReviewScenariosWithoutAnchor' : 'testInitialScenariosWithoutAnchor', gaps);
  if (stored.confirmed) {
    add(counts, 'testConfirmedScenarios', scenarios.length);
    add(counts, 'testConfirmedScenariosWithoutAnchor', gaps);
  }
  if (review) add(counts, 'testReviewDrafts');
  else {
    // 原算法只比较同题名与引文下的声明差异。不能由差异推断发生过模型纠正调用。
    const comparison = {};
    compareTestDraft(input, value, stored, comparison);
    if (comparison.testRawClaimsCorrected) add(counts, 'testClaimsReanchored', comparison.testRawClaimsCorrected);
    if (comparison.testRawClaimsChangedAfterHandling)
      add(counts, 'testClaimsChangedAfterHandling', comparison.testRawClaimsChangedAfterHandling);
  }
  if (invalid || !stored.design.cases.length) return 'finalContractFailed';
  return gaps ? 'finalEvidenceUnverifiable' : 'finalContractPassed';
}

function sameTurn(type, { turn, review }, stored) {
  if (!stored) return false;
  if (type === 'project-planning' || type === 'product-version-planning') {
    if (!stored.userTurnId || list(turn.input.turns).findLast(row => row?.role === 'user')?.id !== stored.userTurnId) return false;
    return type === 'project-planning' ? !!stored.plan : Array.isArray(stored.items) && stored.items.length > 0;
  }
  if (type !== 'test-design') return comparableBusinessResult(type, turn, stored, review);
  const input = review ? turn.input.facts : turn.input;
  return !!stored.review === review && input?.revision?.id && input.revision.id === stored.design?.revision?.id
    && clean(input.revision.acceptanceCriteria) && input.revision.acceptanceCriteria === stored.design.revision.acceptanceCriteria
    && Array.isArray(input.scenarios) && Array.isArray(stored.design.cases);
}

// 逐个请求对齐。保留旧统计中的“候选未通过”含义，另列能否回查当轮草稿、其办理状态及终态契约。
export function compareTurnOutcomes(type, candidates, stored, counts) {
  const matched = candidates.filter(candidate => sameTurn(type, candidate, stored));
  for (const item of candidates) {
    const { turn, value, review, business } = item;
    const comparable = matched.length === 1 && matched[0] === item;
    if (business === 'failed') {
      add(counts, 'candidateRejected');
      add(counts, comparable ? 'candidateRejectedWithComparableFinal' : 'candidateRejectedWithoutComparableFinal');
    } else if (business === 'evidenceMissing') add(counts, 'candidateInputIncomplete');
    if (!comparable) { add(counts, 'withoutComparableFinal'); continue; }
    add(counts, 'comparableFinal');
    if (stored.transportRetries > 0) add(counts, 'transportRetries', stored.transportRetries);
    for (const state of ['confirmed', 'superseded', 'cancelled', 'pending', 'humanRevisionVerified'])
      if (stored[state]) add(counts, state);
    const verdict = type === 'project-planning' ? planOutcome(turn, stored, counts)
      : type === 'product-version-planning' ? compareVersionResult(turn, value, stored, counts)
      : type === 'test-design' ? designOutcome(review ? turn.input.facts : turn.input, value, stored, review, counts)
      : compareBusinessResult(type, turn, value, stored, review, business, counts);
    add(counts, verdict);
    if (stored.confirmed) add(counts, {
      finalContractPassed: 'confirmedContractPassed', finalContractFailed: 'confirmedContractFailed',
      finalEvidenceUnverifiable: 'confirmedEvidenceUnverifiable',
    }[verdict]);
    if (business === 'failed') add(counts, {
      finalContractPassed: 'candidateRejectedFinalContractPassed', finalContractFailed: 'candidateRejectedFinalContractFailed',
      finalEvidenceUnverifiable: 'candidateRejectedFinalUnverifiable',
    }[verdict]);
  }
}
