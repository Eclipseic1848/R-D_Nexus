import { formatIndicatorValue } from '../../shared/operations/indicator-format.mjs';
import { assistantReply } from '../assistants/assistant.mjs';
import { indicatorInquiry } from './indicator-inquiry.ts';
import { indicatorInquiryRefs } from './indicator-answer.ts';

export const selectedBriefObservation = Symbol('经营简报观测');

export function readOperationsBrief(user, records, fields, canRead, asOf) {
  const reply = assistantReply({ user, records, capabilityId: 'ops.brief', message: '查看本月经营简报', canRead, asOf });
  const { overview, goals, rows } = reply.operationsBrief;
  if (!fields.observationId) return { 概况: overview, 目标: goals, 本月指标: rows, references: reply.references };
  if (!rows.some(row => row.observationId === fields.observationId)) {
    return { 说明: '请选择本月可查看的指标观测。', references: [] };
  }
  const visible = records.filter(record => !record.deleted && !record.archived && canRead(user, record, records));
  const { facts } = indicatorInquiry({ records: visible, contextId: fields.observationId });
  if (!facts) return { 说明: '该观测缺少可核对的指标、统计对象或期间。', references: [], [selectedBriefObservation]: fields.observationId };
  const reading = (value, delta = false) => value == null ? null : formatIndicatorValue(value, facts.unit, delta);
  const references = indicatorInquiryRefs(facts).map(({ id, type, title }) => ({ id, type, name: title }));
  return { 指标: facts.metric, 统计对象: facts.scope, 期间: facts.period, 状态: facts.status, 本期读数: reading(facts.value),
    截至: facts.cutoff || null, 分子: facts.numerator, 分母: facts.denominator, 观测: facts.observation, 快照: facts.snapshot,
    目标: facts.target && { 关键结果: facts.target.keyResult, 目标值: facts.target.value, 差额: reading(facts.target.delta, true) },
    最近可比期间: facts.previous && { 期间: facts.previous.period, 观测: facts.previous.observation,
      读数: reading(facts.previous.value), 差额: reading(facts.previous.delta, true) },
    原始依据: facts.sources, references };
}
