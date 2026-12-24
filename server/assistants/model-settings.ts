import { AsyncLocalStorage } from 'node:async_hooks';
import type { DatabaseSync } from 'node:sqlite';
import { modelChoices, type ModelSelection, type ModelSettings } from '../../shared/assistants/model-settings.ts';

const defaults: ModelSelection = {
  active: 'deepseek', deepseek: modelChoices.deepseek[0], qwen: modelChoices.qwen[0], workspace: '', revision: 0,
};
const requestModel = new AsyncLocalStorage<() => ModelSelection>();
const keyNames = { deepseek: 'DEEPSEEK_API_KEY', qwen: 'DASHSCOPE_API_KEY' };
const keyReady = (name: string) => Boolean(process.env[name]?.trim());

export function selectedModel() {
  const { active, deepseek, qwen, workspace } = requestModel.getStore()?.() ?? defaults;
  if (active === 'deepseek') return { id: active, model: deepseek, apiKeyEnv: keyNames.deepseek };
  // 业务空间只参与拼接百炼北京地域域名，浏览器不能指定密钥发送地址。
  const host = workspace ? workspace + '.cn-beijing.maas.aliyuncs.com' : 'dashscope.aliyuncs.com';
  return { id: 'alibaba-model-studio', model: qwen, apiKeyEnv: keyNames.qwen,
    baseUrl: 'https://' + host + '/compatible-mode/v1', contextWindow: 131072, maxTokens: 8192 };
}

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export function createModelSettings(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS assistant_model_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), active TEXT NOT NULL, deepseek TEXT NOT NULL,
    qwen TEXT NOT NULL, workspace TEXT NOT NULL, revision INTEGER NOT NULL
  )`);
  const read = db.prepare('SELECT active, deepseek, qwen, workspace, revision FROM assistant_model_settings WHERE id=1');
  const selection = () => (read.get() as ModelSelection | undefined) ?? defaults;
  const describe = (): ModelSettings => ({ ...selection(), configured: {
    deepseek: keyReady(keyNames.deepseek), qwen: keyReady(keyNames.qwen),
  } });
  return {
    describe,
    // 只在首次调用模型时读取一行配置，同一请求内的多步调用和重试复用这份选择。
    run<T>(fn: () => T) {
      let snapshot: ModelSelection | undefined;
      return requestModel.run(() => snapshot ??= selection(), fn);
    },
    save(input: ModelSelection) {
      if (!input || Object.keys(input).some(key => !Object.hasOwn(defaults, key))
        || !['deepseek', 'qwen'].includes(input.active) || !modelChoices.deepseek.includes(input.deepseek)
        || !modelChoices.qwen.includes(input.qwen)) reject(400, '请选择可用的模型服务和型号。');
      if (typeof input.workspace !== 'string' || (input.workspace && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(input.workspace)))
        reject(400, '请填写百炼业务空间 ID，使用小写字母、数字和短横线。');
      const current = describe();
      if (input.revision !== current.revision) reject(409, '配置已变更，请重新读取后再保存。');
      if (!current.configured[input.active]) reject(400, '请先在服务器配置 ' + keyNames[input.active] + ' 并重启服务。');
      const { active, deepseek, qwen, workspace } = input;
      db.prepare('INSERT OR REPLACE INTO assistant_model_settings VALUES (1, ?, ?, ?, ?, ?)')
        .run(active, deepseek, qwen, workspace, current.revision + 1);
      return describe();
    },
  };
}
