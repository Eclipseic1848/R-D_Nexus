import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { modelChoices, testScope, type ModelSelection, type ModelSettings, type ModelTest, type ModelUpdate, type Provider } from '../../shared/assistants/model-settings.ts';
import { createModelCredentials, keyNames, reject } from './model-credentials.ts';

const defaults: ModelSelection = {
  active: 'deepseek', deepseek: modelChoices.deepseek[0], qwen: modelChoices.qwen[0], workspace: '', revision: 0,
};
const requestModel = new AsyncLocalStorage<() => { selection: ModelSelection; key?: string }>();

function qwenBase(workspace: string) {
  // 业务空间只参与拼接百炼北京地域域名，浏览器不能指定密钥发送地址。
  const host = workspace ? workspace + '.cn-beijing.maas.aliyuncs.com' : 'dashscope.aliyuncs.com';
  return 'https://' + host + '/compatible-mode/v1';
}

export function selectedModel() {
  const { active, deepseek, qwen, workspace } = requestModel.getStore()?.().selection ?? defaults;
  if (active === 'deepseek') return { id: active, model: deepseek, apiKeyEnv: keyNames.deepseek };
  return { id: 'alibaba-model-studio', model: qwen, apiKeyEnv: keyNames.qwen,
    // Qwen4-Max 默认开启思考。声明百炼开关格式，使 SDK 传递研枢的 thinkingLevel 设置。
    ...(qwen === 'qwen4-max' && { thinkingFormat: 'qwen' as const }),
    baseUrl: qwenBase(workspace), contextWindow: 131072, maxTokens: 8192 };
}

export function selectedModelKey(name: string) {
  const current = requestModel.getStore()?.();
  return current ? current.key : process.env[name];
}

function checkWorkspace(workspace: string) {
  if (typeof workspace !== 'string' || (workspace && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(workspace)))
    reject(400, '请填写百炼业务空间 ID，使用小写字母、数字和短横线。');
}

async function testConnection({ provider, model, workspace }: ModelTest, key: string) {
  const deepseek = provider === 'deepseek';
  const base = deepseek ? 'https://api.deepseek.com' : qwenBase(workspace);
  const signal = AbortSignal.timeout(25_000);
  // 仅向正式接入点发起一次固定短问答，不跟随跳转，不使用任何会话资料。
  try {
    const response = await fetch(base + '/chat/completions', {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with OK.' }], max_tokens: 16,
        ...(deepseek ? { thinking: { type: 'disabled' } } : { enable_thinking: false }) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status)) reject(422, '请核对 API Key、模型权限或业务空间。');
      if ([402, 429].includes(response.status)) reject(422, '请核对服务商余额、额度或请求频率。');
      reject(422, '服务商未接受请求，请核对型号和服务状态。');
    }
    const content = (await response.json())?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) reject(422, '没有收到模型的文字回复，请核对模型配置。');
  } catch (error) {
    if ((error as { status?: number }).status === 422) throw error;
    reject(502, signal.aborted ? '测试超时，未确认连接结果。' : '未收到有效回复，请检查模型服务连接。');
  }
}

export function createModelSettings(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS assistant_model_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), active TEXT NOT NULL, deepseek TEXT NOT NULL,
    qwen TEXT NOT NULL, workspace TEXT NOT NULL, revision INTEGER NOT NULL
  )`);
  const keys = createModelCredentials(db);
  const read = db.prepare('SELECT active, deepseek, qwen, workspace, revision FROM assistant_model_settings WHERE id=1');
  const selection = () => (read.get() as ModelSelection | undefined) ?? defaults;
  const describe = (): ModelSettings => ({ ...selection(), configured: {
    deepseek: !!keys.read('deepseek'), qwen: !!keys.read('qwen'),
  } });
  // 每家只暂存最近一次通过验证的加密草稿，凭回执在同一登录会话内保存。
  const pending = new Map<Provider, { session: string; receipt: string; test: ModelTest }>();
  function checkRevision(version: number) {
    if (version !== selection().revision) reject(409, '配置已变更，请重新读取后再保存。');
  }
  return {
    describe,
    publicKey: keys.publicKey,
    async test(test: ModelTest, session: string) {
      const { provider, model, workspace, revision, sealed } = test;
      if (typeof provider !== 'string' || !Object.hasOwn(modelChoices, provider) || !modelChoices[provider].includes(model)
        || (provider === 'deepseek' && workspace !== '') || Object.keys(test).some(k => !['provider', 'model', 'workspace', 'revision', 'sealed'].includes(k))
        || (sealed !== undefined && (typeof sealed !== 'string' || !sealed || sealed.length > 2048))) reject(400, '请核对模型服务和型号。');
      checkWorkspace(workspace);
      checkRevision(revision);
      if (pending.get(provider)?.session === session) pending.delete(provider);
      const key = sealed ? keys.open(test) : keys.read(provider);
      if (!key) reject(400, '请先填写 API Key。');
      await testConnection(test, key);
      checkRevision(revision);
      if (!sealed) return { verified: true };
      const receipt = randomUUID();
      pending.set(provider, { session, receipt, test });
      return { verified: true, receipt };
    },
    // 选择和密钥按同一轮固定。凭据不进入返回给助手的模型信息。
    // 仅服务端同题对照指定服务商和型号，不写回配置。业务请求仍按全站配置固定本轮。
    run<T>(fn: () => T, provider?: Provider, model?: string) {
      if (model !== undefined && (!provider || !modelChoices[provider]?.includes(model))) reject(400, '请选择可用的模型服务和型号。');
      let snapshot: { selection: ModelSelection; key?: string } | undefined;
      return requestModel.run(() => {
        if (!snapshot) {
          const current = selection();
          const active = provider ?? current.active;
          const selected = { ...current, active };
          if (model) selected[active] = model;
          snapshot = { selection: selected, key: keys.read(active) };
        }
        return snapshot;
      }, fn);
    },
    save(input: ModelUpdate, session = '') {
      if (!input || Object.keys(input).some(key => key !== 'receipts' && !Object.hasOwn(defaults, key))
        || !['deepseek', 'qwen'].includes(input.active) || !modelChoices.deepseek.includes(input.deepseek)
        || !modelChoices.qwen.includes(input.qwen)) reject(400, '请选择可用的模型服务和型号。');
      const { active, deepseek, qwen, workspace, revision, receipts = {} } = input;
      checkWorkspace(workspace);
      checkRevision(revision);
      if (!receipts || typeof receipts !== 'object' || Array.isArray(receipts)) reject(400, '请重新测试连接。');
      const updates = new Map<Provider, string>();
      for (const provider of Object.keys(receipts) as Provider[]) {
        const prior = pending.get(provider);
        const scope = { provider, model: input[provider], workspace: provider === 'qwen' ? workspace : '', revision };
        if (!prior || prior.session !== session || prior.receipt !== receipts[provider] || testScope(prior.test) !== testScope(scope))
          reject(409, '密钥、型号或业务空间已变更，请重新测试连接。');
        updates.set(provider, keys.open(prior.test));
      }
      if (!updates.has(active) && !keys.read(active)) reject(400, '请先填写 API Key 并测试连接。');
      for (const [provider, key] of updates) keys.save(provider, key);
      db.prepare('INSERT OR REPLACE INTO assistant_model_settings VALUES (1, ?, ?, ?, ?, ?)')
        .run(active, deepseek, qwen, workspace, revision + 1);
      pending.clear();
      return describe();
    },
  };
}
