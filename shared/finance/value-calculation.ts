export const valueCalculationSources = [
  'calculationFor', 'calculationRule', 'inPeriod', 'baselinePrice', 'actualPrice', 'calculationInput', 'calculationChange',
];
export const valueCalculationReferences = [...valueCalculationSources, 'calculationUsage'];

// 由测算和归因动作写入，普通表单只维护测算依据。
export const valueCalculationOutputs = new Set([
  'inputBindings', 'calculationStatus', 'baselineCost', 'actualComparableCost',
  'incrementalCost', 'calculatedSaving', 'calculationUsage',
]);
