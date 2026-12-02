import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { evaluateHistory } from './history.mjs';
import { evaluateTraces } from './traces.mjs';
import { evaluateRegistered } from './registered.mjs';
import { evaluateSpecialized } from './specialized.mjs';

const { values } = parseArgs({ options: {
  database: { type: 'string' }, 'sdk-root': { type: 'string' }, 'out-dir': { type: 'string' },
  all: { type: 'boolean' }, 'variants-only': { type: 'boolean' },
} });
if (values['variants-only'] && (values.database || values['sdk-root'])) throw new Error('仅跑变体时应省略历史库参数');
const started = performance.now();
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
  const h = report.history;
  if (h.malformed || h.unknown || h.storedContract.invalid || h.analysisEvidence.invalid || h.analysisEvidence.quoteNotInStoredSource
    || h.ruleReplay.invalidResult || h.ruleReplay.executionError || h.runFingerprint.mismatch ||
    h.runFingerprint.invalidReceipt || h.runBasisReplay.executionError) report.errors.push('历史数据或业务契约校验失败');
  if (values['sdk-root']) {
    report.traces = await evaluateTraces(db, values['sdk-root']);
    const c = report.traces.counts;
    if (c.missing || c.invalidLog || c.invalidFinal || c.analysisContractFailed || c.noRequests ||
      c.callsWithoutResult || c.resultsWithoutCall || c.duplicatePendingCallIds || c.knowledgeContractFailed ||
      c.reviewShapeFailed || c.testDesignContractFailed) report.errors.push('运行记录回放有缺失或失败');
  }
}
const seen = new Set(), groups = new Map();
for (const [method, evaluate] of [['隔离 HTTP', evaluateRegistered], ['专用业务执行器及隔离 HTTP', evaluateSpecialized]]) {
  for (const row of await evaluate()) {
    if (seen.has(row.id)) throw new Error('用例编号重复 ' + row.id);
    seen.add(row.id);
    const task = groups.get(row.taskType) || { taskType: row.taskType, method, total: 0, passed: 0 };
    task.total++; task.passed += Number(row.passed);
    groups.set(row.taskType, task);
    report.cases.push(row);
  }
}
report.tasks = [...groups.values()];
if (report.tasks.some(task => task.total < 30 || task.passed !== task.total)) report.errors.push('泛化用例失败或类型样本不足');
if (values.all) {
  const suites = [
    ['业务回归', ['--test', '--test-reporter=tap', 'tests/*.test.mjs']],
    ['Sites', ['--test', '--test-reporter=tap', 'tests/sites-worker.test.mjs', 'tests/sites/*.test.mjs']],
    ['构建', [process.env.npm_execpath, 'run', 'build']],
    ['浏览器回归', ['--test', '--test-concurrency=3', '--test-reporter=tap', 'tests/browser/*.test.mjs']],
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
    }
  }
}
report.elapsedMs = Math.round(performance.now() - started);
const failures = report.cases.filter(row => !row.passed);
const markdown = ['# 研枢助手评测', '', '工作区基于提交 `' + report.revision + '`' +
  (report.changedEvaluationOrApp ? '，包含未提交的评测或应用改动' : '') + '。评测开始于 ' + report.timestamp + '。',
  '', report.history ? `业务库 ${report.history.rows} 条，删除标记 ${report.history.deleted} 条，终态结构通过 ${report.history.storedContract.valid} 条。` : '本次没有读取历史库。',
  report.traces ? `关联运行记录 ${report.traces.counts.sessions || 0} 份，终稿解析 ${report.traces.counts.parsed || 0}/${report.traces.counts.requests || 0} 轮。` : '本次没有读取 SDK 轨迹。',
  '', `受控变体 ${report.cases.length - failures.length}/${report.cases.length}。模型执行器使用可控输出，业务服务、权限与校验运行真实代码。`,
  '', '| 任务 | 执行层 | 通过 | 总数 |', '| --- | --- | ---: | ---: |',
  ...report.tasks.map(t => `| ${t.taskType} | ${t.method} | ${t.passed} | ${t.total} |`),
  ...report.regression.map(s => `\n${s.name}：${s.passed ? '通过' : '失败'}${s.tests ? `，${s.pass}/${s.tests}，跳过 ${s.skipped}` : ''}。`),
  ...failures.map(row => `\n- ${row.id} · ${row.category} · ${row.detail}`), ...report.errors.map(message => '\n- ' + message), ''];
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
writeFileSync(join(out, 'report.md'), markdown.join('\n'), 'utf8');
console.log(`通过 ${report.cases.length - failures.length}/${report.cases.length} 个变体。报告 ${out}`);
if (report.errors.length) process.exitCode = 1;
