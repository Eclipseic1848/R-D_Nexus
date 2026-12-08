import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { createProductVersionPlanningWorkspace } from '../../server/products/product-version-planning.mjs';
import { openStore } from '../../server/storage/store.mjs';

const weighing = '本版尚不能采集玻璃珠称重结果。';
const photo = '本版已支持纸箱封签拍照。';
const sourceText = [weighing, photo].join('\n');
const gap = { name: '玻璃珠', status: 'gap', disposition: 'include' };
const reuse = { name: '封签', status: 'supported', disposition: 'reuse' };
const referenceId = 'VER-012', targetId = 'VER-SCOPE-HOLDOUT';
const scenarios = [
  { id: '单项', message: '这轮请专看玻璃珠称重。查现版原件，缺少就放进候选版，清单限这一项。', expected: [gap] },
  { id: '双项', message: '请同时核对玻璃珠称重、纸箱封签拍照。缺口放进候选版，现有的沿用，列出这两项及版本出处。', expected: [gap, reuse] },
  { id: '仅改原项', message: '玻璃珠称重先暂缓，只改它的安排。原清单中的其他事项保持原安排。', expected: [{ ...gap, disposition: 'defer' }, reuse], previous: '双项' },
  { id: '收窄清单', message: '改看纸箱封签拍照这一项。这一版草稿只保留它和已发布原件，沿用现有能力。', expected: [reuse], previous: '仅改原项' },
];

export function checkVersionScope(items, expected, previous = []) {
  assert.equal(items.length, expected.length, '草稿事项数量不符');
  function findItem(rows, name) {
    const titles = rows.filter(item => item.title.includes(name));
    const matches = titles.length ? titles : rows.filter(item => item.scope.includes(name));
    assert.ok(matches.length <= 1, '不能唯一定位事项：' + name);
    return matches[0];
  }
  const used = new Set();
  for (const row of expected) {
    const item = findItem(items, row.name);
    assert.ok(item, '缺少本轮事项：' + row.name);
    assert.ok(!used.has(item.key), '多个预期对应同一事项：' + row.name);
    used.add(item.key);
    assert.deepEqual([item.status, item.disposition], [row.status, row.disposition]);
    assert.ok(item.evidence.some(ref => ref.recordId === referenceId && sourceText.includes(ref.quote)
      && ref.quote.includes(row.name)), '缺少对应的已发布版本原句：' + row.name);
    const original = findItem(previous, row.name);
    if (original) assert.equal(item.key, original.key, '已保留事项的编号改变');
  }
}

// 每轮从独立合成库开始；双项后的修订与收窄依次在同一草稿上办理。
export async function evaluateVersionScope(run) {
  const store = openStore(':memory:', seedRecords, randomBytes(20).toString('hex'));
  try {
    const byId = new Map(store.records().map(row => [row.id, row]));
    const reference = byId.get(referenceId);
    store.save([{ ...reference, data: { ...reference.data, description: sourceText, currentStatus: 'STATUS-RELEASED' } },
      { ...reference, id: targetId, data: { ...reference.data, entityId: targetId, nameZh: '耗材试制版', currentStatus: 'STATUS-DRAFT' } }]);
    const requirement = { id: 'REQ-017', title: '耗材核验', description: '办理玻璃珠称重、纸箱封签拍照两项验收。' };
    const workspace = createProductVersionPlanningWorkspace({ store, canRead: () => true, canWrite: () => true,
      digest: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
      requirementContext: () => ({ source: { requirement } }), run });
    const user = { id: 'manager', role: 'manager', personId: 'PERSON-MANAGER' };
    const selection = { productId: reference.data.versionOf, referenceVersionId: referenceId, targetVersionId: targetId };
    const threads = new Map(), results = [];
    for (const scenario of scenarios) {
      const parent = threads.get(scenario.previous);
      const row = { id: scenario.id, passed: false };
      try {
        assert.ok(!scenario.previous || parent, '前置草稿未返回');
        const thread = await workspace.chat(user, requirement.id, { ...selection, threadId: parent?.id, message: scenario.message });
        threads.set(scenario.id, thread);
        const saved = workspace.get(user, requirement.id).threads.find(item => item.id === thread.id);
        row.items = saved.items.map(({ key, title, scope, status, disposition, evidence }) => ({ key, title, scope, status, disposition,
          evidence: evidence.map(({ recordId, quote }) => ({ recordId, quote })) }));
        checkVersionScope(saved.items, scenario.expected, parent?.items);
        row.passed = true;
      } catch (error) {
        row.reason = error.code === 'ERR_ASSERTION' ? error.message.split('\n')[0] : (error.code || '业务执行失败');
      }
      results.push(row);
    }
    return results;
  } finally { store.close(); }
}
