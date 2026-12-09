import { parseConfigText } from 'coremind-ai';
import { zipSync } from 'fflate';
import { SkillHubError } from './skillhub.ts';

export type SkillHubPackagePreview = {
  name: string;
  displayName: string;
  description: string;
  version: string | null;
};

function invalid(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function prepareSkillHubPackage(markdown: string | Uint8Array) {
  const bytes = typeof markdown === 'string' ? new TextEncoder().encode(markdown) : markdown;
  if (!(bytes instanceof Uint8Array) || !bytes.length) invalid('请选择 SKILL.md 文件或填写正文');
  let content: string;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { invalid('请用 UTF-8 编码保存 SKILL.md'); }
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content);
  if (!header) invalid('请在 SKILL.md 开头以两个独立的 --- 行标出 YAML 头部');
  let fields: unknown;
  try { fields = parseConfigText(header[1], 'SKILL.md'); }
  catch { invalid('SKILL.md 的 YAML 头部格式有误'); }
  if (!record(fields) || typeof fields.name !== 'string' || fields.name.length > 64
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(fields.name)) invalid('请填写有效的 Skill 英文标识 name');
  if (typeof fields.description !== 'string' || !fields.description.trim() || [...fields.description].length > 1024) {
    invalid('请用 1 至 1024 个字符填写 description 说明使用条件');
  }
  const version = fields.version ?? (record(fields.metadata) ? fields.metadata.version : undefined);
  if (version != null && ((typeof version !== 'string' && typeof version !== 'number')
      || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u.test(String(version)))) invalid('SKILL.md 的版本标识格式有误');
  return { name: fields.name, version: version == null ? null : String(version), zip: zipSync({ 'SKILL.md': bytes }, { level: 0 }) };
}

export function createSkillHubImporter(baseUrl: string, fetcher: typeof fetch = fetch) {
  const base = URL.parse(baseUrl);
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('请配置 SkillHub 服务地址');
  }
  const endpoint = base.href.replace(/\/$/u, '') + '/api/web/skills/package-preview';
  return {
    async preview(markdown: string | Uint8Array, token: string): Promise<SkillHubPackagePreview> {
      if (!token?.trim() || /[\r\n]/u.test(token)) throw new SkillHubError(401);
      const { name, zip } = prepareSkillHubPackage(markdown);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(zip).buffer], { type: 'application/zip' }), name + '.zip');
      const response = await fetcher(endpoint, {
        method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
        signal: AbortSignal.timeout(15_000), redirect: 'error',
      }).catch(() => { throw new SkillHubError(503); });
      if (!response.ok) {
        await response.body?.cancel();
        throw new SkillHubError(response.status);
      }
      const result: unknown = await response.json().catch(() => { throw new SkillHubError(502); });
      if (!record(result) || result.code !== 0 || !record(result.data)) throw new SkillHubError(502);
      const data = result.data;
      if (data.name !== name || typeof data.displayName !== 'string' || typeof data.description !== 'string'
          || (data.version != null && typeof data.version !== 'string')) throw new SkillHubError(502);
      return { name, displayName: data.displayName, description: data.description, version: data.version ?? null };
    },
  };
}
