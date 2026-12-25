const differenceLabels = {
  legacyMissingReceipt: '旧记录缺回执，当前结果不同', basisChanged: '依据变化，原因待核对',
  sourcesChanged: '原件版本变化', sourceSetChanged: '查询返回的原件集合变化',
  sourcesDeleted: '原件已删除或不存在', sourcesArchived: '原件归档', permissionChanged: '经办人或权限变化',
  calculationChanged: '已留依据相同，规则重算不同', catalogChanged: '本体版本变化',
  evidenceMissing: '回执缺少必要依据', storedResultChanged: '已存结果摘要不符', executionError: '重算出错',
};

// 结果、原始候选和引用条目的计数单位不同。同一轮可能同时有重试和人工处理。
export function replaySummary(historyCoverage, outcomes, legacyDifferences) {
  const lines = [];
  const differences = Object.entries(historyCoverage?.attribution ?? {}).filter(([, count]) => count > 0);
  if (differences.length) {
    lines.push('', '## 查询差异', '', '下表解释已统计的差异，不另计轮次。脱敏定位见 JSON 中的 `history.queryDifferences`。', '',
      '| 复核结果 | 次数 |', '| --- | ---: |',
      ...differences.map(([key, count]) => `| ${differenceLabels[key] ?? key} | ${count} |`));
  }
  if (legacyDifferences) {
    const labels = { textOnly: '仅正文', sourceSetOnly: '仅来源集合', referenceDetailsOnly: '仅引用信息或顺序',
      textAndSourceSet: '正文和来源集合', textAndReferenceDetails: '正文和引用信息或顺序', noReferenceList: '原记录缺引用清单' };
    lines.push('', '### 缺回执的旧记录', '', '按原业务日复算适用的查询。下表只描述差异，缺少原快照时无法判断变化原因。', '',
      '| 任务 | 不同之处 | 轮次 |', '| --- | --- | ---: |');
    for (const [type, counts] of Object.entries(legacyDifferences))
      for (const [field, count] of Object.entries(counts)) lines.push('| ' + type + ' | ' + labels[field] + ' | ' + count + ' |');
  }
  const c = outcomes?.counts;
  if (c) {
    lines.push('', '## 模型候选与留存结果', '',
      `业务候选未通过 ${c.candidateRejected ?? 0} 次，可关联同轮留存结果 ${c.candidateRejectedWithComparableFinal ?? 0} 次，无法关联 ${c.candidateRejectedWithoutComparableFinal ?? 0} 次。关联后契约通过 ${c.candidateRejectedFinalContractPassed ?? 0} 次，失败 ${c.candidateRejectedFinalContractFailed ?? 0} 次，依据不足 ${c.candidateRejectedFinalUnverifiable ?? 0} 次。`,
      `格式重试后恢复 ${c.formatRetryRecovered ?? 0} 次，未恢复 ${c.formatRetryUnresolved ?? 0} 次。确认 ${c.confirmed ?? 0} 次，已替换 ${c.superseded ?? 0} 次，有回执证明的人工修改 ${c.humanRevisionVerified ?? 0} 次。上述状态可能重叠。`,
      `同轮可比的留存结果 ${c.comparableFinal ?? 0} 份，契约通过 ${c.finalContractPassed ?? 0} 份，失败 ${c.finalContractFailed ?? 0} 份，依据不足以核对 ${c.finalEvidenceUnverifiable ?? 0} 份。留存结果包含未确认和已替换的草稿。`,
      `已确认结果中，契约通过 ${c.confirmedContractPassed ?? 0} 份，失败 ${c.confirmedContractFailed ?? 0} 份，缺少可核对依据 ${c.confirmedEvidenceUnverifiable ?? 0} 份。`,
      `测试场景共出现 ${c.testScenarios ?? 0} 次，未定位到证据 ${c.testScenariosWithoutAnchor ?? 0} 次，其中初稿 ${c.testInitialScenariosWithoutAnchor ?? 0} 次，复核稿 ${c.testReviewScenariosWithoutAnchor ?? 0} 次。已确认稿的场景共出现 ${c.testConfirmedScenarios ?? 0} 次，未定位到证据 ${c.testConfirmedScenariosWithoutAnchor ?? 0} 次。`,
      `计划条目中允许无引文 ${c.planItemsWithoutQuoteAllowed ?? 0} 项，未附引文待核对 ${c.planItemsWithoutQuoteToReview ?? 0} 项。版本规划下调为待核实 ${c.versionItemsDowngraded ?? 0} 项。`,
      '按业务分组见 JSON 中的 `traces.outcomes.byType`。候选和终稿核查不能直接换算为语义正确率。');
    for (const [type, counts] of Object.entries(outcomes.reviewAudit ?? {})) {
      lines.push(`- ${type} 改稿校验审计成功 ${counts.succeeded ?? 0} 次，失败 ${counts.failed ?? 0} 次。缺少轮次标识，未关联到具体答复。`);
    }
  }
  return lines;
}
