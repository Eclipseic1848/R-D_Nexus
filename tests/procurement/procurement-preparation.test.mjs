import test from 'node:test';
import assert from 'node:assert/strict';
import { procurementEvidence, procurementOptions } from '../../server/procurement/procurement-preparation.ts';
import { readFormEvidence } from '../../server/assistants/business-discussion.mjs';
import { shanghaiDate } from '../../shared/time/time.mjs';

const record = (id, type, data = {}, version = 1) => ({ id, type, version, data: { nameZh: id, ...data } });
const canRead = (user, row) => !row.data.restricted || row.data.ownedBy === user.personId;
const canWrite = (user, row) => row.data.ownedBy === user.personId;
const buyer = { role: 'member', personId: '采购经办人' };

test('采购资料可回查规格、库存口径和同标的有效询价，不把到货与库存合计', () => {
  const price = { priceFor: '感测板', priceSupplier: '供应方', unitCode: '块', currency: 'CNY', effectiveFrom: '2020-01-01', scopeKey: '感测板采购' };
  const inventory = { inventoryOf: '一批', inventoryAt: '仓位', unitCode: '块', reportedDate: '2026-06-01' };
  const records = [
    record('感测板', 'MaterialSpec', { modelText: 'S100', versionLabel: 'V2', supportedBy: ['规格原件'] }),
    record('激光器', 'Equipment'), record('规格原件', 'Document'), record('盘点表', 'Document'),
    record('一批', 'MaterialLot', { materialOfLot: '感测板' }), record('仓位', 'Place'),
    record('盘点', 'InventoryRecord', { ...inventory, quantity: 4, recordBasis: 'DeclaredSummary', supportedBy: ['盘点表'] }),
    record('收货', 'InventoryRecord', { ...inventory, quantity: 20, recordBasis: 'Actual', aboutEntity: ['旧采购行'] }),
    record('预测', 'InventoryRecord', { ...inventory, quantity: 40, recordBasis: 'Forecast' }),
    record('报价原件', 'Document'), record('供应方', 'Organization'),
    record('旧采购行', 'ProcurementLine'),
    record('旧价', 'PriceRecord', { ...price, unitPrice: 100 }),
    record('当天截止旧价', 'PriceRecord', { ...price, unitPrice: 111, effectiveTo: shanghaiDate() }),
    record('正式询价', 'PriceRecord', { ...price, unitPrice: 125, replacesPrice: '旧价', supportedBy: ['报价原件'] }),
    record('受限价', 'PriceRecord', { ...price, unitPrice: 1, restricted: true }),
    record('其他标的', 'PriceRecord', { ...price, priceFor: '激光器', unitPrice: 2 }),
  ];
  const data = procurementEvidence({ records, user: buyer, canRead, canWrite, itemId: '感测板' });
  assert.deepEqual([data.item.model, data.item.revision, data.item.evidence[0].id], ['S100', 'V2', '规格原件']);
  assert.deepEqual(new Map(data.inventory.map(row => [row.id, [row.quantity, row.basis]])),
    new Map([['盘点', [4, '库存快照']], ['收货', [20, '到货入库']]]));
  assert.equal(data.inventory.find(row => row.id === '盘点').evidence[0].id, '盘点表');
  assert.deepEqual(data.prices.filter(row => row.usable).map(row => [row.id, row.unitPrice, row.evidence[0].id]),
    [['正式询价', 125, '报价原件']]);
  assert.deepEqual(data.prices.map(row => row.id).sort(), ['当天截止旧价', '旧价', '正式询价'].sort());
  assert.deepEqual(data.conditions, []);
  const filesForRecord = id => [{ id: id + '附件', name: id + '.pdf' }];
  const report = readFormEvidence('procurement.prepare', { records, user: buyer, canRead, canWrite, filesForRecord, contextId: '感测板' }, {});
  assert.deepEqual(report.evidence.inventory, data.inventory);
  const expired = report.evidence.prices.find(row => row.id === '当天截止旧价');
  const yesterday = new Date(Date.parse(shanghaiDate()) - 86_400_000).toISOString().slice(0, 10);
  assert.equal(expired.有效期最后一天, yesterday);
  assert.equal(expired.availability, '已超过适用期限');
  assert.ok(!Object.hasOwn(expired, 'end'));
  assert.equal(report.evidence.prices.find(row => row.id === '旧价').availability, '已有替代修订');
  assert.deepEqual(report.evidence.prices.find(row => row.id === '正式询价').询价记录附件, ['正式询价.pdf']);
  assert.doesNotMatch(JSON.stringify(report), /受限价附件/u);
  assert.ok(report.references.some(item => item.id === '报价原件'));
  assert.ok(!report.references.some(item => item.id === '受限价'));
});

test('草稿保留原明细编号和来源，隐藏的采购资料不能被换成另一条来源', () => {
  const records = [
    record('采购', 'ProcurementOrder', { ownedBy: buyer.personId, description: '测试备料', aboutEntity: ['检验项目'] }, 2),
    record('检验项目', 'Project'), record('温度探头', 'MaterialSpec'),
    record('报价', 'PriceRecord', { priceFor: '温度探头', unitPrice: 30 }),
    record('采购行', 'ProcurementLine', { procurementLineOf: '采购', purchasesItem: '温度探头', quantity: 6,
      currency: 'CNY', unitCode: '支', unitPrice: 30, description: '保留校准接口', supportedBy: ['报价'] }, 3),
    record('已有收货', 'InventoryRecord', { inventoryOf: '探头批次', inventoryAt: '备件柜', quantity: 8, unitCode: '支',
      recordBasis: 'Actual', aboutEntity: ['采购行'] }),
    record('探头批次', 'MaterialLot', { materialOfLot: '温度探头' }), record('备件柜', 'Place'),
  ];
  const args = { records, user: buyer, canRead, canWrite, orderId: '采购' };
  const { draft } = procurementOptions(args);
  assert.equal(draft.projectId, '检验项目');
  assert.equal(draft.version, 2);
  assert.deepEqual(draft.lines[0], { id: '采购行', version: 3, itemId: '温度探头', title: '采购行', quantity: 6,
    unitCode: '支', currency: 'CNY', unitPrice: 30, priceId: '报价', note: '保留校准接口' });
  const data = procurementEvidence({ ...args, itemId: '温度探头' });
  assert.ok(data.conditions.includes('核对当前库存'));
  assert.ok(data.conditions.includes('补充有效询价、单位和币种'));
  assert.equal(data.prices[0].usable, false);
  assert.throws(() => procurementOptions({ ...args, user: { role: 'viewer' } }), { status: 403 });
  assert.throws(() => procurementOptions({ ...args, user: { ...buyer, personId: '其他经办人' } }), { status: 404 });
  assert.throws(() => procurementOptions({ ...args, canRead: (_, row) => row.id !== '采购行' }), { status: 403 });
});
