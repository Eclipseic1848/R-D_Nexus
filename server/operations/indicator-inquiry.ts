import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';

type IndicatorRecord = {
  id: string;
  type: string;
  version: number;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
  createdAt?: string;
  data: Record<string, unknown>;
};

export type IndicatorReference = Pick<IndicatorRecord, 'id' | 'type' | 'version'> & { title: string };
export type IndicatorPeriod = IndicatorReference & { start: string; end: string };
export type IndicatorFacts = {
  metric: IndicatorReference & { formula: string; formulaVersion: string; population: string };
  scope: IndicatorReference;
  period: IndicatorPeriod;
  observation: IndicatorReference | null;
  value: number | null;
  unit: string;
  numerator: number | null;
  denominator: number | null;
  cutoff?: string;
  status: '已发布' | '待发布' | '本期尚未发布' | '待补数据' | '不适用' | '暂无观测';
  target: { goal: IndicatorReference; keyResult: IndicatorReference; value: number; delta: number | null } | null;
  previous: { observation: IndicatorReference; period: IndicatorPeriod; value: number; delta: number } | null;
  snapshot: IndicatorReference | null;
  sources: (IndicatorReference & { status?: string; needsReview?: boolean })[];
};

type Inquiry = {
  records: IndicatorRecord[];
  contextId?: string;
  metricId?: string;
  scopeId?: string;
  periodId?: string;
  comparisonPeriodId?: string;
  keyResultId?: string;
};

const contextTypes = ['Objective', 'BusinessGoal', 'KeyResult', 'MetricDefinition', 'MetricObservation'];
const ratioFormulas = new Set(['已验收完成任务数/项目任务总数', '通过用例数/计划用例数', '按时关单数/到期工单数']);
const testStatuses = new Map([['pass', '通过'], ['fail', '失败'], ['blocked', '阻塞'], ['notrun', '未执行']]);
const active = (record: IndicatorRecord) => !record.deleted && !record.archived;
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const ids = (value: unknown) => Array.isArray(value) ? value.map(text).filter(Boolean) : text(value) ? [text(value)] : [];
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const reference = ({ id, type, version, data }: IndicatorRecord): IndicatorReference => ({ id, type, version, title: text(data.nameZh) || id });
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };

function readJson(value: unknown) {
  if (typeof value === 'string' && value.trimStart().startsWith('{')) {
    try { return object(JSON.parse(value)); } catch { return {}; }
  }
  return {};
}

function periodOf(record: IndicatorRecord, data = record.data): IndicatorPeriod | null {
  const start = text(data.periodStart), stop = text(data.periodEnd);
  if (!validCalendarDate(start) || !validCalendarDate(stop) || start >= stop) return null;
  return { ...reference(record), title: text(data.nameZh) || reference(record).title,
    start, end: new Date(Date.parse(stop) - 86_400_000).toISOString().slice(0, 10) };
}

function choose<T extends { id: string }>(choices: T[], id: string | undefined, preferred: string | undefined, label: string) {
  const match = choices.find(record => record.id === (id || preferred));
  if (id && !match) return fail(422, `请选择当前范围内的${label}`);
  return match || (choices.length === 1 ? choices[0] : undefined);
}

function observationOrder(left: IndicatorRecord, right: IndicatorRecord) {
  const time = (record: IndicatorRecord) => Date.parse(text(record.data.recordedAt) || record.createdAt || '') || 0;
  return time(right) - time(left) || right.id.localeCompare(left.id);
}

type StateOf = (data: IndicatorRecord['data']) => string;
type FindRecord = (id: unknown) => IndicatorRecord | undefined;

function isPublished(record: IndicatorRecord, stateOf: StateOf) {
  return !!record.frozen && stateOf(record.data) === '已发布' && number(record.data.numericValue) != null;
}

function selectObservation(candidates: IndicatorRecord[], stateOf: StateOf, explicit?: IndicatorRecord) {
  const ordered = [...candidates].sort(observationOrder);
  const published = explicit && candidates.includes(explicit) && isPublished(explicit, stateOf)
    ? explicit : ordered.find(record => isPublished(record, stateOf));
  const selected = published
    || ordered.find(record => ['待复核', '待补数据'].includes(stateOf(record.data)))
    || ordered.find(record => !record.data.currentStatus || stateOf(record.data) === '草稿');
  const state = selected ? stateOf(selected.data) : '';
  const metadata = readJson(selected?.data.description);
  const zeroDenominator = selected && (selected.data.missingReason === 'NotApplicable'
    || selected.data.unitCode === 'ratio' && metadata.denominator === 0 && state === '待补数据');
  const status: IndicatorFacts['status'] = published ? '已发布'
    : zeroDenominator ? '不适用' : state === '待复核' ? '待发布' : state === '待补数据' ? '待补数据'
    : selected ? '本期尚未发布' : '暂无观测';
  return { published, selected, status, zeroDenominator };
}

function observationBasis(record: IndicatorRecord, get: FindRecord) {
  const metadata = readJson(record.data.description);
  const snapshots = ids(record.data.supportedBy).flatMap(id => {
    const source = get(id);
    if (source?.type !== 'DocumentVersion' || !source.frozen) return [];
    const payload = readJson(source.data.description);
    return Array.isArray(payload.sources) && text(payload.formulaVersion) && text(payload.formula) ? [{ source, payload }] : [];
  });
  const { source, payload } = snapshots.find(item => !metadata.formulaVersion || item.payload.formulaVersion === metadata.formulaVersion) || {};
  const inputs = Array.isArray(payload?.sources) ? payload.sources.map(object) : [];
  const cutoff = text(payload?.cutoff) || text(metadata.cutoff);
  return { metadata, source, payload, inputs, cutoff: Number.isFinite(Date.parse(cutoff)) ? shanghaiDate(cutoff) : '' };
}

export function monthlyIndicatorObservations(records: IndicatorRecord[], month: string) {
  const live = records.filter(active);
  const byId = new Map(live.map(record => [record.id, record]));
  const get = (id: unknown) => byId.get(text(id));
  const stateOf = (data: IndicatorRecord['data']) => text(get(ids(data.currentStatus)[0])?.data.nameZh);
  const monthStart = month + '-01';
  const nextMonth = new Date(monthStart);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const monthEnd = nextMonth.toISOString().slice(0, 10);
  const groups = new Map<string, IndicatorRecord[]>();
  for (const record of live) {
    if (record.type !== 'MetricObservation') continue;
    const metricId = ids(record.data.metricDefinition)[0], scopeId = ids(record.data.observes)[0], periodId = ids(record.data.inPeriod)[0];
    if ([metricId, scopeId, periodId].some(id => id && !get(id))) continue;
    const key = metricId && scopeId && periodId ? JSON.stringify([metricId, scopeId, periodId]) : record.id;
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  return [...groups.values()].flatMap(group => {
    const { selected, published, status } = selectObservation(group, stateOf);
    if (!selected) return [];
    const { data } = selected;
    const period = get(ids(data.inPeriod)[0]);
    const { metadata, source, payload, inputs, cutoff } = observationBasis(selected, get);
    if (period) {
      if (period.type !== 'TimePeriod') return [];
      const window = (payload && periodOf(period, object(payload.period))) || periodOf(period);
      if (!window || window.start < monthStart || window.end >= monthEnd) return [];
    } else {
      const recorded = text(data.recordedAt) || text(data.effectiveFrom);
      if (!Number.isFinite(Date.parse(recorded)) || !shanghaiDate(recorded).startsWith(month)) return [];
    }
    const metric = get(ids(data.metricDefinition)[0]), scope = get(ids(data.observes)[0]);
    const references = [selected, period, metric, scope, source,
      ...[...ids(data.aboutEntity), ...inputs.map(input => input.id)].map(get)].filter((item): item is IndicatorRecord => !!item);
    return [{ title: reference(metric || selected).title, scope: scope && reference(scope).title, period: period && reference(period).title,
      inquiryObservationId: metric?.type === 'MetricDefinition' && scope && period ? selected.id : null,
      status, cutoff: published ? cutoff : '',
      value: number(published?.data.numericValue), unit: text(data.unitCode), numerator: published ? number(metadata.numerator) : null,
      denominator: published && metadata.method !== '实际成本合计' ? number(metadata.denominator) : null, references }];
  });
}

function periodOrder(left: IndicatorPeriod, right: IndicatorPeriod) {
  return right.end.localeCompare(left.end) || right.start.localeCompare(left.start) || left.id.localeCompare(right.id);
}

export function indicatorInquiry({ records, contextId, metricId, scopeId, periodId, keyResultId, comparisonPeriodId }: Inquiry) {
  const live = records.filter(active);
  const byId = new Map(live.map(record => [record.id, record]));
  const get = (id: unknown) => byId.get(text(id));
  const stateOf = (data: Record<string, unknown>) => text(get(ids(data.currentStatus)[0])?.data.nameZh);
  const context = get(contextId);
  if (contextId && (!context || !contextTypes.includes(context.type))) fail(404, '请选择可查看的目标或指标');
  const observed = context?.type === 'MetricObservation' ? context : undefined;
  const focusedResult = context?.type === 'KeyResult' ? context : undefined;
  const goal = focusedResult ? get(focusedResult.data.keyResultOf)
    : context && ['Objective', 'BusinessGoal'].includes(context.type) ? context : undefined;
  const relatedResults = live.filter(record => record.type === 'KeyResult' && (!goal || record.data.keyResultOf === goal.id)
    && (!focusedResult || record.id === focusedResult.id));
  const targetScopes = (result: IndicatorRecord, objective: IndicatorRecord) => {
    const specific = ids(result.data.aboutEntity);
    return [result.id, objective.id, ...(specific.length ? specific : ids(objective.data.aboutEntity))];
  };
  const contexts = focusedResult ? new Set(goal ? targetScopes(focusedResult, goal) : [focusedResult.id, ...ids(focusedResult.data.aboutEntity)])
    : goal ? new Set([goal.id, ...ids(goal.data.aboutEntity), ...relatedResults.flatMap(result => targetScopes(result, goal))]) : null;
  const focusedMetric = context?.type === 'MetricDefinition' ? context.id : ids((observed || focusedResult)?.data.metricDefinition)[0];
  const metricChoices = live.filter(record => record.type === 'MetricDefinition'
    && (focusedMetric ? record.id === focusedMetric : !contexts || relatedResults.some(result => result.data.metricDefinition === record.id)
      || live.some(item => item.type === 'MetricObservation' && ids(item.data.metricDefinition)[0] === record.id && contexts.has(ids(item.data.observes)[0]))));
  const metric = choose(metricChoices, metricId, focusedMetric, '指标');
  const candidates = metric ? live.filter(record => record.type === 'MetricObservation' && ids(record.data.metricDefinition)[0] === metric.id
    && (!contexts || contexts.has(ids(record.data.observes)[0])) && (!observed || ids(record.data.observes)[0] === ids(observed.data.observes)[0])).sort(observationOrder) : [];
  const scopedIds = new Set(candidates.map(record => ids(record.data.observes)[0]));
  if (metric && contexts) {
    for (const id of contexts) if (id !== goal?.id && !relatedResults.some(result => result.id === id)) scopedIds.add(id);
  }
  const scopeChoices = [...scopedIds].flatMap(id => { const record = get(id); return record ? [record] : []; });
  const scope = choose(scopeChoices, scopeId, ids(observed?.data.observes)[0], '统计对象');
  const periods = scope ? live.flatMap(record => {
    const period = record.type === 'TimePeriod' ? periodOf(record) : null;
    return period ? [period] : [];
  }).sort(periodOrder) : [];
  const published = (record: IndicatorRecord) => isPublished(record, stateOf);
  const scopeObservations = candidates.filter(record => ids(record.data.observes)[0] === scope?.id);
  const latestPeriod = periods.find(period => scopeObservations.some(record => ids(record.data.inPeriod)[0] === period.id)) || periods[0];
  const period = choose(periods, periodId, ids(observed?.data.inPeriod)[0] || latestPeriod?.id, '统计期间');

  function basis(record: IndicatorRecord) {
    const { metadata, source, payload, inputs, cutoff } = observationBasis(record, get);
    const costInputs = new Set(inputs.map(input => {
      const data = object(input.data), tax = text(data.taxBasis), accounting = text(data.accountingBasis);
      return ['含税', '不含税'].includes(tax) && accounting ? JSON.stringify([tax, accounting]) : '';
    }));
    const formulaVersion = text(payload?.formulaVersion) || text(metadata.formulaVersion);
    const stillSameDefinition = (!formulaVersion || formulaVersion === text(metric?.data.versionLabel))
      && (!payload?.formula || text(payload.formula).replace(/\s/g, '') === text(metric?.data.formulaText).replace(/\s/g, ''))
      && (!payload?.population || text(payload.population) === text(metric?.data.populationDefinition));
    return { metadata, source, payload, inputs, cutoff, formulaVersion, stillSameDefinition,
      costBasis: costInputs.size === 1 ? [...costInputs][0] : '',
      formula: text(payload?.formula) || (stillSameDefinition ? text(metric?.data.formulaText) : ''),
      population: text(payload?.population) || (stillSameDefinition ? text(metric?.data.populationDefinition) : '') };
  }

  const inPeriod = scopeObservations.filter(record => ids(record.data.inPeriod)[0] === period?.id);
  const { published: actual, selected: latest, status, zeroDenominator } = selectObservation(inPeriod, stateOf, observed);
  const currentBasis = latest ? basis(latest) : null;
  const frozenPeriod = period && currentBasis?.payload ? periodOf(byId.get(period.id)!, object(currentBasis.payload.period)) || period : period;
  const numerator = number(currentBasis?.metadata.numerator), denominator = number(currentBasis?.metadata.denominator);
  const currentFormula = currentBasis?.formula ?? text(metric?.data.formulaText);
  const value = number(actual?.data.numericValue);
  const unit = text(latest?.data.unitCode) || (ratioFormulas.has(currentFormula.replace(/\s/g, '')) ? 'ratio' : '');

  const matchingResults = metric && scope && frozenPeriod ? relatedResults.flatMap(result => {
    const objective = get(result.data.keyResultOf), value = number(result.data.targetValue);
    if (objective?.type !== 'Objective' || value == null || result.data.metricDefinition !== metric.id
        || stateOf(objective.data) !== '已生效' || stateOf(result.data) !== '已生效' || !targetScopes(result, objective).includes(scope.id)) return [];
    const start = text(result.data.plannedStart) || text(objective.data.plannedStart);
    const end = text(result.data.plannedEnd) || text(objective.data.plannedEnd);
    return validCalendarDate(start) && validCalendarDate(end) && start <= frozenPeriod.start && frozenPeriod.end <= end
      ? [{ id: result.id, result, objective, value }] : [];
  }) : [];
  const selectedResult = choose(matchingResults, keyResultId, focusedResult?.id, '关键结果');
  let facts: IndicatorFacts | null = null;
  if (metric && scope && frozenPeriod) {
    const sourceVersion = currentBasis?.formulaVersion || '';
    const cost = currentBasis?.metadata.method === '实际成本合计';
    const previous = actual && value != null && sourceVersion && unit ? scopeObservations.filter(record => published(record) && record.data.unitCode === unit
      && (!comparisonPeriodId || ids(record.data.inPeriod)[0] === comparisonPeriodId))
      .flatMap(record => {
        const earlier = basis(record), earlierPeriod = get(ids(record.data.inPeriod)[0]);
        const earlierValue = number(record.data.numericValue);
        if (!earlierPeriod || earlierPeriod.type !== 'TimePeriod' || earlierValue == null || earlier.formulaVersion !== sourceVersion
            || earlier.formula !== currentBasis?.formula || earlier.population !== currentBasis?.population
            || cost && (!currentBasis?.costBasis || earlier.costBasis !== currentBasis.costBasis)) return [];
        const slot = (earlier.payload && periodOf(earlierPeriod, object(earlier.payload.period))) || periodOf(earlierPeriod);
        return slot && slot.end < frozenPeriod.start ? [{ observation: reference(record), period: slot, value: earlierValue, delta: value - earlierValue }] : [];
      }).sort((left, right) => periodOrder(left.period, right.period))[0] : null;
    const frozenSources = new Map(currentBasis?.inputs.map(source => [text(source.id), source]));
    const unresolved = new Set(ids(currentBasis?.payload?.unresolved));
    const sources = [...new Set([...ids(latest?.data.aboutEntity), ...frozenSources.keys()])].flatMap(id => {
      const linked = get(id);
      if (!linked) return [];
      const frozen = frozenSources.get(id), data = object(frozen?.data), ref = reference(linked);
      const savedStatus = text(frozen?.status);
      const status = testStatuses.get(savedStatus.toLowerCase()) || savedStatus || testStatuses.get(text(data.resultCode).toLowerCase()) || stateOf(data);
      return [{ ...ref, title: text(data.nameZh) || ref.title, version: number(frozen?.version) ?? ref.version,
        ...(status && { status }), ...(unresolved.has(id) && { needsReview: true }) }];
    });
    facts = {
      metric: { ...reference(metric), formula: currentFormula,
        formulaVersion: sourceVersion || text(metric.data.versionLabel), population: currentBasis?.population ?? text(metric.data.populationDefinition) },
      scope: reference(scope), period: frozenPeriod, observation: latest ? reference(latest) : null,
      value, unit, numerator: actual && !cost ? numerator : null, denominator: actual && !cost || zeroDenominator ? denominator : null, status,
      ...(actual && currentBasis?.cutoff ? { cutoff: currentBasis.cutoff } : {}),
      target: selectedResult ? { goal: reference(selectedResult.objective), keyResult: reference(selectedResult.result), value: selectedResult.value,
        delta: value != null && currentBasis?.stillSameDefinition ? value - selectedResult.value : null } : null,
      previous: previous || null, snapshot: currentBasis?.source ? reference(currentBasis.source) : null, sources,
    };
  }
  return {
    context: context ? reference(context) : null, metrics: metricChoices.map(reference), scopes: scopeChoices.map(reference), periods,
    keyResults: matchingResults.map(item => reference(item.result)),
    selected: { metricId: metric?.id || '', scopeId: scope?.id || '', periodId: period?.id || '', keyResultId: selectedResult?.id || '' }, facts,
  };
}

export type IndicatorInquiry = ReturnType<typeof indicatorInquiry>;

export function indicatorSourceDetails(facts: IndicatorFacts, id: string, records: IndicatorRecord[]) {
  const source = facts.sources.find(item => item.id === id);
  const record = source && records.find(item => item.id === id && active(item));
  if (!source || !record) return null;
  const snapshot = facts.snapshot && records.find(item => item.id === facts.snapshot!.id);
  const inputs = readJson(snapshot?.data.description).sources;
  const frozen = Array.isArray(inputs) && inputs.map(object).find(item => item.id === id);
  const data = frozen ? object(frozen.data) : record.data;
  const fields = [
    ['externalTicketCode', '工单号'], ['plannedEnd', '计划结束'], ['actualEnd', '实际结束'],
    ['reportedDate', '业务日期'], ['resultCode', '执行结果'], ['quantity', '数量'], ['unitCode', '单位'],
    ['amount', '金额'], ['currency', '币种'], ['taxBasis', '税口径'], ['accountingBasis', '核算口径'],
    ['description', '原文说明'], ['decisionReason', '办理意见'], ['acceptanceCriteria', '验收条件'],
  ];
  return { source, basis: frozen ? '统计快照中的原记录' : '当前可见的原记录', fields: Object.fromEntries(fields
    .filter(([key]) => typeof data[key] === 'number' || typeof data[key] === 'string' && data[key] !== '' && !text(data[key]).startsWith('{'))
    .map(([key, label]) => [label, typeof data[key] === 'string' ? text(data[key]).slice(0, 2000) : data[key]])) };
}
