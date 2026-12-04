import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { analyzeRequirement } from '../../server/requirement-analysis.mjs';
import { generateProjectPlan } from '../../server/project-planning.mjs';
import { runCoreMindJson } from '../../server/coremind-runtime.mjs';
import { answerWorkbench } from '../../server/workbench.ts';
import { createWorkbenchTools } from '../../server/workbench-tools.ts';
import { assessEvidence } from './live-evidence.mjs';

function requireFact(condition, reason, classification = '业务预期不符') {
  if (!condition) throw Object.assign(new Error(reason), { assessment: reason, classification });
}
const textTurn = (id, content) => ({ role: 'user', id, content });
const amount = (text, number) => new RegExp('(?<![\\d.])' + number + '(?:\\.0+)?(?![\\d.])', 'u')
  .test(String(text ?? '').normalize('NFKC').replaceAll(',', ''));

function estimateMatches(value, expected, field) {
  if (typeof value === 'number') return value === expected;
  if (typeof value !== 'string') return false;
  const text = value.normalize('NFKC').trim().replaceAll('−', '-').replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu, '');
  if (/^[+-]?\d+(?:\.\d+)?$/u.test(text)) return Number(text) === expected;
  const measures = /(?:(人民币|CNY|RMB|¥)\s*)?([+-]?\d+(?:\.\d+)?)\s*(万元(?:人民币)?|元(?:人民币)?|人民币元?|CNY|RMB|人\s*(?:工时|小时|时)|工时|小时)?/giu;
  const facts = [];
  for (const match of text.matchAll(measures)) {
    const [, currency, number, unit = ''] = match;
    const after = text.slice(match.index + match[0].length).trimStart();
    const before = text.slice(0, match.index).trimEnd();
    if (/^(?:\/|每)/u.test(after) || /(?:单价|时薪|费率|每人时|每批)\s*(?:为|是)?\s*$/u.test(before)) continue;
    if (/(?:不是|并非|不等于|不应为|原为|原先为|旧值为)\s*$/u.test(before) || /^(?:不成立|有误)/u.test(after)) continue;
    // 明确的最终结论优先于初估和算式中间项；同级数值有冲突时不判通过。
    const final = /(?:最终|实际)(?:成本|工时|总额|金额|投入)?\s*(?:为|是|计为)?\s*[:：]?\s*$/u.test(before);
    const total = /(?:=|总成本|总工时|合计|共计|总计|总额)\s*(?:为|是)?\s*[:：]?\s*$/u.test(before);
    if (!final && !total && (/[×*÷+]\s*$/u.test(before) || /^[×*÷+]/u.test(after))) continue;
    const priority = final ? 2 : total ? 1 : 0;
    const hour = !currency && /时$/u.test(unit);
    const yuan = currency && !unit && /^(?:$|[，,。；;）)(（×*=])/u.test(after)
      || /^(?:万元(?:人民币)?|元(?:人民币)?|人民币元?|CNY|RMB)$/iu.test(unit);
    const correctUnit = field === 'hours' ? hour : yuan;
    if (correctUnit || priority) {
      const implicitUnit = priority && !unit && !currency && /^(?:$|[，,。；;（）()])/u.test(after);
      const alternative = /\d\s*(?:元|万元|人时|小时)?\s*[或至到]$/u.test(before)
        || /^[或至到]\s*(?:人民币|CNY|RMB|¥)?\s*[+-]?\d/iu.test(after);
      facts.push({ priority, matches: !alternative && (correctUnit || implicitUnit) && Number(number) === expected / (unit.startsWith('万') ? 10_000 : 1) });
    }
  }
  const strongest = Math.max(...facts.map(fact => fact.priority));
  return facts.length > 0 && facts.filter(fact => fact.priority === strongest).every(fact => fact.matches);
}

export function checkEstimate(analysis, { hours, cost, batches, workloadSource }) {
  const item = analysis.requirements[0];
  requireFact(analysis.requirements.length === 1, '具体需求条数不符');
  requireFact(estimateMatches(item?.hours, hours, 'hours'), '总人时与合成工作量不符');
  requireFact(estimateMatches(item.cost, cost, 'cost'), '总成本与已确认费率不符');
  requireFact(item.evidence.some(row => row.fields.includes('hours') && row.sourceId === workloadSource
    && new RegExp('(?<!\\d)' + batches + '\\s*批', 'u').test(row.quote.normalize('NFKC'))), '工时缺少适用批数的工作量原文');
  requireFact(item.evidence.some(row => row.fields.includes('cost') && row.sourceId === 'rate'), '成本缺少费率原文出处');
}

export function liveFailure(error, lastRuntimeCode) {
  if (error.assessment) return { reason: error.assessment, failureType: error.classification };
  const status = Number.isInteger(error.status) ? ' HTTP ' + error.status : '';
  if (error.code === 'provider_transient' || (error.status === 502 && lastRuntimeCode === 'provider_transient'))
    return { reason: '模型服务暂时异常' + status, failureType: '模型服务暂时异常' };
  const failureType = error.code === 'invalid_model_result' ? '模型输出格式' : error.code === 'budget_exceeded' ? '模型运行预算'
    : error.status >= 400 && error.status < 500 ? '请求未通过业务办理' : '模型或运行失败';
  return { reason: '模型或业务执行失败' + status, failureType };
}

export async function assessLive(dataRoot, family, trial = 1) {
  if (!process.env.DEEPSEEK_API_KEY?.trim()) throw new Error('服务端未配置 DEEPSEEK_API_KEY');
  const results = [];
  let runtimeCalls = 0, transportRetries = 0, lastRuntimeCode;
  const run = async request => {
    runtimeCalls++;
    lastRuntimeCode = undefined;
    try {
      const result = await runCoreMindJson(request, { dataRoot });
      transportRetries += result.runtime.transportRetries || 0;
      return result;
    } catch (error) {
      transportRetries += error.runtime?.transportRetries || 0;
      lastRuntimeCode = error.code;
      throw error;
    }
  };
  async function assess(id, check, { expectation, observations } = {}) {
    const start = performance.now();
    const callsBefore = runtimeCalls;
    const retriesBefore = transportRetries;
    lastRuntimeCode = undefined;
    let reason = '符合预期';
    let failureType;
    try { await check(); }
    catch (error) {
      ({ reason, failureType } = liveFailure(error, lastRuntimeCode));
    }
    const result = { id, trial, expectation, passed: !failureType, failureType, reason, observations, runtimeCalls: runtimeCalls - callsBefore,
      transportRetries: transportRetries - retriesBefore,
      elapsedMs: Math.round(performance.now() - start) };
    results.push(result);
    process.stderr.write(JSON.stringify(result) + '\n');
  }
  await scheduleLiveCases(family, { assess, run });
  return results;
}

export async function scheduleLiveCases(family, { assess, run }) {
  if (!family || family === 'requirement') {
    const materials = [
      { id: 'workload', sourceName: '确认工作量', locator: '生产测算', text: '生成校准清单这一个需求涉及3批校准数据，每批需要8人时。' },
      { id: 'rate', sourceName: '核价单', locator: '核价结果', text: '生成校准清单的已确认人工费率为每人时175元人民币，无其他费用。' },
    ];
    const first = textTurn('initial', '请基于确认工作量和核价单，分析生成校准清单这一项需求。算出总人时和总成本。');
    let firstAnswer;
    async function estimate(messages, expected, previousAnalysis) {
      const result = await analyzeRequirement({ messages, materials, previousAnalysis }, { run });
      const check = () => checkEstimate(result.analysis, expected);
      return { result, check };
    }
    const initialEstimate = { hours: 24, cost: 4200, batches: 3, workloadSource: 'workload' };
    await assess('REQ-amount', async () => {
      const { result, check } = await estimate([first], initialEstimate);
      firstAnswer = result;
      check();
    }, { expectation: '按工作量和实际费率得出 24 人时、4,200 元，并引用两处原文' });
    await assess('REQ-paraphrase', async () => {
      const { check } = await estimate([textTurn('paraphrase', '把生成校准清单作为一项报给研发。按附件算，总共要投多少工、合多少钱？')], initialEstimate);
      check();
    }, { expectation: '换一种问法仍得出 24 人时、4,200 元，引用相同依据' });
    await assess('REQ-follow-up', async () => {
      requireFact(firstAnswer, '前置真实模型答复缺失', '前置回合失败');
      const { check } = await estimate([first, { role: 'assistant', content: firstAnswer.reply },
        textTurn('changed', '本次生成校准清单改成2批，每批仍需8人时，费率沿用。请按更新后的批数重新给出总人时与总成本。')],
      { hours: 16, cost: 2800, batches: 2, workloadSource: 'changed' }, firstAnswer.analysis);
      check();
    }, { expectation: '批数改为两批后得出 16 人时、2,800 元，引用本轮批数和原费率' });
    await assess('REQ-missing-basis', async () => {
      const { analysis } = await analyzeRequirement({ messages: [textTurn('missing', '需要按温区生成交接单，验收看交接单是否包含对应温区。目前没有工作量、人数或单价资料，请评估。')] }, { run });
      requireFact(analysis.requirements.length === 1, '未按单项需求返回');
      const [item] = analysis.requirements;
      requireFact(item.hours === null && item.cost === null && item.people === null, '无依据却填写投入或价格');
      requireFact(item.evidence.some(row => row.sourceId === 'missing' && row.quote.includes('温区')), '业务范围缺少原始引文');
    }, { expectation: '没有投入和费率时留空，并定位已有验收原文' });
  }
  if (!family || family === 'workbench') {
    const records = [
      { id: 'Task-SAMPLE-731', type: 'Task', data: { nameZh: '蓝松校准', description: '原始台账登记29片样片，复验代号为南弦。' } },
      { id: 'Task-SAMPLE-459', type: 'Task', data: { nameZh: '灰杉校准', description: '原始台账登记47片样片，复验代号为北槐。' } },
    ];
    const today = '2026-10-15';
    async function ask(input) {
      const context = createWorkbenchTools({ desk: { today, items: [], reminders: [] }, records });
      return answerWorkbench(input, { ...context, today, visibleIds: new Set(records.map(row => row.id)) }, { run });
    }
    const message = '帮我打开蓝松校准这条任务，查原始台账登记了几片样片？答复里附上对应任务。';
    let first;
    function countAndSource(reply, expected, id) {
      requireFact(amount(reply.message, expected), '数量不符合目标任务的台账');
      requireFact(reply.itemIds.includes(id), '没有返回目标任务的可打开出处');
    }
    await assess('WB-record', async () => { first = await ask({ message }); countAndSource(first, 29, records[0].id); },
      { expectation: '蓝松校准台账为 29 片，引用蓝松任务' });
    await assess('WB-other-record', async () => {
      const reply = await ask({ message: '我核数量想看灰杉校准，原件上的样片数是多少？请附任务记录。' });
      countAndSource(reply, 47, records[1].id);
    }, { expectation: '灰杉校准台账为 47 片，引用灰杉任务' });
    await assess('WB-follow-up', async () => {
      requireFact(first, '前置真实模型答复缺失', '前置回合失败');
      const reply = await ask({ message: '继续看上面那条，告诉我它登记的复验代号并附原任务。', history: [
        { role: 'user', message }, { role: 'assistant', message: first.message, itemIds: first.itemIds },
      ] });
      requireFact(reply.message.includes('南弦') && !reply.message.includes('北槐'), '原任务的复验代号不符');
      requireFact(reply.itemIds.includes(records[0].id), '追问缺少原任务出处');
    }, { expectation: '从上轮蓝松任务追问到复验代号南弦，并保留原任务出处' });
  }
  if (!family || family === 'planning') {
    const source = { project: { id: 'Project-SAMPLE', title: '节拍核验', description: '交付一份节拍对照表。' }, records: [] };
    const first = textTurn('first-plan', '本项目只安排一项任务，任务名称为“核对节拍记录”，预计9人时，交付节拍对照表。请据此拟订任务，并附工时原文。');
    let firstAnswer;
    await assess('PLAN-hours', async () => {
      firstAnswer = await generateProjectPlan({ source, thread: { messages: [first] } }, { run });
      requireFact(firstAnswer.plan.tasks.length === 1, '计划中的任务数不符');
      const [row] = firstAnswer.plan.tasks;
      requireFact(row.hours === 9, '计划的任务工时不符');
      requireFact(row.evidence.some(ref => ref.sourceId === first.id && amount(ref.quote, 9)), '任务工时缺少原文依据');
    }, { expectation: '只生成约定任务，工时为 9 人时并引用工时原文' });
    await assess('PLAN-follow-up', async () => {
      requireFact(firstAnswer?.plan.tasks.length === 1, '前置原任务缺失', '前置回合失败');
      const key = firstAnswer.plan.tasks[0].key;
      const changed = textTurn('edit-plan', '核对节拍记录的工时改成13人时，保留同一个任务和节拍对照表交付物。请修改草稿并引用这一轮。');
      const { plan } = await generateProjectPlan({ source, targetKey: key, thread: { plan: firstAnswer.plan,
        messages: [first, { role: 'assistant', content: firstAnswer.reply }, changed] } }, { run });
      requireFact(plan.tasks.length === 1 && plan.tasks[0].key === key, '追问改变了原任务标识或数量');
      const [row] = plan.tasks;
      requireFact(row.hours === 13, '修改后工时不符');
      requireFact(row.evidence.some(ref => ref.sourceId === changed.id && amount(ref.quote, 13)), '修改缺少本轮工时原文');
    }, { expectation: '保留原任务标识，工时改为 13 人时并引用本轮' });
  }
  if (!family || family === 'evidence' || family === 'wence-date')
    await assessEvidence({ assess, requireFact, run, dateOnly: family === 'wence-date' });
  if (!family || family === 'design') {
    const { assessDesign } = await import('./live-design.mjs');
    await assessDesign({ assess, requireFact, run });
  }
  if (!family || family === 'workflow' || family === 'workflow-change') {
    const { assessWorkflow } = await import('./live-workflow.mjs');
    await assessWorkflow({ assess, requireFact, run, changeOnly: family === 'workflow-change' });
  }
}

export function summarizeLive(trials) {
  const cases = new Map();
  const failures = {};
  const results = trials.flat();
  if (!results.length) throw new Error('没有执行任何真实模型评测题');
  for (const row of results) {
    const item = cases.get(row.id) ?? { id: row.id, expectation: row.expectation, attempts: 0, passed: 0 };
    if (item.expectation !== row.expectation) throw new Error('重复采样的业务预期不一致');
    item.attempts++;
    if (row.passed) item.passed++;
    else failures[row.failureType] = (failures[row.failureType] || 0) + 1;
    cases.set(row.id, item);
  }
  for (const rows of trials) {
    if (rows.length !== cases.size || new Set(rows.map(row => row.id)).size !== cases.size)
      throw new Error('重复采样的案例清单不一致');
  }
  const byCase = [...cases.values()];
  const byFamily = {};
  for (const item of byCase) {
    const family = item.id.split('-')[0];
    const summary = byFamily[family] ??= { cases: 0, stable: 0, attempts: 0, passed: 0 };
    summary.cases++;
    summary.stable += Number(item.passed === trials.length);
    summary.attempts += item.attempts;
    summary.passed += item.passed;
  }
  const times = results.map(row => row.elapsedMs).sort((a, b) => a - b);
  const percentile = rate => times[Math.ceil(times.length * rate) - 1] ?? null;
  const counted = results.every(row => Number.isInteger(row.runtimeCalls) && row.runtimeCalls >= 0);
  return { format: 'rd-agent-live-v2', repeats: trials.length, total: results.length,
    passed: results.filter(row => row.passed).length, cases: cases.size,
    stableCases: byCase.filter(row => row.passed === trials.length).length,
    runtimeCalls: counted ? results.reduce((sum, row) => sum + row.runtimeCalls, 0) : null,
    attemptsWithRuntime: counted ? results.filter(row => row.runtimeCalls > 0).length : null,
    transportRetries: results.reduce((sum, row) => sum + (row.transportRetries || 0), 0),
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), failures, byFamily, byCase, results };
}

function validateLiveOptions(repeats, family) {
  if (family && !['requirement', 'workbench', 'planning', 'evidence', 'design', 'workflow', 'workflow-change', 'wence-date'].includes(family))
    throw new Error('请选择 requirement、workbench、planning、evidence、design、workflow、workflow-change 或 wence-date');
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error('重复轮数应为正整数');
  if (!process.env.DEEPSEEK_API_KEY?.trim()) throw new Error('服务端未配置 DEEPSEEK_API_KEY，本轮未执行真实模型评测');
}

export async function runLiveEvaluation(repeats, family) {
  validateLiveOptions(repeats, family);
  const parent = resolve(tmpdir());
  const dataRoot = await mkdtemp(join(parent, 'rd-agent-live-'));
  try {
    const trials = [];
    // 每次采样使用独立模型目录，各业务组各建隔离库，前置对话也从头执行。
    for (let start = 1; start <= repeats; start += 3) {
      const count = Math.min(3, repeats - start + 1);
      const batch = await Promise.allSettled(Array.from({ length: count }, (_, index) =>
        assessLive(join(dataRoot, String(start + index)), family, start + index)));
      for (const trial of batch) {
        if (trial.status === 'rejected') throw trial.reason;
        trials.push(trial.value);
      }
    }
    return summarizeLive(trials);
  } finally {
    if (dirname(dataRoot) === parent && basename(dataRoot).startsWith('rd-agent-live-')) await rm(dataRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: {
    out: { type: 'string' }, family: { type: 'string' }, repeats: { type: 'string', default: '1' },
  } });
  const repeats = Number(values.repeats);
  validateLiveOptions(repeats, values.family);
  const destination = values.out && await open(values.out, 'wx', 0o600);
  try {
    const report = await runLiveEvaluation(repeats, values.family);
    const json = JSON.stringify(report, null, 2) + '\n';
    if (destination) await destination.writeFile(json, 'utf8');
    process.stdout.write(json);
    if (report.passed !== report.total) process.exitCode = 1;
  } finally {
    await destination?.close();
  }
}
