const sum = counts => Object.values(counts).reduce((total, count) => total + count, 0);

export function summarizeHistoryCoverage(history) {
  const { userTurnsOrRuns: total, ruleReplay = {}, unavailableTurns = {}, recordedReplay = {} } = history;
  const matched = (ruleReplay.matched ?? 0) + (ruleReplay.matchedWithHistoricalDate ?? 0);
  const different = ruleReplay.differentOnCurrentSnapshot ?? 0;
  const directRule = { compared: matched + different, matched, different };

  // replayQuery 跳过带回执的答复。业务回执、单次办理指纹和依据核对都已包含在其他轮次中。
  const receiptCounts = {};
  for (const outcomes of Object.values(recordedReplay)) {
    for (const [status, count] of Object.entries(outcomes)) {
      if (status !== 'legacyNoReceipt') receiptCounts[status] = (receiptCounts[status] ?? 0) + count;
    }
  }
  const receipts = sum(receiptCounts);
  const remaining = total - sum(ruleReplay) - sum(unavailableTurns);
  const discrepancy = receipts - remaining;
  // 回执按答复统计。多出的答复无法从汇总反推对应提问，保留原计数和差额。
  const turns = remaining < 0 ? { byReceipt: 0, unclassified: total }
    : { ...ruleReplay, ...unavailableTurns, byReceipt: discrepancy > 0 ? 0 : receipts };
  if (remaining > turns.byReceipt) turns.unclassified = remaining - turns.byReceipt;
  // 仅解释已比较出的差异，不增加轮次。旧记录缺当时依据，不能归为计算错误。
  const attribution = { legacyMissingReceipt: different };
  for (const key of ['basisChanged', 'sourcesChanged', 'sourceSetChanged', 'sourcesDeleted', 'sourcesArchived',
    'permissionChanged', 'calculationChanged', 'evidenceMissing', 'storedResultChanged', 'catalogChanged', 'executionError'])
    attribution[key] = receiptCounts[key] ?? 0;
  return { total, turns, directRule, receiptCounts, attribution, discrepancy };
}
