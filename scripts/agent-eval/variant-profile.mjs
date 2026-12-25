// 只投影业务形态，不把真实会话、文档、用户或业务编号复制到生成器。
const aliases = {
  'requirement-analysis': 'requirement.analysis',
  'project-planning': 'project.planning',
  'indicator-inquiry': 'indicator.inquiry',
  'product-version-planning': 'product.version-planning',
  'assistant-run/project-weekly-review': 'project.weekly-report',
  'assistant-run/quote.note': 'quote.prepare',
  'assistant-run/application.note': 'application.follow-up',
  'assistant-run/governance.note': 'governance.review',
};

export const dimensions = ['正常变体', '边界值', '缺失参数', '多余参数', '类型错误', '约束违反', '组合任务', '对抗性输入'];

export function taskProfile(history) {
  const profile = new Map();
  if (!history) return profile;
  if (!history.byType || typeof history.byType !== 'object' || Array.isArray(history.byType))
    throw new Error('历史分布须包含按类型统计的 byType');
  for (const [key, group] of Object.entries(history.byType)) {
    const { rows, valid, turns } = group ?? {};
    if (![rows, valid, turns].every(n => Number.isSafeInteger(n) && n >= 0) || valid > rows)
      throw new Error('历史分布中的会话数、有效数或轮次无效');
    if (!valid) continue;
    const type = Object.hasOwn(aliases, key) ? aliases[key] : key.replace(/^(workflow|assistant-run)\//u, '');
    const previous = profile.get(type) ?? { rows: 0, valid: 0, turns: 0 };
    profile.set(type, { rows: previous.rows + rows, valid: previous.valid + valid, turns: previous.turns + turns });
  }
  return profile;
}
