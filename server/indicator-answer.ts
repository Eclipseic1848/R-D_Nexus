import { runCoreMindJson } from './coremind-runtime.mjs';
import { formatIndicatorValue as valueText } from '../shared/indicator-format.mjs';
import type { IndicatorFacts } from './indicator-inquiry.ts';

const focuses = ['progress', 'comparison', 'basis', 'records', 'outside'];
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });
const difference = (delta: number, unit: string) => ['ratio', '%'].includes(unit)
  ? `${number.format(Math.abs(delta) * (unit === 'ratio' ? 100 : 1))} 个百分点` : valueText(Math.abs(delta), unit);

export function indicatorInquiryRefs(facts: IndicatorFacts) {
  return [facts.metric, facts.scope, facts.period, facts.observation, facts.snapshot, facts.target?.goal,
    facts.target?.keyResult, facts.previous?.observation, facts.previous?.period, ...facts.sources].flatMap(item => item ? [item.id] : []);
}

export async function answerIndicatorInquiry(question: string, facts: IndicatorFacts,
  { run = runCoreMindJson, dataRoot }: { run?: typeof runCoreMindJson; dataRoot?: string } = {}) {
  const { metric, scope, period, value, unit, numerator, denominator, status, target, previous, sources } = facts;
  const { value: plan } = await run({ assistantId: 'indicator-inquiry', sessionId: undefined,
    systemPrompt: `你是经营问数助手。阅读问题和已经核定的指标事实，选择回答重点。progress 表示当前值或整体进度，comparison 表示目标差异或上期对比，basis 表示统计定义或计算口径，records 表示构成指标的业务记录或异常原因，outside 表示必须查阅其他指标、对象或期间才能回答。只有问题所求数据完全不在提供范围内才选 outside。可选至多四个相关 sourceIds，问题询问差异原因时选当前事实中相关的业务记录。只输出 JSON 对象 {"focus":"上述选项之一","sourceIds":[]}。`,
    input: { 问题: question, 指标: { 名称: metric.title, 公式: metric.formula, 版本: metric.formulaVersion, 样本范围: metric.population },
      统计对象: scope.title, 统计期间: { 名称: period.title, 起始: period.start, 截至: period.end, 数据截至: facts.cutoff },
      当前结果: { 发布状态: status, 数值: value, 单位: unit, 分子: numerator, 分母: denominator },
      目标: target && { 名称: target.keyResult.title, 数值: target.value, 差额: target.delta },
      上期: previous && { 名称: previous.period.title, 起始: previous.period.start, 截至: previous.period.end, 数值: previous.value, 差额: previous.delta },
      业务记录: sources.slice(0, 40).map(({ id, title, status }) => ({ id, title, status })),
    },
  }, { dataRoot });
  const { focus, sourceIds } = plan;
  if (!focuses.includes(focus)) throw Object.assign(new Error('问数未完成，请重新查询'), { status: 502 });
  if (focus === 'outside') return '请切换到问题对应的指标、统计对象或期间，再查看回答。';

  const subject = `「${scope.title}」在「${period.title}」的${metric.title}`;
  if (status === '不适用') return `${subject}不适用。${denominator === 0 ? '本期统计样本数为 0。' : ''}`;
  if (status === '待发布') return `${subject}待复核发布，发布后可查看正式结果及差异。`;
  if (status === '本期尚未发布') return `${subject}尚未发布，可从本期观测查看草稿。`;
  if (status === '待补数据') return `${subject}待补数据，可从本期观测查看缺项。`;
  if (value == null) return `${subject}暂无观测。`;

  const amount = `${subject}为 ${valueText(value, unit)}。`;
  const basis = [metric.formula && `计算口径为「${metric.formula}」${metric.formulaVersion ? `（${metric.formulaVersion}）` : ''}。`,
    numerator != null && denominator != null && `本期分子 ${number.format(numerator)}，分母 ${number.format(denominator)}。`].filter(Boolean).join('');
  const comparison = [
    target && target.delta !== null && (target.delta === 0 ? `与目标值 ${valueText(target.value, unit)} 一致。`
      : `目标值为 ${valueText(target.value, unit)}，本期${target.delta < 0 ? '低于' : '高于'}目标 ${difference(target.delta, unit)}。`),
    previous && `对照「${previous.period.title}」的 ${valueText(previous.value, unit)}，${previous.delta === 0 ? '本期持平' : `本期${previous.delta < 0 ? '下降' : '上升'} ${difference(previous.delta, unit)}`}。`,
  ].filter(Boolean).join('');
  const highlights = Array.isArray(sourceIds) ? sources.filter(source => sourceIds.includes(source.id)).slice(0, 4) : [];
  const related = highlights.length ? `可核对${highlights.map(source => `「${source.title}」${source.status ? `（${source.status}）` : ''}`).join('、')}。` : '';
  const details = focus === 'basis' ? [basis, comparison, related] : focus === 'records' ? [related, comparison, basis] : [comparison, basis, related];
  return [amount, ...details].filter(Boolean).join('\n');
}
