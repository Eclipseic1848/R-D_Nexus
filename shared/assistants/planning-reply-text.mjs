const line = (label, value) => value || value === 0 ? `${label}：${value}` : '';
const lines = values => values.filter(Boolean).join('\n');
const paragraphs = values => values.filter(Boolean).join('\n\n');
const evidence = refs => (refs || []).map(ref =>
  lines([[ref.sourceName || ref.title, ref.locator].filter(Boolean).join(' · '), ref.quote])).join('\n');

export const assessmentLabels = {
  title: '需求名称', description: '需求内容', scope: '本次范围', acceptanceCriteria: '验收条件',
  capability: '已有能力', feasibility: '能否承接', people: '人员投入', hours: '预计工时',
  cost: '预计成本', missingInformation: '待确认事项', estimateBasis: '人工估算依据',
};

export function requirementReplyText(reply, analysis) {
  return paragraphs([reply, analysis?.summary, ...(analysis?.requirements || []).map(item => lines([
    ...Object.entries(assessmentLabels).map(([key, label]) => line(label, item[key])),
    line('判断依据', evidence(item.evidence)),
  ]))]);
}

export function projectPlanReplyText(reply, plan, people) {
  const tasks = plan?.tasks || [];
  const itemText = (item, task) => lines([
    line(task ? '任务' : '里程碑', item.title),
    line('说明与产出', item.description), line('完成标准', item.acceptanceCriteria),
    line('计划开始', task && item.plannedStart), line(task ? '计划完成' : '目标日期', item.plannedEnd),
    line('预计人时', task && item.hours), line('负责人', task && people.find(person => person.id === item.ownerId)?.title),
    line('建议岗位', task && item.ownerSuggestion),
    line('前置任务', task && tasks.filter(other => item.dependsOn?.includes(other.key)).map(other => other.title).join('、')),
    line('计划引用', evidence(item.evidence)),
  ]);
  return paragraphs([reply, plan?.summary, line('待确认', plan?.openQuestions?.join('\n')),
    ...tasks.map(item => itemText(item, true)), ...(plan?.milestones || []).map(item => itemText(item, false))]);
}

export const versionCoverage = { supported: '已支持', partial: '部分支持', gap: '存在缺口', unknown: '待核实' };
export const versionDispositions = { reuse: '沿用', include: '本版补齐', defer: '暂缓', verify: '待核实' };

export function versionPlanReplyText(reply, items) {
  return paragraphs([reply, ...(items || []).map(item => lines([
    line('范围事项', item.title), line('对照版本', versionCoverage[item.status]),
    line('本版安排', versionDispositions[item.disposition]), line('本版范围', item.scope),
    line('验收条件', item.acceptanceCriteria), line('依据', evidence(item.evidence)),
  ]))]);
}
