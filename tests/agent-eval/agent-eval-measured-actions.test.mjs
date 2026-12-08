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

test('把观测动作和结果中的计量对象、单位与精确值逐一对应', () => {
  const step = '从设备运行日志读取纸筒的覆膜发生次数。';
  const action = /覆膜/u;
  assert.equal(design.measuredActionCount([step], '纸筒的覆膜实际发生次数为 2 次。', action, 2), true);
  assert.equal(design.measuredActionCount([step], '纸筒覆膜的实际计数等于２次。', action, 2), true);
  for (const wrong of ['纸筒覆膜成功次数为 2 次。', '纸筒覆膜实际发生次数最多 2 次。', '纸筒覆膜后产出 2 卷。',
    '纸筒覆膜发生次数为 2 次，覆膜实际计数为 3 次。']) {
    assert.equal(design.measuredActionCount([step], wrong, action, 2), false, wrong);
  }
  assert.equal(design.measuredActionCount(['从装箱日志统计纸筒的装箱次数。'], '纸筒覆膜实际发生次数为 2 次。', action, 2), false);
});

test('同一行触发自动同步后可以引用后续观察，恢复操作本身不足以证明精确次数', () => {
  const restore = '恢复扫码器联网，触发盘点数据同步。';
  const probe = '从接收日志中核对本次库存盘点的提交次数。';
  const explicit = '盘点数据的提交实际发生次数等于 1 次。';
  const check = lines => design.coverageMatches({ scenarioId: 2, step: restore, expected: explicit },
    { steps: lines.join('\n'), expected: explicit });
  assert.equal(check([restore, probe]), true);
  assert.equal(check([restore]), false);
  assert.equal(check([restore, '点击提交盘点数据。', probe]), false);
  assert.equal(check([restore, '核对已入库的盘点数量。']), false);
});

test('沿用原文锚点，按子句顺序区分同一行或整段中的恢复、观察和人工办理', () => {
  const cut = '断开标签打印终端网络。';
  const register = '登记这一份箱单。';
  const restore = '恢复标签打印终端联网。';
  const observe = '从请求日志核对箱单实际提交次数。';
  const offline = '箱单显示待同步。', done = '箱单提交实际发生次数为 1 次。';
  function score(steps, anchor, scenarioId = 2) {
    const expected = scenarioId === 2 ? done : offline;
    return design.coverageMatches({ scenarioId, step: anchor, expected }, { steps, expected });
  }
  const composite = '恢复标签打印终端联网，核对请求日志中的箱单实际提交次数。';
  assert.equal(score(composite, composite), true);
  const after = '恢复联网后观察请求日志中的箱单实际提交次数。';
  assert.equal(score([restore, after].join('\n'), after), true);
  const paragraph = cut + register + restore + observe;
  assert.equal(score(paragraph, paragraph), true);
  const offlineParagraph = cut + register + '查看箱单状态。';
  assert.equal(score(offlineParagraph, offlineParagraph, 1), true);
  const manual = '3. 提交箱单。';
  for (const step of [restore + manual + observe, observe + restore, restore + '查看入库记录。']) {
    assert.equal(score(step, step), false, step);
  }
  assert.equal(score(composite, '核对请求日志中的箱单实际提交次数。'), false);
});
