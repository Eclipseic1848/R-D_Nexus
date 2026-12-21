import assert from 'node:assert/strict';
import test from 'node:test';
import { preserveQuantityTerms } from '../../server/requirements/quantity-fidelity.ts';

test('需求拆分沿用交付数量，保留同一条款中合格率的下限', () => {
  const source = '交付 500 条已标注的实体数据，合格率不低于 98%。';
  assert.equal(preserveQuantityTerms('验收：清点交付量 ≥ 500 条，合格率 ≥ 98%。', [source, source]),
    '验收：清点交付量 500 条，合格率 ≥ 98%。');
  assert.equal(preserveQuantityTerms('交付不少于 12 份报告，附图 48 张以上。', ['交付12份报告，附图48张。']),
    '交付12 份报告，附图 48 张。');
  assert.equal(preserveQuantityTerms('交付量 >= 1,200 条', ['交付 1200 条']), '交付量 1,200 条');
});

test('阈值、范围、多个对象的同一数值、原文未覆盖的单位均不推断', () => {
  const cases = [
    ['每批≥30条', ['每批30条起']],
    ['每批≤30条', ['每批20至30条']],
    ['交付≥30条', ['交付约30条']],
    ['交付≥30条', ['至少交付30条']],
    ['交付≥30条', ['交付1,030条']],
    ['交付≥30条', ['交付30份']],
    ['交付≥30条', ['交付130条，复核1.30条']],
    ['交付≥30条', ['交付30条', '另需抽检至少30条']],
    ['交付≥30条', ['交付30条合格数据和30条测试数据']],
    ['交付≥30条', []],
    ['预计需要≥30条', ['交付30条']],
    ['若少于30条则补齐', ['交付30条']],
    ['建议每批至少30条', ['交付30条']],
    ['处理能力≥30条/秒', ['交付30条']],
  ];
  for (const [text, quotes] of cases) assert.equal(preserveQuantityTerms(text, quotes), text);
});
