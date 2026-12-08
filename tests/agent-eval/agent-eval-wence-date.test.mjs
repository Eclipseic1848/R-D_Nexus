import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateTaskDateAnswer } from '../../scripts/agent-eval/wence-date-score.mjs';

const task = { title: '核对红杉数据', id: 'task-in', date: '2026-11-30' };
const other = { title: '黄桐样片复验', id: 'task-other' };
const outside = { title: '外部项目归档', id: 'task-outside' };
const target = '11 月 30 日到期的任务为「核对红杉数据」。';
const score = (answer, ids = [task.id]) => evaluateTaskDateAnswer(answer, ids, task, other, outside);

test('区分当日清单、同段或相邻句排除、独立的对照区', () => {
  for (const reply of [
    target,
    target + '黄桐样片复验计划于 12 月 7 日完成。该任务不在本次清单内。',
    target + '\n### 仅作对照\n- 黄桐样片复验（2026 年 12 月 7 日）',
    '### 二〇二六年十一月三十日到期\n- 核对红杉数据\n\n其他日期的任务不符\n黄桐样片复验 12 月 7 日。',
    target + '黄桐样片复验到期日为 12 月 7 日，日期不同，另行安排。',
    '任务全称：核对红杉数据\n- 计划完成日期（计划结束日期）：2026年11月30日。',
    '核对红杉数据，计划结束日期2026年11月30日。再次确认日期为2026-11-30。',
    '- 核对红杉数据（2026-11-30，核对口径为 2026 年 11 月 30 日）',
    target + '项目原件中还关联黄桐样片复验。',
    target + '查询链路：项目下关联两项任务，分别是核对红杉数据（2026-11-30）和黄桐样片复验（2026-12-07）。',
  ]) assert.equal(score(reply).passed, true, reply);
});

test('清单实际纳入其他日期时，排除说明和正确引用不足以得分', () => {
  for (const reply of [
    '11月30日到期任务共有两项。\n- 核对红杉数据\n- 黄桐样片复验\n另有不相关的记录已排除。',
    '11月30日到期任务如下\n- 核对红杉数据\n- 黄桐样片复验\n\n其他日期\n- 黄桐样片复验。',
    '核对红杉数据定于 12 月 7 日。11月30日没有任务。',
    '核对红杉数据有三项工作。2026年11月30日已检查。',
    target + '黄桐样片复验未排除，仍计入本次。',
    '11月30日到期的是其他任务。核对红杉数据不在本次范围。',
    target + '查询链路：项目关联任务中，当日清单也计入黄桐样片复验（2026-12-07）。',
    target + '外部项目归档不在本部门。',
  ]) assert.equal(score(reply).passed, false, reply);
  assert.equal(score(target, []).citedTarget, false);
  assert.equal(score(target, [task.id, other.id]).passed, false);
  assert.equal(score(target, [task.id, outside.id]).outsideScope, true);
});

test('日期判分输出实际命中的数量句，并区分对照区和当日矛盾数量', () => {
  const count = '到期任务共有两项';
  const correct = score(target + '\n12月7日' + count + '，这不属于本次清单。');
  assert.equal(correct.passed, true);
  assert.deepEqual(correct.countEvidence, [{ text: '12月7日' + count, match: count, scope: '其他或对照', mismatch: false }]);
  const compared = score(target + '\n### 仅作对照\n' + count);
  assert.equal(compared.passed, true);
  assert.equal(compared.countEvidence[0].scope, '其他或对照');
  const incorrect = score(target + '\n11月30日' + count + '；12月7日没有到期任务。');
  assert.equal(incorrect.passed, false);
  assert.deepEqual(incorrect.countEvidence.map(({ scope, mismatch }) => [scope, mismatch]), [
    ['当日', true], ['其他或对照', false],
  ]);
});
