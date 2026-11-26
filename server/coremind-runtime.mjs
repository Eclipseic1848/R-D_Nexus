import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatSession, CoreMindRuntime, parseAndValidate } from 'coremind-ai';

const version = '1.4.0';
export const coreMindModel = 'deepseek-flash';
// 此 Windows 环境的 AppData 不允许 CoreMind 会话所需的同卷硬链接。
const previewStateRoot = process.platform === 'win32' ? resolve(homedir(), '.rd-center-preview', 'coremind')
  : resolve(process.env.XDG_STATE_HOME || resolve(homedir(), '.local', 'state'), 'rd-center-preview', 'coremind');
const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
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
  const detail = `${outcome.error?.code || ''} ${outcome.error?.message || ''} ${outcome.finishReason || ''}`;
  const safeDetail = (secret ? detail.replaceAll(secret, '[已隐藏]') : detail)
    .replace(/\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]+/giu, '[已隐藏]');
  const cause = new Error(safeDetail.trim().slice(0, 1000) || outcome.status || 'CoreMind 运行异常');
  const error = (status, message) => runError(status, message, cause);
  if (outcome.status === 'timeout' || /timeout|timed out/iu.test(detail)) {
    return error(504, '本轮处理超时，请重试。');
  }
  if (/\b(?:401|402|403)\b|secret_reference_unresolved/iu.test(detail)) {
    return error(503, '助手服务暂不可用，请联系管理员。');
  }
  if (/\b429\b|rate_limit/iu.test(detail)) return error(503, '助手服务繁忙，请稍后重试。');
  if (outcome.status === 'paused') return error(409, '本轮处理已暂停，请重新发送。');
  return error(502, '本轮处理未完成，请重试。');
}

function parsedReply(turn, assistantId) {
  const messages = turn.run.messages.get(assistantId) ?? [];
  const lastInput = messages.findLastIndex(item => item.role === 'user');
  const content = messages.slice(lastInput + 1).findLast(item => item.role === 'assistant')?.content;
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('')
      : '';
  try {
    const source = text.trim();
    const fenced = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/iu.exec(source);
    const value = JSON.parse(fenced?.[1] ?? source);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // 完成状态之外仍要检查业务产物格式。
  }
  return null;
}

export async function runCoreMindJson({
  assistantId, sessionId, systemPrompt, input, skills = [], tools = /** @type {import('coremind-ai').CoreMindToolDefinition[]} */ ([]),
}, { apiKey = process.env.DEEPSEEK_API_KEY, baseUrl, dataRoot = stateRoot() } = {}) {
  if (!apiKey?.trim() && !baseUrl) throw runError(503, '助手服务暂不可用，请联系管理员。', new Error('DeepSeek API 密钥未配置'));
  const id = hash(`${assistantId}\0${sessionId || randomUUID()}`).slice(0, 32);
  const workspace = resolve(dataRoot, id);
  await mkdir(workspace, { recursive: true });
  const selectedSkills = await publishRunSkills(workspace, skills);
  const toolNames = new Set(tools.filter(tool => tool.effect?.operations.length === 1
    && tool.effect.operations[0] === 'read').map(tool => tool.name));
  if (tools.length !== toolNames.size) throw runError(500, '此助手的业务工具配置无效。');
  const instructions = selectedSkills.size
    ? `${systemPrompt}\n已授权的办理方法通过 load_skill 按需读取。适用时必须先读取对应 Skill，再按其步骤办理。最终回复只返回一个 JSON 对象。`
    : systemPrompt;
  let turn, resumed, value;
  const events = [];
  try {
    const config = parseAndValidate({
      schemaVersion: 2,
      name: assistantId,
      provider: {
        id: baseUrl ? 'local-business-probe' : 'deepseek',
        model: coreMindModel,
        ...(baseUrl ? { baseUrl, contextWindow: 128_000, maxTokens: 8000 } : { apiKeyEnv: 'DEEPSEEK_API_KEY' }),
      },
      agents: { [assistantId]: { systemPrompt: instructions, tools: [], skills: [...selectedSkills.keys()] } },
      defaultAgent: assistantId,
      options: { maxTokens: 7000, temperature: 0.2, thinkingLevel: 'off' },
      permissions: { mode: 'ask', workspaceOnly: true, network: 'deny' },
      runtime: { ...(assistantId === 'wence'
        ? { maxTurns: 16, maxSteps: 32, maxToolCalls: 24 }
        : { maxTurns: 6, maxSteps: 10, maxToolCalls: 8 }), maxRetries: 0, runTimeoutMs: 90_000 },
      session: { enabled: true },
    }).config;
    const runtime = await CoreMindRuntime.create({
      config, configDir: workspace, cwd: workspace, sessionId: id,
      env: apiKey ? { DEEPSEEK_API_KEY: apiKey.trim() } : {}, toolEnv: {},
      toolDefinitions: tools,
      approveTool: async request => toolNames.has(request.tool) || request.tool === 'load_skill' ? 'allow' : 'deny',
    });
    resumed = runtime.resumedContextLength > 0;
    const session = new ChatSession(runtime, assistantId);
    for (const message of [
      JSON.stringify(input),
      '请重新返回刚才那项业务结果。按原请求保留字段、结论和引用，只输出一个完整的 JSON 对象，核对每个数组和对象都已闭合。',
    ]) {
      turn = await session.chat(message);
      if (turn.run.outcome.status !== 'succeeded') break;
      events.push(...turn.events);
      value = parsedReply(turn, assistantId);
      if (value) break;
    }
  } catch (error) {
    throw failedRun({ error }, apiKey?.trim());
  }
  if (turn.run.outcome.status !== 'succeeded') throw failedRun(turn.run.outcome, apiKey?.trim());
  if (!value) throw runError(502, '本轮结果不完整，请重试。');
  const calls = new Map(events.filter(event => event.type === 'tool_call').map(event => [event.callId, event]));
  const results = events.filter(event => event.type === 'tool_result' && !event.isError);
  const loaded = new Set(results.filter(event => event.tool === 'load_skill')
    .map(event => calls.get(event.callId)?.args?.id));
  return {
    value,
    runtime: {
      framework: 'CoreMind', version, model: coreMindModel, sessionId: id,
      runId: turn.run.runId, resumed,
      skillLoads: [...loaded].map(skillId => selectedSkills.get(skillId)).filter(Boolean),
      toolResults: results.filter(event => toolNames.has(event.tool))
        .map(event => ({ name: event.tool, callId: event.callId })),
    },
  };
}
