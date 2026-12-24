export const modelChoices = {
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  qwen: ['qwen-plus', 'qwen-flash', 'qwen-max'],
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
