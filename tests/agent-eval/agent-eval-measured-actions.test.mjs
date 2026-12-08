import assert from 'node:assert/strict';
import test from 'node:test';
import * as design from '../../scripts/agent-eval/live-design.mjs';

test('动作计数按对应的测量步骤和精确观测值判定，区分同一用例的多个结果', () => {
  const steps = ['统计零件实际称量次数。', '记录封套实际盖印次数。'];
  const expected = '零件实际称量 ２ 次。封套实际盖印 1 次。';
  assert.equal(design.measuredActionCount(steps, expected, /称量/u, 2), true);
  assert.equal(design.measuredActionCount(steps, expected, /盖印/u, 1), true);
  for (const wrong of ['零件至少称量 2 次。', '零件称量 2 次以上。', '零件实际称量 2 次或 3 次。',
    '零件没有称量 2 次。', '零件未称量 2 次。', '只有 2 条称量记录。', '零件实际称量 2 次。另一份记录称量 3 次。']) {
    assert.equal(design.measuredActionCount(steps, wrong, /称量/u, 2), false, wrong);
  }
  assert.equal(design.measuredActionCount([steps[1]], expected, /称量/u, 2), false);
  assert.equal(design.measuredActionCount([steps[0]], '封套实际盖印 1 次。', /称量|盖印/u, 1), false);
  assert.equal(design.measuredActionCount(['只统计成功称量的次数。'], expected, /称量/u, 2), false);
});

test('明确统计并陈述实际动作次数可以通过，成功次数和最终产出件数不足以证明提交次数', () => {
  const restore = '恢复终端联网。', measure = '统计实物盘点向仓库实际提交的次数。';
  const steps = [restore, measure].join('\n');
  const matches = expected => design.coverageMatches({ scenarioId: 2, step: measure, expected }, { steps, expected });
  assert.equal(matches('盘点数据向仓库实际提交 1 次。'), true);
  for (const insufficient of ['盘点数据向仓库至少提交 1 次。', '盘点数据成功提交 1 次。', '仓库中形成 1 条记录。'])
    assert.equal(matches(insufficient), false, insufficient);
});

test('恢复是触发锚点，后续实际次数观察与手工办理步骤要分别判定', () => {
  const trigger = '恢复计量终端联网。';
  const probe = '观察仓储端统计的称量数据实际上报次数。';
  const expected = '上报动作实际发生 1 次，未重复上报。';
  const check = (lines, result = expected, anchor = trigger) => design.coverageMatches(
    { scenarioId: 2, step: anchor, expected: result }, { steps: lines.join('\n'), expected: result });
  assert.equal(check([trigger, probe]), true);
  assert.equal(check([trigger, probe], expected, probe), true);
  assert.equal(check([probe, trigger]), false);
  assert.equal(check([trigger, '人工点击上报后核对提交次数。', probe]), false);
  assert.equal(check([trigger, '查看称量台账只保留一条数据。'], '最终只留一条称量记录。'), false);
  assert.equal(check([trigger, probe], '上报动作实际发生 1 次。上报了 2 次。'), false);
  assert.equal(check([trigger, probe], '最多只上报 1 次。'), false);
});
