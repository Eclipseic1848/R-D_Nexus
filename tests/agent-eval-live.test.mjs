import assert from 'node:assert/strict';
import test from 'node:test';
import { checkEstimate, liveFailure, runLiveEvaluation, scheduleLiveCases, summarizeLive } from '../scripts/agent-eval/live.mjs';
import { coverageMatches, coveredDesignScenarios } from '../scripts/agent-eval/live-design.mjs';

test('需求测算按工时、人民币总额和本轮变更的工作量原文评分', () => {
  const workload = { sourceId: 'changed', quote: '改成2批，每批仍需8人时', fields: ['hours'] };
  const rate = { sourceId: 'rate', quote: '已确认人工费率为每人时175元人民币', fields: ['cost'] };
  const expected = { hours: 16, cost: 2800, batches: 2, workloadSource: 'changed' };
  const check = (hours, cost, evidence = [workload, rate]) =>
    checkEstimate({ requirements: [{ hours, cost, evidence }] }, expected);
  for (const cost of [2800, '２，８００.００', 'CNY 2,800.00', '16 人时 × 175 元/人时 = 2,800 元', '总额为人民币 2,800', '合计0.28万元'])
    assert.doesNotThrow(() => check('共 16 人时', cost));
  for (const hours of [16, '16', '2 批 × 每批 8 人时＝16 人时', '总工时为 16 小时'])
    assert.doesNotThrow(() => check(hours, '2800 人民币元'));
  for (const cost of ['2800 美元', '2800 万元', '2800 元/人时', '费率为CNY 2800 元/人时', '每人时2800元', '-2800 元', '12,800 元', '2800.50 元'])
    assert.throws(() => check(16, cost), /总成本/u);
  for (const hours of ['16 人天', '-16 人时', '116 人时', '16.5 小时'])
    assert.throws(() => check(hours, 2800), /总人时/u);
  for (const cost of ['成本不是2800元，实际为5000元', '成本2800元，为初估；最终5000元', '2800元或5000元', '2000至2800元', '并非2800元'])
    assert.throws(() => check(16, cost), /总成本/u);
  for (const cost of ['成本不是5000元，实际为2800元', '5000元为初估，最终2800元', '材料1800元+人工1000元=2800元'])
    assert.doesNotThrow(() => check(16, cost));
  assert.throws(() => check(16, 2800, [{ ...workload, sourceId: 'workload' }, rate]), /工作量/u);
  assert.throws(() => check(16, 2800, [{ ...workload, quote: '每批仍需8人时' }, rate]), /工作量/u);
});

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
  assert.equal(report.runtimeCalls, null);
  const counted = summarizeLive([[{ ...first[0], runtimeCalls: 2 }, { ...first[1], runtimeCalls: 0 }]]);
  assert.equal(counted.runtimeCalls, 2);
  assert.equal(counted.attemptsWithRuntime, 1);
  assert.throws(() => summarizeLive([first, [second[0], second[0]]]), /案例清单不一致/u);
  assert.throws(() => summarizeLive([first, [{ ...second[0], expectation: '变化' }, second[1]]]), /业务预期不一致/u);
});

test('共享真实评测入口在准备运行前拒绝无效轮数和任务组', async () => {
  await assert.rejects(runLiveEvaluation(0), /重复轮数/u);
  await assert.rejects(runLiveEvaluation(1, 'unknown'), /请选择/u);
});

test('项目计划逐阶段区分任务改名和只留里程碑，改工时按本轮18人时检查', async () => {
  const { assessDesign } = await import('../scripts/agent-eval/live-design.mjs');
  for (const milestoneOnly of [false, true]) {
    const outcomes = new Map();
    await assessDesign({ requireFact: (condition, message) => assert.ok(condition, message),
      run: async ({ input, tools }) => {
        await tools.find(tool => tool.name === 'read_project_source').execute({});
        const turn = input.turns.at(-1), edit = !!input.targetKey;
        const paraphrase = turn.content.includes('标题沿用原文');
        const item = { key: 't', title: paraphrase ? '改过的名称' : '整理盐雾复核清单', hours: edit ? 18 : 14,
          evidence: [{ sourceId: edit ? turn.id : input.projectId, quote: edit ? '改为18人时' : '整理盐雾复核清单预计14人时' }] };
        const asMilestone = paraphrase && milestoneOnly;
        return { value: { reply: '已拟订草稿', plan: { tasks: asMilestone ? [] : [item], milestones: asMilestone ? [item] : [] } } };
      },
      async assess(id, check, { observations }) {
        if (!['PLAN-project-source', 'PLAN-project-paraphrase', 'PLAN-hours-edit'].includes(id)) return;
        let failure;
        try { await check(); } catch (error) { failure = error.message; }
        outcomes.set(id, { failure, observations });
      } });
    assert.equal(outcomes.get('PLAN-project-source').failure, undefined);
    const wrong = outcomes.get('PLAN-project-paraphrase');
    assert.match(wrong.failure, milestoneOnly ? /任务数量/u : /任务名称/u);
    for (const stage of [wrong.observations.raw, wrong.observations.retained]) {
      assert.equal(stage.taskCount, milestoneOnly ? 0 : 1);
      assert.equal(stage.milestoneCount, milestoneOnly ? 1 : 0);
      assert.equal(stage.targetTitleMatches, 0);
    }
    const edited = outcomes.get('PLAN-hours-edit');
    assert.equal(edited.failure, undefined);
    for (const stage of [edited.observations.raw, edited.observations.retained]) {
      assert.equal(stage.targetTitleMatches, 1);
      assert.equal(stage.hoursMatches, 1);
      assert.equal(stage.hourSourceMatches, 1);
    }
  }
});

test('全量真实评测包含工作流和全部日期问法，每个题号只调度一次，仍可单组运行', async () => {
  async function scheduled(family) {
    const ids = [];
    await scheduleLiveCases(family, { assess: id => ids.push(id), run: () => assert.fail('盘点题目时不能调用模型') });
    return ids;
  }
  const all = await scheduled();
  const workflow = await scheduled('workflow');
  assert.equal(workflow.length, 12);
  assert.deepEqual(await scheduled('workflow-change'), workflow.filter(id => id.startsWith('CHANGE-')));
  const dates = await scheduled('wence-date');
  assert.deepEqual(dates, ['WENCE-algorithm-date-scope', 'WENCE-algorithm-follow-up', 'WENCE-algorithm-date-paraphrase']);
  assert.deepEqual((await scheduled('evidence')).filter(id => id.startsWith('WENCE-algorithm-')), dates);
  assert.equal(all.length, 43);
  assert.equal(new Set(all).size, all.length);
  for (const id of [...workflow, ...dates]) assert.ok(all.includes(id), id);
});

test('直接运行与流式失败仅按已观测的 SDK 错误码记录模型服务暂时异常', () => {
  const transient = { reason: '模型服务暂时异常 HTTP 502', failureType: '模型服务暂时异常' };
  assert.deepEqual(liveFailure({ status: 502, code: 'provider_transient' }), transient);
  assert.deepEqual(liveFailure({ status: 502 }, 'provider_transient'), transient);
  assert.equal(liveFailure({ status: 502, message: 'provider_transient' }).failureType, '模型或运行失败');
  assert.equal(liveFailure({ status: 504 }, 'provider_transient').failureType, '模型或运行失败');
  assert.equal(liveFailure({ assessment: '没有批数', classification: '业务预期不符' }, 'provider_transient').failureType, '业务预期不符');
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
  const unrelated = '打开设置页查看终端编号。';
  assert.equal(coverageMatches({ ...offline, step: unrelated }, { steps: [disconnect, unrelated, submit].join('\n') }), false);
  assert.equal(coverageMatches({ ...online, step: unrelated }, {
    steps: [reconnect, unrelated, submit].join('\n'), expected: online.expected,
  }), false);
  assert.equal(coverageMatches(online, { steps: [reconnect, submit, finish].join('\n'), expected: online.expected }), false);
  assert.equal(coverageMatches({ ...online, step: finish, expected: singleRecord },
    { steps: onlineSteps, expected: '登记产生了两次提交请求，' + singleRecord }), false);
});

test('离线验收允许查看办理结果和统计动作次数，缺少状态或漏计请求时仍不通过', () => {
  const cut = '断开采集端的联网。', register = '提交称重登记。', status = '查看称量单的状态。';
  const offline = { scenarioId: 1, step: status, expected: '称量单显示待同步。' };
  assert.ok(coverageMatches(offline, { steps: [cut, register, status].join('\n') }));
  assert.equal(coverageMatches(offline, { steps: [register, status].join('\n') }), false);
  assert.equal(coverageMatches(offline, { steps: [cut, status, register].join('\n') }), false);
  const recover = '恢复采集端联网。', measure = '统计服务器收到的称量上报请求。';
  const expected = '服务器收到称量上报动作的次数为 1 次。';
  const claim = { scenarioId: 2, step: measure, expected };
  assert.ok(coverageMatches(claim, { steps: [recover, measure].join('\n'), expected }));
  assert.equal(coverageMatches(claim, { steps: [measure, recover].join('\n'), expected }), false);
  assert.equal(coverageMatches(claim, { steps: measure, expected }), false);
  assert.equal(coverageMatches(claim, { steps: [recover, measure].join('\n'), expected: expected + '未计入重试请求。' }), false);
  assert.equal(coverageMatches(claim, { steps: [recover, measure].join('\n'), expected: '服务器去重后保留一条记录。' }), false);
  const combined = '断网登记称量单，再恢复联网并提交。';
  const item = { quote: '显示待同步，恢复后只提交一次', steps: combined, expected: offline.expected + expected,
    coverage: [{ ...offline, step: combined }, { ...claim, step: combined }] };
  assert.deepEqual(coveredDesignScenarios([item]), []);
});
