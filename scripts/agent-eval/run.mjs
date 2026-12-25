import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { evaluateHistory, historyErrors } from './history.mjs';
import { summarizeHistoryCoverage } from './history-accounting.mjs';
import { replaySummary } from './replay-summary.mjs';
import { evaluateTraces } from './traces.mjs';
import { evaluateRegistered } from './registered.mjs';
import { evaluateSpecialized } from './specialized.mjs';
import { replayArchive } from './archived-cases.mjs';
import { dimensions, taskProfile } from './variant-profile.mjs';
import { compareEvaluationReports, summarizeVariantCoverage } from './coverage.mjs';

const { values } = parseArgs({ options: {
  archive: { type: 'string' }, 'history-profile': { type: 'string' }, database: { type: 'string' }, 'sdk-root': { type: 'string' }, 'out-dir': { type: 'string' }, baseline: { type: 'string' },
  all: { type: 'boolean' }, 'variants-only': { type: 'boolean' }, 'live-repeats': { type: 'string' },
} });
if (values['variants-only'] && (values.database || values['sdk-root'])) throw new Error('仅跑变体时应省略历史库参数');
const liveRepeats = Number(values['live-repeats']);
if (values['live-repeats'] !== undefined && (values['variants-only'] || !Number.isSafeInteger(liveRepeats) || liveRepeats < 1))
  throw new Error('真实模型重复轮数须为正整数，并使用包含业务评测的模式');
const started = performance.now();
const baseline = values.baseline === undefined ? undefined : JSON.parse(readFileSync(values.baseline, 'utf8'));
const report = { timestamp: new Date().toISOString(),
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  changedEvaluationOrApp: !!execFileSync('git', ['status', '--porcelain', '--', 'server', 'scripts/agent-eval', 'shared', 'tests', 'package.json'],
    { encoding: 'utf8' }).trim(),
  history: null, traces: null, regression: [], tasks: [], cases: [], errors: [] };
// 每次写入新目录，保留同一工作区之前的基线和逐例回执。
const out = resolve(values['out-dir'] || 'outputs/agent-eval', report.timestamp.replace(/[:.]/gu, '-'));
mkdirSync(out, { recursive: true });
const db = values.database || 'data/workspace.sqlite';
if (!values['variants-only'] && (values.database || values['sdk-root'] || existsSync(db))) {
  report.history = evaluateHistory(db);
  report.historyCoverage = summarizeHistoryCoverage(report.history);
  report.errors.push(...historyErrors(report.history));
  if (values['sdk-root']) {
    report.traces = await evaluateTraces(db, values['sdk-root']);
    const c = report.traces.counts;
    if (report.traces.outcomes?.counts.finalContractFailed) report.errors.push('可核对的保存结果未通过业务契约检查');
    if (c.invalidThread || c.draftReadError || c.missing || c.invalidLog || c.invalidFinal || c.analysisContractFailed || c.noRequests ||
      c.callsWithoutResult || c.resultsWithoutCall || c.duplicatePendingCallIds || c.knowledgeContractFailed ||
      c.reviewShapeFailed || c.testDesignContractFailed) report.errors.push('运行记录回放有缺失或失败');
  }
}
const distribution = values['history-profile'] ? JSON.parse(readFileSync(values['history-profile'], 'utf8')) : report.history;
const profile = taskProfile(distribution?.history ?? distribution);
if (values['history-profile'] && !profile.size) throw new Error('指定的历史分布没有有效记录');
if (!values['variants-only'] && !report.history) report.errors.push('未读取历史库，请指定 --database 或使用 --variants-only');
report.variantProfile = Object.fromEntries(profile);
report.cases = [
  ...(await evaluateRegistered(report.history, profile)).map(row => ({ ...row, method: '隔离 HTTP' })),
  ...await evaluateSpecialized(profile),
];
const coverage = summarizeVariantCoverage(report.cases);
report.tasks = coverage.tasks;
report.errors.push(...coverage.errors);
if (values.archive) {
  const archive = JSON.parse(readFileSync(values.archive, 'utf8'));
  report.archive = await replayArchive(archive, report.cases);
  if (report.archive.passed !== report.archive.total) report.errors.push('历史用例未全部通过，见 archive.failed 和 archive.missing');
}
if (values.baseline !== undefined) {
  report.baseline = compareEvaluationReports(baseline, report);
  report.errors.push(...report.baseline.errors);
}
if (liveRepeats) {
  if (!process.env.DEEPSEEK_API_KEY?.trim()) report.errors.push('缺少服务端模型凭据，未执行真实模型评测');
  else {
    const { runLiveEvaluation } = await import('./live.mjs');
    try {
      const live = await runLiveEvaluation(liveRepeats);
      writeFileSync(join(out, 'live.json'), JSON.stringify(live, null, 2) + '\n', 'utf8');
      report.live = { total: live.total, passed: live.passed, cases: live.cases, stableCases: live.stableCases,
        repeats: live.repeats, runtimeCalls: live.runtimeCalls, attemptsWithRuntime: live.attemptsWithRuntime, transportRetries: live.transportRetries };
      if (live.passed !== live.total) report.errors.push('真实模型业务题有未通过项，见 live.json');
    } catch (error) {
      report.errors.push('真实模型评测未完成');
      console.error('真实模型评测未完成', error.name);
    }
  }
}
if (values.all) {
  const suites = [
    ['构建', [process.env.npm_execpath, 'run', 'build']],
    ['业务回归', ['--test', '--test-concurrency=3', '--test-reporter=tap', 'tests/{*.test.mjs,!(browser|sites)/**/*.test.mjs}']],
    ['Sites', ['--test', '--test-reporter=tap', 'tests/sites-worker.test.mjs', 'tests/sites/*.test.mjs']],
    ['浏览器回归', ['--test', '--test-concurrency=3', '--test-reporter=tap', 'tests/browser/**/*.test.mjs']],
  ];
  for (const [name, args] of suites) {
    if (!args[0]) throw new Error('全量模式请通过 npm run eval:agents:all 启动');
    const time = performance.now();
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const counts = Object.fromEntries([...String(result.stdout).matchAll(/^# (tests|pass|fail|skipped|cancelled|todo) (\d+)/gmu)]
      .map(([, key, n]) => [key, Number(n)]));
    const passed = !result.error && result.status === 0 && (name === '构建' || counts.tests > 0 && counts.pass + counts.skipped === counts.tests);
    report.regression.push({ name, passed, ...counts, elapsedMs: Math.round(performance.now() - time) });
    if (!passed) {
      report.errors.push(name + '失败');
      const log = join(out, name + '.log');
      writeFileSync(log, [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n'), 'utf8');
      process.stderr.write(name + '失败，详见 ' + log + '\n');
      if (name === '构建') break;
    }
  }
}
report.elapsedMs = Math.round(performance.now() - started);
const failures = report.cases.filter(row => !row.passed);
const generated = report.cases.filter(row => row.dataset === 'generalization');
const rules = report.historyCoverage?.directRule;
const turns = report.historyCoverage?.turns;
const audit = report.history?.modelCallAudit;
const comparison = report.baseline?.cases;
const unavailableLabels = { originalFormOrModeNotRetained: '未留存原始表单或模式', businessTableLacksFullInputOrIndependentOracle: '业务表缺完整输入或独立预期',
  notGenerated: '尚未生成', invalidStoredShape: '留存结构无效' };
const markdown = ['# 研枢助手评测', '', '工作区基于提交 `' + report.revision + '`' +
  (report.changedEvaluationOrApp ? '，包含未提交的评测或应用改动' : '') + '。评测开始于 ' + report.timestamp + '。',
  '', report.history ? `业务库 ${report.history.rows} 条，删除标记 ${report.history.deleted} 条，终态结构通过 ${report.history.storedContract.valid} 条。` : '本次没有读取历史库。',
  ...(report.history ? [
    `业务历史共 ${report.history.userTurnsOrRuns} 轮或单次办理。留存结构通过数按会话统计；完整历史的语义正确率需有逐轮独立预期。`,
    `历史检查用时 ${report.history.elapsedMs} ms。规则直接重算 ${rules.compared} 轮，其中 ${rules.matched} 轮一致，${rules.different} 轮与当前快照不同。另有 ${turns.byReceipt} 轮按回执核对。`,
    ...(report.historyCoverage.discrepancy ? [`回执和轮次无法一一对应，分项相对总数的差值为 ${report.historyCoverage.discrepancy}，请查 historyCoverage。`] : []),
    ...Object.entries(turns).filter(([key]) => !['matched', 'matchedWithHistoricalDate', 'differentOnCurrentSnapshot', 'byReceipt'].includes(key))
      .map(([reason, n]) => `- ${unavailableLabels[reason] ?? reason}，${n} 轮。`),
    ...(audit ? [`原始模型调用审计中成功 ${audit.succeeded} 次，失败 ${audit.failed} 次，未知 ${audit.unknown} 次。` +
      (audit.measured ? `耗时中位数 ${audit.p50Ms} ms，P95 为 ${audit.p95Ms} ms。` : ''),
      ...Object.entries(audit.failureClasses).map(([reason, n]) => `- ${reason}，${n} 次。`)] : []),
  ] : []),
  report.traces ? `关联运行记录 ${report.traces.counts.sessions || 0} 份，终稿解析 ${report.traces.counts.parsed || 0}/${report.traces.counts.requests || 0} 轮。` : '本次没有读取 SDK 轨迹。',
  ...replaySummary(report.historyCoverage, report.traces?.outcomes, report.history?.legacyDifferences),
  '', '## 受控评测',
  '', `受控变体 ${report.cases.length - failures.length}/${report.cases.length}。模型执行器使用可控输出，业务服务、权限与校验运行真实代码。`,
  `泛化集通过 ${generated.filter(row => row.passed).length}/${generated.length}。每类单独检查至少 30 个不同输入，原题和留出题分别计数。`,
  ...(report.archive ? ['', `历史受控用例 ${report.archive.passed}/${report.archive.total}。本轮已执行 ${report.archive.reused} 项，另跑旧版输入 ${report.archive.replayed.length} 项。缺少可执行输入 ${report.archive.missing.length} 项。其中 ${report.archive.idOnly} 项原报告没有输入摘要，按编号、类型、场景和题集匹配。`] : []),
  ...(comparison ? ['', `基线原已通过的用例，本次同口径通过 ${comparison.retainedPassed}/${comparison.originalPassed}。缺席 ${comparison.missing.length}，口径变化 ${comparison.changed.length}，由通过转为失败 ${comparison.regressed.length}，新增 ${comparison.added.length}。`,
    `历史库聚合结果：${report.baseline.history.status}。SDK 轨迹聚合结果：${report.baseline.traces.status}。逐题编号见 [JSON 报告](report.json) 的 baseline.cases。`] : []),
  '', '| 任务 | 执行层 | 全部通过/总数 | 其中留出通过/总数 | 其中泛化通过/总数 |', '| --- | --- | ---: | ---: | ---: |',
  ...report.tasks.map(t => `| ${t.taskType} | ${Object.entries(t.methods).map(([name, n]) => name + ' ' + n).join('、')} | ${t.passed}/${t.total} | ${t.holdout.passed}/${t.holdout.total} | ${t.generalization.passed}/${t.generalization.total} |`),
  '', '## 泛化场景覆盖', '',
  '表内为按八类场景标注的通过数和总数，专用业务原有的细分场景另计入上表。历史分布只用于选择输入形态，不计入历史回放成绩。',
  '', '| 任务 | ' + dimensions.join(' | ') + ' |', '| --- |' + ' ---: |'.repeat(dimensions.length),
  ...report.tasks.map(t => '| ' + t.taskType + ' | ' + dimensions.map(key => {
    const score = t.dimensions[key];
    return score ? score.passed + '/' + score.total : '缺失';
  }).join(' | ') + ' |'),
  ...(report.live ? [`\n真实模型业务题通过 ${report.live.passed}/${report.live.total} 次，${report.live.stableCases}/${report.live.cases} 题在全部 ${report.live.repeats} 轮通过。[逐题成绩](live.json)`] : []),
  ...report.regression.map(s => `\n${s.name}：${s.passed ? '通过' : '失败'}${s.tests ? `，${s.pass}/${s.tests}，跳过 ${s.skipped}` : ''}。`),
  ...failures.map(row => `\n- ${row.id} · ${row.category} · ${row.detail}`), ...report.errors.map(message => '\n- ' + message), ''];
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
writeFileSync(join(out, 'report.md'), markdown.join('\n'), 'utf8');
console.log(`通过 ${report.cases.length - failures.length}/${report.cases.length} 个变体。报告 ${out}`);
if (report.errors.length) process.exitCode = 1;
