// 只在评估变化时归档前一版。确认后的字段与当时的业务记录一同保留，附件继续按原会话鉴权。
export function versionsOf(thread) {
  const versions = thread.previousAssessments || [];
  if (!thread.analysis?.requirements?.length) return versions;
  return [...versions, {
    turn: thread.analysisTurn ?? 0, at: thread.messages.findLast(item => item.role === 'assistant' && !item.analysisRetained)?.createdAt || thread.assessmentAt || thread.updatedAt,
    analysis: thread.analysis, savedItems: thread.savedItems || {}, review: thread.review,
    materialIds: thread.assessmentMaterials || thread.materials.map(file => file.id),
  }];
}

export function assessmentChanges(thread, materials, turn, retained, at) {
  if (retained) return { assessmentAt: thread.assessmentAt || thread.updatedAt };
  return {
    previousAssessments: versionsOf(thread), analysisTurn: turn, assessmentAt: at,
    assessmentMaterials: materials.map(file => file.id),
  };
}

const numerals = '零一二三四五六七八九';
export function mentionedTurn(message) {
  const text = /第\s*([0-9]+|[零一二三四五六七八九十]+)\s*(?:轮|次)/u.exec(message)?.[1];
  if (!text) return;
  if (/^\d+$/u.test(text)) return Number(text);
  if (text.length === 1 && text !== '十') return numerals.indexOf(text);
  const [tens, ones] = text.split('十');
  return (tens ? numerals.indexOf(tens) : 1) * 10 + (ones ? numerals.indexOf(ones) : 0);
}

export const decisionLabels = {
  disabled: '已选择本轮不用技能', unavailable: '技能目录暂时不可用', empty: '没有适用的候选技能',
  unmatched: '候选技能与本轮目标不匹配', clarify: '需要先明确办理目标', invalid: '未能核实选用结果',
  manual: '按本轮手选', upload: '首次只上传资料，先拆分需求', auto: '根据本轮目标、材料和上文选用',
  export: '按已有评估生成文件', history: '查阅已有办理记录', report: '核对已有评估',
};

export function describeSelection(decision, loads) {
  const parts = [];
  if (Number.isInteger(decision?.count)) parts.push('候选 ' + decision.count + ' 项');
  if (decision?.partial) parts.push('部分技能目录暂时不可用');
  if (decision) parts.push(decisionLabels[decision.reason]);
  if (loads?.length) parts.push('已读取 ' + loads.map(item => item.name + ' ' + item.version).join('、'));
  else if (decision && loads) parts.push('未读取技能');
  if (!decision) parts.push('当时未记录选用原因' + (loads?.length ? '' : '和读取结果'));
  return parts.filter(Boolean).join('，');
}

export function skillHistory(messages, message) {
  if (!/(?:技能|skill|办理方法)/iu.test(message)
    || !/(?:用过|用了|使用|调用|选用|加载|读[取了]|采用|执行记录|哪些|哪个|哪项)/u.test(message)
    || !/(?:[？?]|是否|有没有|哪[些个项]|为什么|为啥|查看|列出|回顾|回查|执行记录|记录$)/u.test(message)
    || /请.*(?:分析|评估|拆分|匹配)|使用.{0,20}(?:重新|帮我)/u.test(message)) return;
  const answers = messages.filter(m => m.role === 'assistant');
  const turn = mentionedTurn(message) ?? (/上轮|上一轮|本轮|这轮|刚才|刚刚/u.test(message) ? answers.length : undefined);
  if (turn !== undefined && !answers[turn - 1]) return '这次会话中没有这一轮记录。';
  if (!answers.length) return '这次会话还没有已完成的办理记录。';
  return answers.flatMap((item, index) => turn !== undefined && index + 1 !== turn ? []
    : ['第 ' + (index + 1) + ' 轮，' + describeSelection(item.skillDecision, item.skillLoads) + '。']).join('\n\n');
}
