import { validCalendarDate } from './time.mjs';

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
  status: '已发布' | '待发布' | '不适用' | '暂无观测';
  target: { goal: IndicatorReference; keyResult: IndicatorReference; value: number; delta: number | null } | null;
  previous: { observation: IndicatorReference; period: IndicatorPeriod; value: number; delta: number } | null;
  snapshot: IndicatorReference | null;
  sources: (IndicatorReference & { status?: string })[];
};

type Inquiry = {
  records: IndicatorRecord[];
  contextId?: string;
  metricId?: string;
  scopeId?: string;
  periodId?: string;
  keyResultId?: string;
};

const contextTypes = ['Objective', 'BusinessGoal', 'KeyResult', 'MetricDefinition', 'MetricObservation'];
const ratioFormulas = new Set(['已验收完成任务数/项目任务总数', '通过用例数/计划用例数']);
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

function periodOrder(left: IndicatorPeriod, right: IndicatorPeriod) {
  return right.end.localeCompare(left.end) || right.start.localeCompare(left.start) || left.id.localeCompare(right.id);
}

export function indicatorInquiry({ records, contextId, metricId, scopeId, periodId, keyResultId }: Inquiry) {
  const live = records.filter(active);
  const byId = new Map(live.map(record => [record.id, record]));
  const get = (id: unknown) => byId.get(text(id));
  const stateOf = (data: Record<string, unknown>) => text(get(data.currentStatus)?.data.nameZh);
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
  const focusedMetric = context?.type === 'MetricDefinition' ? context.id : text((observed || focusedResult)?.data.metricDefinition);
  const metricChoices = live.filter(record => record.type === 'MetricDefinition'
    && (focusedMetric ? record.id === focusedMetric : !contexts || relatedResults.some(result => result.data.metricDefinition === record.id)
      || live.some(item => item.type === 'MetricObservation' && item.data.metricDefinition === record.id && contexts.has(text(item.data.observes)))));
  const metric = choose(metricChoices, metricId, focusedMetric, '指标');
  const candidates = metric ? live.filter(record => record.type === 'MetricObservation' && record.data.metricDefinition === metric.id
    && (!contexts || contexts.has(text(record.data.observes))) && (!observed || record.data.observes === observed.data.observes)).sort(observationOrder) : [];
  const scopedIds = new Set(candidates.map(record => text(record.data.observes)));
  if (metric && contexts) {
    for (const id of contexts) if (id !== goal?.id && !relatedResults.some(result => result.id === id)) scopedIds.add(id);
  }
  const scopeChoices = [...scopedIds].flatMap(id => { const record = get(id); return record ? [record] : []; });
  const scope = choose(scopeChoices, scopeId, text(observed?.data.observes), '统计对象');
  const periods = scope ? live.flatMap(record => {
    const period = record.type === 'TimePeriod' ? periodOf(record) : null;
    return period ? [period] : [];
  }).sort(periodOrder) : [];
  const published = (record: IndicatorRecord) => !!record.frozen && stateOf(record.data) === '已发布' && number(record.data.numericValue) != null;
  const scopeObservations = candidates.filter(record => record.data.observes === scope?.id);
  const latestPeriod = periods.find(period => scopeObservations.some(record => record.data.inPeriod === period.id && published(record)))
    || periods.find(period => scopeObservations.some(record => record.data.inPeriod === period.id)) || periods[0];
  const period = choose(periods, periodId, text(observed?.data.inPeriod) || latestPeriod?.id, '统计期间');

  function basis(record: IndicatorRecord) {
    const metadata = readJson(record.data.description);
    const snapshots = ids(record.data.supportedBy).flatMap(id => {
      const source = get(id);
      if (source?.type !== 'DocumentVersion' || !source.frozen) return [];
      const payload = readJson(source.data.description);
      return Array.isArray(payload.sources) && text(payload.formulaVersion) && text(payload.formula) ? [{ source, payload }] : [];
    });
    const { source, payload } = snapshots.find(item => !metadata.formulaVersion || item.payload.formulaVersion === metadata.formulaVersion) || {};
    const inputs = Array.isArray(payload?.sources) ? payload.sources.map(object) : [];
    const costInputs = new Set(inputs.map(input => {
      const data = object(input.data), tax = text(data.taxBasis), accounting = text(data.accountingBasis);
      return ['含税', '不含税'].includes(tax) && accounting ? JSON.stringify([tax, accounting]) : '';
    }));
    const formulaVersion = text(payload?.formulaVersion) || text(metadata.formulaVersion);
    const stillSameDefinition = (!formulaVersion || formulaVersion === text(metric?.data.versionLabel))
      && (!payload?.formula || text(payload.formula).replace(/\s/g, '') === text(metric?.data.formulaText).replace(/\s/g, ''))
      && (!payload?.population || text(payload.population) === text(metric?.data.populationDefinition));
    return { metadata, source, payload, inputs, formulaVersion, stillSameDefinition,
      costBasis: costInputs.size === 1 ? [...costInputs][0] : '',
      formula: text(payload?.formula) || (stillSameDefinition ? text(metric?.data.formulaText) : ''),
      population: text(payload?.population) || (stillSameDefinition ? text(metric?.data.populationDefinition) : '') };
  }

  const inPeriod = scopeObservations.filter(record => record.data.inPeriod === period?.id);
  const actual = observed && inPeriod.includes(observed) && published(observed) ? observed : inPeriod.find(published);
  const latest = actual || inPeriod.find(record => ['待复核', '待补数据'].includes(stateOf(record.data)));
  const currentBasis = latest ? basis(latest) : null;
  const frozenPeriod = period && currentBasis?.payload ? periodOf(byId.get(period.id)!, object(currentBasis.payload.period)) || period : period;
  const numerator = number(currentBasis?.metadata.numerator), denominator = number(currentBasis?.metadata.denominator);
  const zeroDenominator = latest && (text(latest.data.missingReason) === 'NotApplicable'
    || latest.data.unitCode === 'ratio' && denominator === 0 && stateOf(latest.data) === '待补数据');
  const currentFormula = currentBasis?.formula ?? text(metric?.data.formulaText);
  const value = number(actual?.data.numericValue);
  const unit = text(latest?.data.unitCode) || (ratioFormulas.has(currentFormula.replace(/\s/g, '')) ? 'ratio' : '');
  const status = actual ? '已发布' : zeroDenominator ? '不适用' : latest && stateOf(latest.data) === '待复核' ? '待发布' : '暂无观测';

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
    const previous = actual && value != null && sourceVersion && unit ? scopeObservations.filter(record => published(record) && record.data.unitCode === unit)
      .flatMap(record => {
        const earlier = basis(record), earlierPeriod = get(record.data.inPeriod);
        const earlierValue = number(record.data.numericValue);
        if (!earlierPeriod || earlierPeriod.type !== 'TimePeriod' || earlierValue == null || earlier.formulaVersion !== sourceVersion
            || earlier.formula !== currentBasis?.formula || earlier.population !== currentBasis?.population
            || cost && (!currentBasis?.costBasis || earlier.costBasis !== currentBasis.costBasis)) return [];
        const slot = (earlier.payload && periodOf(earlierPeriod, object(earlier.payload.period))) || periodOf(earlierPeriod);
        return slot && slot.end < frozenPeriod.start ? [{ observation: reference(record), period: slot, value: earlierValue, delta: value - earlierValue }] : [];
      }).sort((left, right) => periodOrder(left.period, right.period))[0] : null;
    const frozenSources = new Map(currentBasis?.inputs.map(source => [text(source.id), source]));
    const sources = [...new Set([...ids(latest?.data.aboutEntity), ...frozenSources.keys()])].flatMap(id => {
      const linked = get(id);
      if (!linked) return [];
      const frozen = frozenSources.get(id), data = object(frozen?.data), ref = reference(linked);
      const savedStatus = text(frozen?.status);
      const status = testStatuses.get(savedStatus.toLowerCase()) || savedStatus || testStatuses.get(text(data.resultCode).toLowerCase()) || stateOf(data);
      return [{ ...ref, title: text(data.nameZh) || ref.title, version: number(frozen?.version) ?? ref.version, ...(status && { status }) }];
    });
    facts = {
      metric: { ...reference(metric), formula: currentFormula,
        formulaVersion: sourceVersion || text(metric.data.versionLabel), population: currentBasis?.population ?? text(metric.data.populationDefinition) },
      scope: reference(scope), period: frozenPeriod, observation: latest ? reference(latest) : null,
      value, unit, numerator: actual && !cost ? numerator : null, denominator: actual && !cost || zeroDenominator ? denominator : null, status,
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
