import test from 'node:test';
import assert from 'node:assert/strict';
import { isBuiltInSourceChannel, isRegisteredRecordSource, recordDataForImportComparison, registerRecordSources } from '../../server/records/provenance.ts';
import { validateAll } from '../../server/ontology/validate.mjs';
import { runAction } from '../../server/workflows/workflows.mjs';

const at = '2026-11-18T08:00:00Z';
const user = { id: 'li.yan', name: '李岩', role: 'manager', personId: 'PERSON-LI' };
const row = (type, id, data = {}) => ({ id, type, version: 1, archived: false, frozen: false, createdAt: at, updatedAt: at,
  data: { entityId: id, nameZh: id, isSynthetic: false, ...data } });
const get = (records, id) => records.find(record => record.id === id);

test('工作库按实际登记渠道保存来源，保留明确填报的源证据和后续编辑的登记收据', () => {
  const person = row('Person', user.personId, { nameZh: user.name });
  const initial = registerRecordSources([], [person], { user, action: 'workspace.initialize' });
  assert.deepEqual(validateAll(initial).warnings, []);
  const personalSource = get(initial, get(initial, person.id).data.sourcedFrom[0]);
  assert.equal(get(initial, personalSource.data.sourceOfRecord).data.sourceNamespace, 'rd-nexus/setup');

  const workbook = row('DataSource', 'SOURCE-WORKBOOK', { sourceNamespace: '研发登记台账' });
  const original = row('SourceRecord', 'SOURCE-ROW', { sourceOfRecord: workbook.id, sourceKey: '需求33' });
  const existing = registerRecordSources(initial, [...initial, workbook, original], { user, action: 'record.create' });
  const imported = row('Requirement', 'REQ-IMPORT', { sourcedFrom: [original.id] });
  const next = registerRecordSources(existing, [...existing, imported], { user, action: 'import', importFile: '研发需求清单.json' });
  const saved = get(next, imported.id);
  const [sourceId, receiptId] = saved.data.sourcedFrom;
  const receipt = get(next, receiptId);
  const channel = get(next, receipt.data.sourceOfRecord);
  assert.equal(sourceId, original.id);
  assert.equal(saved.data.isSynthetic, false);
  assert.equal(isRegisteredRecordSource(receipt), true);
  assert.equal(isBuiltInSourceChannel(channel), true);
  assert.equal(channel.data.sourceNamespace, 'rd-nexus/import');
  assert.equal(receipt.data.sourceFile, '研发需求清单.json');
  assert.equal(receipt.data.sourceKey, imported.id);
  assert.match(receipt.data.description, /李岩（li\.yan）/);
  const byId = new Map(next.map(item => [item.id, item]));
  assert.deepEqual(recordDataForImportComparison(imported.data, byId), recordDataForImportComparison(saved.data, byId));
  const edited = next.map(item => item.id === saved.id ? { ...item, data: { ...item.data, sourcedFrom: [sourceId] } } : item);
  const afterEdit = registerRecordSources(next, edited, { user, action: 'record.update' });
  assert.deepEqual(get(afterEdit, imported.id).data.sourcedFrom, [sourceId, receiptId]);
  assert.equal(afterEdit.length, next.length);
  validateAll(afterEdit);
});

test('自动登记来源不替代需求修订批准所需的业务证据', () => {
  const requirement = row('Requirement', 'REQ-REVIEW');
  const revision = row('RequirementRevision', 'REV-REVIEW', { revisionOfRequirement: requirement.id, versionLabel: 'R1',
    acceptanceCriteria: '报表可以导出为 Excel' });
  const created = registerRecordSources([], [requirement, revision], { user, action: 'record.create' });
  validateAll(created);
  const source = get(created, revision.id).data.sourcedFrom[0];
  get(created, revision.id).data.supportedBy = [source];
  assert.throws(() => runAction(created, revision.id, 'requirement.approve', { reason: '核对可交付' }, user), /请先补充需求来源或评审证据/);
});
