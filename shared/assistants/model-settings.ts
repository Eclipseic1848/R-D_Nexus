export const modelChoices = {
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  qwen: ['qwen-plus', 'qwen-flash', 'qwen-max', 'qwen4-max'],
};
export type Provider = keyof typeof modelChoices;
export type ModelSelection = {
  active: Provider;
  deepseek: string;
  qwen: string;
  workspace: string;
  revision: number;
};
export type ModelSettings = ModelSelection & { configured: Record<Provider, boolean> };
export type ModelTest = {
  provider: Provider;
  model: string;
  workspace: string;
  revision: number;
  sealed?: string;
};
export type ModelUpdate = ModelSelection & { receipts?: Partial<Record<Provider, string>> };

// 将密钥和待测服务、型号、业务空间、配置版本一同封装，不能换地址复用。
export function testScope(test: ModelTest) {
  return JSON.stringify([test.provider, test.model, test.workspace, test.revision]);
}
