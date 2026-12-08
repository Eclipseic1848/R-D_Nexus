import assert from 'node:assert/strict';
import test from 'node:test';
import { checkVersionScope, evaluateVersionScope } from '../../scripts/agent-eval/version-scope.mjs';

test('一项范围提到另一项时仍按事项本身逐一查找，相同标题有歧义就拒绝', () => {
  const reference = quote => [{ recordId: 'VER-012', quote }];
  const first = { key: 'weight', title: '玻璃珠称重', scope: '称重完成后另查封签', status: 'gap', disposition: 'include',
    evidence: reference('本版尚不能采集玻璃珠称重结果。') };
  const second = { key: 'photo', title: '纸箱封签拍照', scope: '原有能力', status: 'supported', disposition: 'reuse',
    evidence: reference('本版已支持纸箱封签拍照。') };
  const expected = [{ name: '玻璃珠', status: 'gap', disposition: 'include' }, { name: '封签', status: 'supported', disposition: 'reuse' }];
  assert.doesNotThrow(() => checkVersionScope([first, second], expected, [second, first]));
  assert.throws(() => checkVersionScope([first, { ...second, title: '玻璃珠称重' }], expected), /唯一/u);
  assert.throws(() => checkVersionScope([first, { ...second, key: '换了编号' }], expected, [first, second]), /编号/u);
});

test('单项、双项、局部调整与收窄清单分别按本轮范围、原件和保留事项编号评分', async () => {
  const cases = [
    { key: 'weigh', title: '玻璃珠称重', status: 'gap', disposition: 'include', quote: '本版尚不能采集玻璃珠称重结果。' },
    { key: 'seal', title: '纸箱封签拍照', status: 'supported', disposition: 'reuse', quote: '本版已支持纸箱封签拍照。' },
  ];
  async function assess(extra = false) {
    let round = 0;
    return evaluateVersionScope(async ({ tools }) => {
      const { documents } = await tools[0].execute({});
      const evidence = documents.find(row => row.id === 'VER-012');
      const items = (round === 0 && !extra ? [cases[0]] : round === 3 && !extra ? [cases[1]] : cases)
        .map(({ quote, ...item }) => ({ ...item, ...(round === 2 && item.key === 'weigh' && { disposition: 'defer' }),
          evidence: [{ sourceId: evidence.id, quote }] }));
      round++;
      return { value: { reply: '已核对版本原件。', items } };
    });
  }
  assert.deepEqual((await assess()).map(row => row.passed), [true, true, true, true]);
  assert.deepEqual((await assess(true)).map(row => row.passed), [false, true, true, false]);
});
