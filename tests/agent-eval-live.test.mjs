import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeLive } from '../scripts/agent-eval/live.mjs';
import { coverageMatches } from '../scripts/agent-eval/live-design.mjs';

test('真实模型评测保留每次采样结果，逐题判定稳定性', () => {
  const observe = (trial, id, passed, elapsedMs) => ({ trial, id, passed, elapsedMs,
    expectation: id, failureType: passed ? undefined : '业务预期不符' });
  const first = [observe(1, '可读原件', true, 500), observe(1, '缺依据', false, 1000)];
  const second = [observe(2, '可读原件', true, 1600), observe(2, '缺依据', true, 2000)];
  const report = summarizeLive([first, second]);
  assert.equal(report.passed, 3);
  assert.equal(report.total, 4);
  assert.equal(report.stableCases, 1);
  assert.equal(report.p50Ms, 1000);
  assert.equal(report.p95Ms, 2000);
  assert.deepEqual(report.failures, { 业务预期不符: 1 });
  assert.equal(report.results[1].trial, 1);
  assert.throws(() => summarizeLive([first, [second[0], second[0]]]), /案例清单不一致/u);
  assert.throws(() => summarizeLive([first, [{ ...second[0], expectation: '变化' }, second[1]]]), /业务预期不一致/u);
});

test('测试设计用例按实际步骤顺序判定状态和单次提交', () => {
  const disconnect = '断开终端网络连接。';
  const reconnect = '恢复终端网络连接。';
  const submit = '提交该温区登记。';
  const offline = { scenarioId: 1, step: submit, expected: '页面显示待同步标识，且未发送联网提交。' };
  const online = { scenarioId: 2, step: reconnect, expected: '后端仅收到该温区登记的一次提交，' };
  const finish = '等待同步处理完成。';
  const onlineSteps = reconnect + '\n' + finish;
  const singleRecord = '该温区登记最终在服务端只存在一条记录。';
  assert.ok(coverageMatches(offline, { steps: disconnect + '\n' + submit }));
  assert.ok(coverageMatches(online, { steps: onlineSteps, expected: online.expected }));
  assert.ok(coverageMatches({ ...online, step: finish, expected: singleRecord },
    { steps: onlineSteps, expected: '待同步记录在恢复联网后仅产生一次提交。' + singleRecord }));
  const synchronized = '该温区登记记录同步成功且状态变为“已同步”，';
  assert.ok(coverageMatches({ ...online, step: finish, expected: synchronized },
    { steps: onlineSteps, expected: synchronized + '服务端仅收到一次该温区登记提交。' }));
  const repeatedStep = '重复触发同步操作一次。';
  const noSecond = '重复触发同步时不再重复提交该记录。';
  assert.ok(coverageMatches({ ...online, step: repeatedStep, expected: noSecond }, {
    steps: onlineSteps + '\n' + repeatedStep,
    expected: '待同步记录成功提交至服务端并仅产生一条提交记录。\n' + noSecond,
  }));
  assert.equal(coverageMatches(offline, { steps: submit + '\n' + disconnect }), false);
  assert.equal(coverageMatches({ ...online, step: finish, expected: singleRecord },
    { steps: onlineSteps, expected: '登记产生了两次提交请求，' + singleRecord }), false);
});
