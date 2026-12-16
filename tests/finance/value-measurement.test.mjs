import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { validateAll } from '../../server/ontology/validate.mjs';
import { previewValueMeasurement, valueMeasurement } from '../../server/finance/value-measurement.ts';
import { runAction } from '../../server/workflows/workflows.mjs';
import { readFormEvidence } from '../../server/assistants/business-discussion.mjs';

function workspace() {
  const records = seedRecords();
  const user = { id: 'manager', name: '周经理', role: 'manager', personId: 'PERSON-ZHOU' };
  const scopeId = 'PRJ-A', contextId = 'VALUE-WORKSPACE';
  const add = (id, type, data) => records.push({ id, type, version: 1, archived: false, frozen: false,
    createdAt: '2026-11-11T00:00:00Z', updatedAt: '2026-11-11T00:00:00Z',
    data: { entityId: id, nameZh: id, ...data } });
  const rule = records.find(record => record.type === 'EvaluationRule');
  const period = records.find(record => record.type === 'TimePeriod');
  const version = records.find(record => record.type === 'ProductVersion');
  const baseRate = { priceFor: scopeId, scopeKey: '视觉联调每框', currency: 'CNY', unitCode: 'box', taxBasis: '不含税',
    effectiveFrom: '2026-11-01', effectiveTo: '2026-12-01' };
  period.data.periodStart = '2026-11-01';
  period.data.periodEnd = '2026-12-01';
  add('FEE-BASE', 'PriceRecord', { ...baseRate, unitPrice: 0.20, revisionId: 'R1' });
  add('FEE-USED', 'PriceRecord', { ...baseRate, unitPrice: 0.15, revisionId: 'R2' });
  add('USED-IN-PROJECT', 'VersionUsageRecord', { usageFor: scopeId, usedVersion: version.id, reportedDate: '2026-11-12' });
  add('VALUE-DATA', 'WorkLog', { workFor: 'TASK-031', workAssignee: 'PERSON-ZHOU', effortValue: 2, effortUnit: 'person-hour' });
  add(contextId, 'ValueCalculation', { calculationFor: scopeId, calculationRule: rule.id, inPeriod: period.id, currency: 'CNY',
    calculationInput: ['FEE-BASE', 'FEE-USED', 'VALUE-DATA'], baselinePrice: 'FEE-BASE', actualPrice: 'FEE-USED',
    scopeKey: baseRate.scopeKey, inputBindings: '待录入', calculationStatus: '待计算' });
  validateAll(records);
  return { records, user, scopeId, contextId, rule, period, version, add };
}

test('测算预览复用正式口径，保留历史单价并按实际版本使用确认归因', () => {
  const setup = workspace();
  let { records } = setup;
  const { user, scopeId, contextId, rule, period, version } = setup;
  const lookup = id => records.find(record => record.id === id);
  const args = () => ({ records, contextId, user, canRead: () => true, canWrite: () => true });
  const initial = valueMeasurement(args());
  assert.equal(initial.scope.id, scopeId);
  assert.equal(initial.rule.id, rule.id);
  assert.equal(initial.period.id, period.id);
  assert.equal(initial.usages[0].usedVersion.id, version.id);
  assert.ok(initial.inputs.some(record => record.id === 'VALUE-DATA'));
  assert.equal(initial.calculation, null);
  const input = { method: '价格差法', quantity: 10000, actualQuantity: 10000, quantityUnit: 'box', incrementalCost: 40,
    evidence: '人工抽检质量一致，核对相同工作量和增量费用。' };
  const beforePreview = structuredClone(records);
  const preview = previewValueMeasurement({ ...args(), actionId: 'value.calculate', input });
  const explanation = readFormEvidence('value.measure', args(), { previewInput: input });
  assert.deepEqual(explanation.evidence.preview, preview);
  for (const price of [explanation.evidence.baselinePrice, explanation.evidence.actualPrice]) {
    assert.equal(price.有效截止日, '2026-11-30');
    assert.ok(!Object.hasOwn(price, 'effectiveTo'));
  }
  assert.equal(explanation.evidence.period.期间截止日, '2026-11-30');
  assert.ok(!Object.hasOwn(explanation.evidence.period, 'end'));
  assert.ok(explanation.references.some(item => item.id === 'FEE-USED'));
  assert.deepEqual(records, beforePreview);
  assert.equal(preview.calculation.calculatedSaving, 460);
  assert.equal(preview.calculation.baselineRevision, 'R1');
  assert.ok(preview.basis.some(record => record.id === 'FEE-USED' && record.version === 1));
  assert.throws(() => previewValueMeasurement({ ...args(), actionId: 'value.calculate', input: { ...input, quantityUnit: 'frame' } }), /计量单位/);
  assert.throws(() => previewValueMeasurement({ ...args(), actionId: 'value.calculate', input: { ...input, actualQuantity: 8000 } }), /相同可比工作量/);
  const efficiency = previewValueMeasurement({ ...args(), actionId: 'value.calculate', input: { ...input, method: '效率换算法', actualQuantity: 8000 } });
  assert.equal(efficiency.calculation.calculatedSaving, 760);

  records = runAction(records, contextId, 'value.calculate', input, user).records;
  validateAll(records);
  const bindings = JSON.parse(lookup(contextId).data.inputBindings);
  lookup('FEE-USED').data.unitPrice = 0.25;
  lookup('FEE-USED').data.revisionId = 'R3';
  const saved = valueMeasurement(args());
  assert.equal(saved.calculation.actualUnitPrice, 0.15);
  assert.equal(saved.calculation.actualRevision, 'R2');
  const { baselineUnitPrice, actualUnitPrice, ...legacy } = bindings;
  lookup(contextId).data.inputBindings = JSON.stringify(legacy);
  assert.equal(valueMeasurement(args()).calculation.actualUnitPrice, 0.15);

  const confirm = { share: 0.8, usageId: 'USED-IN-PROJECT', reason: '现场已使用该版本，业务与核算确认计入八成。' };
  const confirmation = previewValueMeasurement({ ...args(), actionId: 'value.confirm', input: confirm });
  assert.deepEqual(confirmation.claim, { amount: 368, currency: 'CNY', share: 0.8 });
  assert.ok(confirmation.basis.some(record => record.id === 'USED-IN-PROJECT'));
  assert.equal(valueMeasurement(args()).claims.length, 0);
  records = runAction(records, contextId, 'value.confirm', confirm, user).records;
  validateAll(records);
  assert.equal(valueMeasurement(args()).claims[0].amount, 368);
  assert.deepEqual(valueMeasurement(args()).confirmedUsageIds, ['USED-IN-PROJECT']);
  assert.equal(valueMeasurement({ ...args(), canRead: (_, record) => record.id !== 'FEE-USED' }).calculation, null);
});

test('测算依据与保存快照不一致时保留原价可查，复算前不能确认', () => {
  const { records, contextId, user } = workspace();
  const input = { method: '价格差法', quantity: 10000, actualQuantity: 10000, quantityUnit: 'box',
    incrementalCost: 40, evidence: '按相同工作量复算' };
  const calculated = runAction(records, contextId, 'value.calculate', input, user).records;
  const source = calculated.find(record => record.id === contextId);
  const confirm = { share: 0.8, usageId: 'USED-IN-PROJECT', reason: '核对归因' };
  const legacy = JSON.parse(source.data.inputBindings);
  delete legacy.calculatedSaving;
  for (const changes of [{ currency: 'USD' }, { inPeriod: 'OTHER' }, { costCategory: '费用' },
    { calculationRule: 'OTHER' }, { actualPrice: 'FEE-BASE' }, { scopeKey: '另一范围' }, { inputBindings: JSON.stringify(legacy) }]) {
    const modified = calculated.map(row => row === source ? { ...row, data: { ...row.data, ...changes } } : row);
    const args = { records: modified, contextId, user, canRead: () => true, canWrite: () => true };
    const view = valueMeasurement(args);
    assert.equal(view.calculation.actualUnitPrice, 0.15);
    assert.equal(view.actions.find(action => action.id === 'value.confirm').enabled, false);
    assert.throws(() => previewValueMeasurement({ ...args, actionId: 'value.confirm', input: confirm }), /复算/);
    assert.throws(() => runAction(modified, contextId, 'value.confirm', confirm, user), /复算/);
  }
});

test('价值测算只在结果取分，正式归因的正负半分都远离零，历史确认记录保留原值', () => {
  for (const [baselinePrice, actualPrice, saving, attributed] of [
    [2.318, 0.308, 2.01, 1.01],
    [0.308, 2.318, -2.01, -1.01],
    [1.005, 0, 1.01, 0.51],
    [0, 1.005, -1.01, -0.51],
    [0.005, 0.004, 0, 0],
  ]) {
    const { records, user, contextId, add, scopeId, period } = workspace();
    const byId = id => records.find(record => record.id === id);
    const key = `${scopeId}:${byId(contextId).data.scopeKey}::${period.id}`;
    byId('FEE-BASE').data.unitPrice = baselinePrice;
    byId('FEE-USED').data.unitPrice = actualPrice;
    for (const [index, share] of [0.31, 0.19].entries()) {
      const id = `VALUE-NO-REWRITE-${index}`;
      add(id, 'ValueClaim', { valueAttributedTo: [scopeId], amount: 1, amountFor: scopeId, amountKind: '已确认研发价值', currency: 'CNY', attributionKey: key, attributionShare: share });
      byId(id).frozen = true;
    }
    const input = { method: '价格差法', quantity: 1, actualQuantity: 1, quantityUnit: 'box', incrementalCost: 0,
      evidence: '核对同一单位的基准和实际费率。' };
    const args = { records, contextId, user, canRead: () => true, canWrite: () => true };
    const calculated = previewValueMeasurement({ ...args, actionId: 'value.calculate', input });
    assert.equal(calculated.calculation.calculatedSaving, saving);
    const updated = runAction(records, contextId, 'value.calculate', input, user).records;
    const confirm = { share: 0.5, usageId: 'USED-IN-PROJECT', reason: '核对本次归因和已有确认比例。' };
    assert.throws(() => runAction(updated, contextId, 'value.confirm', { ...confirm, share: 0.5000000000000001 }, user), /超过100%/);
    const preview = previewValueMeasurement({ ...args, records: updated, actionId: 'value.confirm', input: confirm });
    assert.equal(preview.claim.amount, attributed);
    const confirmed = runAction(updated, contextId, 'value.confirm', confirm, user).records;
    validateAll(confirmed);
    const claim = confirmed.find(record => record.type === 'ValueClaim' && [record.data.valueCalculatedFrom].flat().includes(contextId));
    assert.equal(claim.data.amount, attributed);
    assert.equal(claim.frozen, true);
    const historical = confirmed.filter(record => record.id.startsWith('VALUE-NO-REWRITE-'));
    assert.deepEqual(historical, records.filter(record => record.id.startsWith('VALUE-NO-REWRITE-')));
  }
});
