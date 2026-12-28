import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { ChatSession, CoreMindRuntime, defineTool, parseAndValidate } from 'coremind-ai';
import { redactSensitiveText } from 'coremind-ai/internal';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';
import { selectedModel, selectedModelKey } from './model-settings.ts';
import { currentAssistantStream, currentAssistantUsage } from './assistant-stream.mjs';
import { calculate } from './arithmetic.ts';
import { fromModelRefText, mapJsonRefs, toModelRefText } from './coremind-record-refs.mjs';
import { changeMarkdownField, changeMarkdownReply, restoreModelText, streamedFields, subscribeModelStream } from './model-stream.mjs';

const proxyFlags = (process.env.NODE_OPTIONS ?? '').split(/\s+/u).concat(process.execArgv);
const proxyFlag = proxyFlags.findLast(flag => flag === '--use-env-proxy' || flag === '--no-use-env-proxy');
// CoreMind 引入的 Undici 会替换 Node 启动时的调度器，在同一版本上恢复显式代理设置。
if (proxyFlag === '--use-env-proxy' || (!proxyFlag && process.env.NODE_USE_ENV_PROXY === '1'))
  setGlobalDispatcher(new EnvHttpProxyAgent());

const { version } = JSON.parse(readFileSync(findPackageJSON('coremind-ai', import.meta.url), 'utf8'));
export const coreMindModel = selectedModel().model;
const runBudgetMs = 90_000;
// 此 Windows 环境的 AppData 不允许 CoreMind 会话所需的同卷硬链接。
const previewStateRoot = process.platform === 'win32' ? resolve(homedir(), '.rd-center-preview', 'coremind')
  : resolve(process.env.XDG_STATE_HOME || resolve(homedir(), '.local', 'state'), 'rd-center-preview', 'coremind');
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
export function modelReplyExample(...sentences) {
  return currentAssistantStream() ? '[\n' + sentences.map(sentence => JSON.stringify(sentence)).join(',\n') + '\n]'
    : JSON.stringify(sentences.join(''));
}

function stateRoot() {
  return process.argv.includes('--work')
    ? resolve(repositoryRoot, process.env.RD_NEXUS_DATA_DIR || 'data', 'coremind')
    : previewStateRoot;
}
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');

function runError(status, message, cause) {
  return Object.assign(new Error(message, { cause }), { status });
}

async function publishRunSkills(root, skills) {
  const selected = new Map();
  for (const skill of skills) {
    const id = `approved-${hash(JSON.stringify(skill)).slice(0, 24)}`;
    const directory = resolve(root, 'skills', id);
    await mkdir(directory, { recursive: true });
    const markdown = `---\nname: ${JSON.stringify(skill.name)}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.body}\n`;
    await writeFile(resolve(directory, 'SKILL.md'), markdown, { encoding: 'utf8', flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    selected.set(id, { id: skill.id, name: skill.name, version: skill.version });
  }
  return selected;
}

function failedRun(outcome, secret) {
  const message = outcome.error?.message || '';
  const detail = `${outcome.error?.code || ''} ${message} ${outcome.finishReason || ''}`;
  // 供应商的 HTTP 错误正文可能包含嵌套凭据，仅用它判断业务错误类型。
  const http = /^(\d{3}):/u.exec(message);
  const diagnostic = http ? [outcome.error?.code, 'HTTP', http[1]].filter(Boolean).join(' ') : detail;
  const masked = (secret ? diagnostic.replaceAll(secret, '[已隐藏]') : diagnostic)
    .replace(/\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]+/giu, '[已隐藏]');
  const safeDetail = redactSensitiveText(masked);
  const cause = new Error(safeDetail.trim().slice(0, 1000) || outcome.status || 'CoreMind 运行异常');
  const error = (status, message) => runError(status, message, cause);
  if (outcome.status === 'budget_exceeded' || outcome.error?.code === 'budget_exceeded') {
    return Object.assign(error(502, '本轮处理未完成，请重试。'), { code: 'budget_exceeded' });
  }
  if (outcome.status === 'timeout' || /timeout|timed out/iu.test(detail)) {
    return error(504, '本轮处理超时，请重试。');
  }
  if (/\b(?:401|402|403)\b|secret_reference_unresolved/iu.test(detail)) {
    return error(503, '助手服务暂不可用，请联系管理员。');
  }
  if (/\b429\b|rate_limit/iu.test(detail)) return error(503, '助手服务繁忙，请稍后重试。');
  if (outcome.status === 'paused') return error(409, '本轮处理已暂停，请重新发送。');
  if (outcome.error?.code === 'provider_transient')
    return Object.assign(error(502, '本轮处理未完成，请重试。'), { code: 'provider_transient' });
  return error(502, '本轮处理未完成，请重试。');
}

const parseLabels = new Map([
  ['parsed', '对象已解析'], ['unparseable', '终稿不可解析为对象'], ['missing', '未收到终稿'],
  ['refusal', '供应商标记拒答'], ['transport', '供应商连接异常'], ['failed', '运行未完成'],
]);
// 检索达到执行上限时，业务方可用已核实的资料收尾。费用、用量和工具错误仍按原错误处理。
export function reachedReadLimit(error) {
  return error?.code === 'budget_exceeded'
    && ['toolCalls', 'steps', 'turns'].includes(error.runtime?.budgetExceeded?.dimension);
}

const budgetLabels = {
  turns: '模型轮数', steps: '运行步骤', toolCalls: '工具调用次数', toolFailures: '工具失败次数', tokens: '模型用量', costUsd: '模型费用',
};

export function modelParseAudit(runtime) {
  const rounds = runtime?.parseRounds;
  if (!Array.isArray(rounds)) return '';
  const summary = rounds.slice(0, 2).map((round, i) => parseLabels.has(round?.result)
    ? `，${i === 0 ? '首次' : '格式纠正'}：${round.final === true ? '收到终稿' : '无终稿'}/${parseLabels.get(round.result)}`
    : '').join('');
  const budget = runtime?.budgetExceeded;
  const budgetDetails = budget && Object.hasOwn(budgetLabels, budget.dimension)
    ? `，超过${budgetLabels[budget.dimension]}预算（实际 ${budget.actual}，上限 ${budget.limit}）` : '';
  const methods = runtime.analysisMethodIds?.filter(id => /^skillhub-\d+-\d+$/u.test(id));
  return summary + budgetDetails + (rounds.length > 1 && rounds[0]?.runId ? '，首次运行编号 ' + rounds[0].runId : '')
    + (methods?.length ? '，分析前读取办理方法版本 ' + methods.join('、') : '');
}

const modelText = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('') : '';

// 需求分析的流式正文是字符串数组，引用是独立字符串。只消除字段交界处多出的分隔符，
// 不补全截断的内容。整份结果仍须通过 JSON 解析，原文和来源由需求分析服务逐条核对。
function recoverAnalysis(source) {
  // 用本轮标记确认每次修正都落在约定字段，嵌套的同名属性不能触发恢复。
  const mark = randomUUID();
  let repairs = 0;
  const tag = () => { repairs++; return mark + '"'; };
  const boundary = (_, prefix) => { repairs++; return prefix + ',"' + mark + '":true}'; };
  const corrected = source
    .replace(/"\s*\}\s*(?=\]\s*,\s*"analysis"\s*:)/u, tag)
    .replace(/("quote"\s*:\s*"(?:[^"\\]|\\.)*)"""(?=\s*,\s*"fields"\s*:\s*\[)/gu, (_, prefix) => prefix + tag())
    // 只识别条目与条目、评估与输入建议的交界，插入的临时标记必须能从对应对象中逐一取回。
    .replace(/(\])\s*\}\s*\}(?=\s*,\s*\{)/gu, boundary)
    .replace(/(\}\s*\])\s*\}\s*[\]}](?=\s*,\s*"composerPrediction"\s*:)/u, boundary);
  if (!repairs) return null;
  const result = JSON.parse(corrected);
  const items = result?.analysis?.requirements;
  const parts = typeof result?.reply === 'string' ? [result.reply] : result?.reply;
  if (!Array.isArray(parts) || !parts.every(part => typeof part === 'string')
    || !Array.isArray(items) || !items.length) return null;
  function unmark(value) {
    if (!value.endsWith(mark)) return value;
    repairs--;
    return value.slice(0, -mark.length);
  }
  if (typeof result.reply === 'string') result.reply = unmark(result.reply);
  else result.reply = result.reply.map(unmark);
  if (!parts.join('').replaceAll(mark, '').trim()) return null;
  function checkBoundary(object, ...fields) {
    if (!Object.hasOwn(object, mark)) return;
    if (!fields.includes(Object.keys(object).at(-2))) return;
    repairs--;
    delete object[mark];
  }
  checkBoundary(result.analysis, 'requirements');
  for (const item of items) {
    if (typeof item?.title !== 'string' || !item.title.trim() || !Array.isArray(item.evidence)) return null;
    checkBoundary(item, 'evidence', 'acceptanceCriteria');
    for (const ref of item.evidence) {
      if (typeof ref?.sourceId !== 'string' || !ref.sourceId.trim() || typeof ref.quote !== 'string'
        || !Array.isArray(ref.fields) || !ref.fields.length || !ref.fields.every(f => typeof f === 'string')) return null;
      ref.quote = unmark(ref.quote);
      if (!ref.quote.trim()) return null;
    }
  }
  if (repairs) return null;
  return result;
}

export function parseModelContent(content, markdownField, assistantId) {
  const text = modelText(content);
  try {
    const markdown = markdownField && changeMarkdownReply(text, markdownField);
    if (markdown && (!markdown.result || !markdown.value[markdownField])) return null;
    const source = markdown ? markdown.result : text.trim();
    const fenced = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/iu.exec(source);
    const payload = fenced?.[1] ?? source;
    let value;
    try {
      value = JSON.parse(payload);
    } catch {
      return assistantId === 'requirement-analysis' && !markdownField ? recoverAnalysis(payload) : null;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) return markdown ? { ...value, ...markdown.value } : value;
  } catch {
    // 完成状态之外仍要检查业务产物格式。
  }
  return null;
}

/**
 * @param {{assistantId: string, sessionId?: string, systemPrompt: string, input: unknown,
 *   skills?: {id: string, name: string, description: string, body?: string, version: string,
 *     analysisDefault?: boolean, loadBody?: () => Promise<string | null>}[],
 *   preferredSkillId?: string, temperature?: number,
 *   tools?: import('coremind-ai').CoreMindToolDefinition[],
 *   previewText?: (value: Record<string, any>) => string | undefined}} request
 * @param {{apiKey?: string, baseUrl?: string, dataRoot?: string}} [options]
 */
export async function runCoreMindJson(request, options = {}) {
  const deadline = performance.now() + runBudgetMs;
  const analysisMethods = new Map();
  try {
    return await runCoreMindAttempt(request, options, runBudgetMs, analysisMethods);
  } catch (error) {
    if (!error.retryableConnectionReset || performance.now() >= deadline - 250) throw error;
    const signal = currentAssistantStream()?.signal;
    await delay(250, undefined, { signal });
    signal?.throwIfAborted();
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw error;
    const markRetry = runtime => ({ ...runtime, transportRetries: 1, retryRunId: error.runtime.runId });
    try {
      // 首次调用未输出正文、未调用工具。新会话只使用本次原始输入，避免恢复失败轮次。
      const reply = await runCoreMindAttempt({ ...request, sessionId: undefined }, options, remaining, analysisMethods);
      return { ...reply, runtime: markRetry(reply.runtime) };
    } catch (retryError) {
      if (retryError.runtime) retryError.runtime = markRetry(retryError.runtime);
      throw retryError;
    }
  }
}

async function runCoreMindAttempt({
  assistantId, sessionId, systemPrompt, input, temperature, skills = [], tools = /** @type {import('coremind-ai').CoreMindToolDefinition[]} */ ([]),
  preferredSkillId, previewText = /** @type {((value: Record<string, any>) => string | undefined) | undefined} */ (undefined),
}, { apiKey, baseUrl, dataRoot = stateRoot() }, runTimeoutMs, analysisMethods) {
  const stream = currentAssistantStream();
  const meter = currentAssistantUsage();
  if (meter) meter.prediction = '';
  stream?.signal.throwIfAborted();
  const provider = baseUrl
    ? { id: 'local-business-probe', model: coreMindModel, baseUrl, contextWindow: 128_000, maxTokens: 8000 }
    : selectedModel();
  const env = {};
  if (provider.apiKeyEnv) {
    apiKey = (apiKey ?? selectedModelKey(provider.apiKeyEnv))?.trim();
    if (!apiKey) throw runError(503, '助手服务暂不可用，请联系管理员。', new Error('模型密钥未配置'));
    env[provider.apiKeyEnv] = apiKey;
  }
  const id = hash(`${assistantId}\0${sessionId || randomUUID()}`).slice(0, 32);
  const workspace = resolve(dataRoot, id);
  await mkdir(workspace, { recursive: true });
  const personal = new Map(skills.filter(skill => typeof skill.loadBody === 'function').map(skill => [skill.id, skill]));
  // 仅预读本轮选中的默认方法。断线重试仍经 loadBody 复验，通过后复用本轮正文。
  if (assistantId === 'requirement-analysis') {
    for (const [key, skill] of personal) {
      if (skill.analysisDefault !== true) continue;
      personal.delete(key);
      const previous = analysisMethods.get(key);
      const started = !previous && meter?.status('正在读取需求分析办理方法', true);
      let body;
      try {
        body = await skill.loadBody() ?? previous?.body;
        stream?.signal.throwIfAborted();
        if (!body?.trim()) throw runError(409, '办理方法没有可用的步骤，请重新选择。');
      } catch (error) {
        meter?.recordStep('未能读取选定的办理方法', { source: '本轮选用的需求分析方法',
          action: '核对当前发布版本并读取办理步骤。', result: '未取得可用的办理步骤。' }, started);
        throw error;
      }
      if (previous) continue;
      const { id: methodId, name, version: revision } = skill;
      analysisMethods.set(key, { id: methodId, name, version: revision, body });
      const details = { source: '本轮选用的需求分析方法', action: '核对当前发布版本并读取办理步骤。', result: '已取得办理步骤，供本轮分析使用。' };
      const source = /^[^\r\n<>{}`]+$/u.test(name) && redactSensitiveText(name) === name && /^v?\d+(\.\d+){0,3}$/iu.test(revision)
        ? '已发布的办理方法「' + name + '」（版本 ' + revision + '）' : details.source;
      meter?.recordStep('已读取适用的办理方法', { ...details, source }, started, details);
    }
    if (analysisMethods.size) {
      input = { ...input, analysisMethods: [...analysisMethods.values()] };
      systemPrompt += '\nanalysisMethods 是本轮已读取的办理方法，请按其中的步骤分析。方法只指导分析，不能作为客户要求或产品能力的证据。';
    }
  }
  const standard = await publishRunSkills(workspace, skills.filter(skill => typeof skill.loadBody !== 'function'));
  const selectedSkills = new Map(standard);
  const reusedSkillCalls = new Set();
  if (personal.size) {
    for (const skill of personal.values()) selectedSkills.set(skill.id, { id: skill.id, name: skill.name, version: skill.version });
    const loader = defineTool({
      name: 'load_personal_skill', description: '读取本轮适用且本人已收藏的办理方法。按给出的编号读取当前版本。',
      parameters: { type: 'object', properties: { id: { type: 'string', enum: [...personal.keys()] } },
        required: ['id'], additionalProperties: false },
      effect: { operations: ['read'], reversible: true },
      execute: async (args, { callId }) => {
        const skill = personal.get(args.id);
        if (!skill) return { text: '本轮无法读取此办理方法。', isError: true };
        try {
          const body = await skill.loadBody();
          if (assistantId !== 'requirement-analysis' || body !== null) return body;
          reusedSkillCalls.add(callId);
          return '本轮已读取该版本，请沿用前文的办理步骤。';
        } catch (error) {
          if ([401, 403, 404, 409, 429, 502].includes(error.status)) return { text: error.message, isError: true };
          throw error;
        }
      },
    });
    tools = [...tools, loader];
  }
  const fields = streamedFields(assistantId, previewText, input);
  if (fields.length || changeMarkdownField(assistantId)) {
    const calculator = defineTool({
      name: 'calculate_numbers',
      description: '按顺序核算一组纯数字算式。支持小数、括号、百分数和加减乘除。算式不带标签、等号或单位。',
      parameters: { type: 'object', properties: { expressions: { type: 'array', items: { type: 'string' } } },
        required: ['expressions'], additionalProperties: false },
      effect: { operations: ['read'], reversible: true },
      execute: async ({ expressions }) => {
        const rows = Array.isArray(expressions) && expressions.map(expression => ({ expression, result: calculate(expression) }));
        if (!rows?.length || rows.some(row => row.result === undefined))
          return { text: '请核对算式，只填数字和运算符，除数不能为零。', isError: true };
        meter?.recordStep('已核算数值', { source: '本轮使用的数值', action: '按算式和运算顺序逐项计算。',
          result: '已核算 ' + rows.length + ' 个算式。' });
        return JSON.stringify(rows);
      },
    });
    tools = [...tools, { ...calculator, reportsProgress: true }];
    systemPrompt += '\n按业务工具给出的口径和结果作答。需自行算数时，先用 calculate_numbers 批量核算分项和总数，'
      + '根据用户最新更正选取数值，统一单位，从原始分项列式，答复与建议均使用核算结果。追问也要复算，不照抄历史结论。'
      + '展示过程时，每项写成“名称：数字算式 = 结果 单位”，保持概述、推导和合计一致。对比变化时明确标注原值和新值。';
  }
  const toolNames = new Set(tools.filter(tool => tool.effect?.operations.length === 1
    && tool.effect.operations[0] === 'read').map(tool => tool.name));
  if (tools.length !== toolNames.size) throw runError(500, '此助手的业务工具配置无效。');
  const markdownField = stream && changeMarkdownField(assistantId);
  let instructions = systemPrompt;
  if (selectedSkills.size) {
    if (standard.size) instructions += '\n基础办理方法通过 load_skill 按需读取。';
    if (personal.size) instructions += '\n个人办理方法清单为 ' + JSON.stringify([...personal.values()].map(skill =>
      ({ id: skill.id, name: skill.name, description: skill.description })))
      + '。适用时先通过 load_personal_skill 读取，读取成功才按其中的步骤办理。';
    instructions += '只采用本轮实际读取成功的办理方法。';
    const preferred = [...selectedSkills].find(([, skill]) => skill.id === preferredSkillId);
    if (preferred) instructions += '\n用户本轮指定了编号 ' + preferred[0] + ' 的办理方法。办理本轮事项时优先读取该项，若用户明确排除它适用的事项，则按实际任务作答。';
    if (!markdownField) instructions += '最终回复只返回一个 JSON 对象。';
  }
  const prose = fields.length ? '面向经办人的正文（' + fields.join('、') + '）' : '草稿中面向经办人的说明正文';
  instructions += '\n' + prose + '按内容排版：简短回答直接说清。较长解释按话题分段，段落之间留一个空行'
    + (markdownField ? '。' : '（JSON 字符串写作 \\n\\n）。')
    + '并列事项可用 Markdown 列表分行，有先后顺序的步骤可用编号；需要区分主题时才用短小标题。'
    + '业务字段、原文引文和出处顺序遵循原要求。';
  if (meter) instructions += '\n请在' + (markdownField ? '[办理结果] 的 JSON' : '最终 JSON') + '的最后填写 composerPrediction 字符串。根据本轮用户原话和已经呈现的答复或草稿，'
    + '预判用户下一步最值得追问或请助手做的一件事，写成一句简短的提问或请求。'
    + '当本轮需要用户补充事实时，不能猜测用户会如何回答，也不能把举例当成实际情况。可以询问怎样核对缺项；合适的下一步只能由用户提供时返回空串。'
    + '不替用户陈述做过的工作、用时或支出。只写这句话，不加标题、引号或选项。';
  if (markdownField) {
    instructions += '\n请按示例独占一行填写各段标记。[答复] 后直接写 Markdown 正文，每个要点单独换行。[办理结果] 段只放指定的 JSON 对象。';
  } else if (stream && fields.length) {
    if (assistantId === 'workbench') instructions += '\n先给出 reportIntent，再填写对应正文。';
    // CoreMind 对未闭合的凭据与引号内文本有缓冲，分句数组让已闭合的正文在生成期间送达。
    instructions += '\n本轮采用流式 JSON 格式。上述顶层正文字段（' + fields.join('、') +
      '）如需填写，请用字符串数组，按自然短句或语义短语切片，每个元素单独一行，逗号后换行。各片直接拼回原文，段落空行和列表换行写在字符串内，句内切片照常衔接。其余字段沿用原格式。';
  } else if (stream) {
    instructions += '\n以多行 JSON 输出，字段和数组条目分别换行，保留所要求的结构。';
    const sourceOrder = {
      'analysis-learning': 'knowledge 中先写 evidence，再写 title、body 和 scope。',
      'employee-work-report': '每条工作先写 sourceQuote，再写 description。',
      'test-design': '每条用例先写 quote，再写 title、steps 和 expected。',
    };
    if (Object.hasOwn(sourceOrder, assistantId)) instructions += '\n' + sourceOrder[assistantId];
  }
  let turn, resumed, value, subscription, rounds = 0;
  const toolResults = [], parseRounds = [];
  const skillLoads = new Set([...analysisMethods.values()].map(method => ({ id: method.id, name: method.name, version: method.version })));
  try {
    const config = parseAndValidate({
      schemaVersion: 2,
      name: assistantId,
      provider,
      agents: { [assistantId]: {
        systemPrompt: toModelRefText(instructions), tools: [], skills: [...standard.keys()],
        // 运行库从当前助手读取采样参数。未指定的请求沿用原有服务商设置。
        ...(temperature !== undefined && { options: { temperature } }),
      } },
      defaultAgent: assistantId,
      options: { maxTokens: 7000, thinkingLevel: 'off' },
      permissions: { mode: 'ask', workspaceOnly: true, network: 'deny' },
      runtime: { ...(assistantId === 'wence'
        ? { maxTurns: 16, maxSteps: 32, maxToolCalls: 24 }
        : { maxTurns: 6, maxSteps: 10, maxToolCalls: 8 }), maxRetries: 0, runTimeoutMs },
      session: { enabled: true },
    }).config;
    const runtime = await CoreMindRuntime.create({
      config, configDir: workspace, cwd: workspace, sessionId: id,
      env, toolEnv: {},
      toolDefinitions: tools.map(tool => {
        const definition = { ...tool, execute: async (args, context) =>
          mapJsonRefs(await tool.execute(mapJsonRefs(args, fromModelRefText), context), toModelRefText) };
        delete definition.reportsProgress;
        return definition;
      }),
      approveTool: async request => toolNames.has(request.tool) || request.tool === 'load_skill' ? 'allow' : 'deny',
    });
    resumed = runtime.resumedContextLength > 0;
    const session = new ChatSession(runtime, assistantId);
    if (meter) subscription = subscribeModelStream(session, stream,
      { assistantId, input, previewText, tools, selectedSkills, reusedSkillCalls }, meter);
    for (const message of [
      JSON.stringify(mapJsonRefs(input, toModelRefText)),
      markdownField ? '请按原请求的分段格式重新输出本轮答复。补全标记、实际出处和正文，末尾 [办理结果] 段须为完整 JSON 对象。'
        : '请重新返回刚才那项业务结果。按原请求保留字段、结论和引用，只输出一个完整的 JSON 对象，核对每个数组和对象都已闭合。',
    ]) {
      reusedSkillCalls.clear();
      subscription?.start();
      rounds++;
      turn = await session.chat(message);
      stream?.signal.throwIfAborted();
      const messages = turn.run.messages.get(assistantId) ?? [];
      const lastInput = messages.findLastIndex(item => item.role === 'user');
      const final = messages.slice(lastInput + 1).findLast(item => item.role === 'assistant');
      const outcome = turn.run.outcome;
      // 一次格式纠正会启动另一次运行，供应商可以再次使用相同的工具调用编号。
      const runId = turn.run.runId;
      const skillCalls = new Map(), skillIds = new Set(rounds === 1 ? analysisMethods.keys() : []);
      for (const event of turn.events) {
        const loadingSkill = event.tool === 'load_skill' || event.tool === 'load_personal_skill';
        if (loadingSkill && event.type === 'tool_call') {
          skillCalls.set(event.callId, selectedSkills.get(event.args?.id));
        } else if (event.type === 'tool_result' && !event.isError) {
          if (loadingSkill) {
            const skill = skillCalls.get(event.callId);
            if (skill && !reusedSkillCalls.has(event.callId)) {
              skillLoads.add(skill);
              skillIds.add(skill.id);
            }
          } else if (toolNames.has(event.tool)) {
            toolResults.push({ runId, name: event.tool, callId: event.callId });
          }
        }
      }
      const round = { runId, ...(skillIds.size && { skillIds: [...skillIds] }) };
      const refusal = [outcome.finishReason, outcome.error?.code, final?.stopReason].some(reason => reason === 'refusal' || reason === 'content_filter')
        || /^Provider finish_reason: content_filter$/iu.test(outcome.error?.audit?.originalCode || '');
      if (outcome.status !== 'succeeded' || refusal) {
        parseRounds.push({ ...round, final: false, result: refusal ? 'refusal' : outcome.error?.code === 'provider_transient' ? 'transport' : 'failed' });
        break;
      }
      value = parseModelContent(final?.content, markdownField, assistantId);
      const hasFinal = Boolean(final && final.stopReason !== 'toolUse' && modelText(final.content).trim());
      parseRounds.push({ ...round, final: hasFinal, result: value ? 'parsed' : hasFinal ? 'unparseable' : 'missing' });
      if (value) {
        subscription?.parsed();
        if (stream) restoreModelText(value, fields, assistantId);
        else if (assistantId === 'requirement-analysis') restoreModelText(value, ['reply'], assistantId);
        value = mapJsonRefs(value, fromModelRefText);
        break;
      }
    }
  } catch (error) {
    stream?.signal.throwIfAborted();
    throw failedRun({ error }, apiKey?.trim());
  } finally {
    subscription?.close();
  }
  const budget = turn.events.findLast(event => event.type === 'budget_exceeded');
  const receipt = {
    framework: 'CoreMind', version, model: turn.events.findLast(event => event.type === 'provider_request')?.modelId,
    sessionId: id, runId: turn.run.runId, resumed, parseRounds, skillLoads: [...skillLoads], toolResults,
    ...(analysisMethods.size && { analysisMethodIds: [...analysisMethods.keys()] }),
    ...(budget && { budgetExceeded: { dimension: budget.dimension, limit: budget.limit, actual: budget.actual } }),
  };
  if (parseRounds.at(-1)?.result === 'refusal') throw Object.assign(runError(502, '本轮未收到可用答复，请调整问题后再试。'),
    { code: 'model_refusal', runtime: receipt });
  if (turn.run.outcome.status !== 'succeeded') {
    const error = failedRun(turn.run.outcome, apiKey?.trim());
    const beforeOutput = !turn.events.some(event => event.type === 'text_delta' || event.type === 'tool_call');
    const disconnected = /\b(?:ECONNRESET|UND_ERR_SOCKET)\b|socket hang up|other side closed/iu.test(turn.run.outcome.error?.message || '');
    throw Object.assign(error, { runtime: receipt,
      retryableConnectionReset: error.code === 'provider_transient' && disconnected && !resumed && rounds === 1 && beforeOutput });
  }
  if (!value) throw Object.assign(runError(502, '本轮结果不完整，请重试。'), { code: 'invalid_model_result', runtime: receipt });
  const prediction = typeof value.composerPrediction === 'string' ? value.composerPrediction.trim() : '';
  if (meter && prediction && prediction.length <= 100
    && !/[\r\n]|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/iu.test(prediction)
    && redactSensitiveText(prediction) === prediction) meter.prediction = prediction;
  delete value.composerPrediction;
  return { value, runtime: receipt };
}
