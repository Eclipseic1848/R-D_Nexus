import { createHash } from 'node:crypto';
import { prepareSkillHubPackage } from './skillhub-import.ts';
import { SkillHubError } from './skillhub.ts';
import type { SkillHubSessionRequest } from './skillhub-session.ts';

type DraftInput = {
  namespace: string; markdown: string; source: string;
  license?: string; displayName?: string; expectedRevision?: number; expectedDraftId?: number;
};
type Draft = { id: number; revision: number; name: string; requirement: string };
type Scope = { namespace: string };
type Request = (path: string, method?: string, body?: object) => Promise<unknown>;
const draftsPath = '/authoring/drafts';

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function draftOf(value: unknown, name: string): Draft {
  if (!record(value) || !validId(value.id) || !validId(value.revision) || value.name !== name
      || typeof value.requirement !== 'string') throw new SkillHubError(502);
  return { id: value.id, revision: value.revision, name, requirement: value.requirement };
}

function draftName(namespace: string, source: string) {
  return 'rd-import-' + createHash('sha256').update(JSON.stringify([namespace, source]), 'utf8').digest('hex');
}

function parseOrigin(requirement: string) {
  let origin: unknown;
  try { origin = JSON.parse(requirement); } catch { return null; }
  return record(origin) ? origin : null;
}

export function createSkillHubAuthoring(requestRole: SkillHubSessionRequest) {
  const request: Request = (path, method, body) => requestRole('maintainer', '/api/v1' + path, method, body);

  async function namespaceId(request: Request, namespace: string) {
    if (typeof namespace !== 'string' || !namespace.trim() || namespace === '.' || namespace === '..') fail(400, '请填写技能空间');
    const space = await request('/namespaces/' + encodeURIComponent(namespace));
    if (!record(space) || space.slug !== namespace || !validId(space.id)) throw new SkillHubError(502);
    return space.id;
  }

  async function ownedDrafts(request: Request, namespace: string) {
    const spaceId = await namespaceId(request, namespace);
    const rows = await request(draftsPath);
    if (!Array.isArray(rows)) throw new SkillHubError(502);
    return rows.flatMap(row => {
      if (!record(row) || row.namespaceId !== spaceId || typeof row.requirement !== 'string') return [];
      const origin = parseOrigin(row.requirement);
      if (!origin || origin.from !== 'rd-nexus' || origin.namespace !== namespace
          || typeof origin.source !== 'string' || !origin.source.trim() || typeof origin.skillName !== 'string'
          || !origin.skillName.trim() || row.name !== draftName(namespace, origin.source)) return [];
      const { id, revision } = draftOf(row, row.name);
      return [{ id, revision, namespace, source: origin.source, skillName: origin.skillName,
        displayName: typeof origin.displayName === 'string' && origin.displayName ? origin.displayName : origin.skillName,
        license: typeof origin.license === 'string' ? origin.license : '' }];
    });
  }

  return {
    async list({ namespace }: Scope) {
      return ownedDrafts(request, namespace);
    },
    async read({ namespace, id }: Scope & { id: number }) {
      if (!validId(id)) fail(400, '草稿编号无效');
      const draft = (await ownedDrafts(request, namespace)).find(row => row.id === id);
      if (!draft) fail(404, '当前空间找不到此草稿');
      const path = draftsPath + '/' + id;
      const file = await request(path + '/files/content?path=SKILL.md');
      if (!record(file) || file.path !== 'SKILL.md' || file.encoding !== 'text' || typeof file.content !== 'string'
          || file.sha256 !== createHash('sha256').update(file.content, 'utf8').digest('hex')) throw new SkillHubError(502);
      const latest = draftOf(await request(path), draftName(namespace, draft.source));
      if (latest.id !== id || latest.revision !== draft.revision) fail(409, '草稿已被修改，请重新打开');
      return { ...draft, markdown: file.content };
    },
    async save(input: DraftInput) {
      const namespace = typeof input.namespace === 'string' ? input.namespace.trim() : '';
      const source = typeof input.source === 'string' ? input.source.trim() : '';
      if (!namespace || !source) fail(400, '请填写技能空间和原始来源');
      if (typeof input.markdown !== 'string') fail(400, '请填写 SKILL.md 正文');
      if ((input.license !== undefined && typeof input.license !== 'string')
          || (input.displayName !== undefined && typeof input.displayName !== 'string')) fail(400, '中文名和许可须为文本');
      if (input.expectedRevision !== undefined && !validId(input.expectedRevision)) fail(400, '草稿修订号无效');
      if (input.expectedDraftId !== undefined && !validId(input.expectedDraftId)) fail(400, '草稿编号无效');
      const { name: skillName } = prepareSkillHubPackage(input.markdown);
      const name = draftName(namespace, source);
      const identity = { from: 'rd-nexus', namespace, source };
      const requirement = JSON.stringify({ ...identity, skillName, displayName: input.displayName, license: input.license });
      if (requirement.length > 8000) fail(400, '来源、中文名及许可说明合计超过草稿的长度限制');

      const spaceId = await namespaceId(request, namespace);
      async function findDraft() {
        const list = await request(draftsPath);
        if (!Array.isArray(list)) throw new SkillHubError(502);
        const found = list.find(item => record(item) && item.namespaceId === spaceId && item.name === name);
        return found ? draftOf(found, name) : null;
      }
      let draft = await findDraft();
      if (!draft) {
        if (input.expectedRevision !== undefined || input.expectedDraftId !== undefined) fail(409, '此草稿已删除，请重新导入');
        try {
          draft = draftOf(await request(draftsPath, 'POST', { namespaceSlug: namespace, name, requirement }), name);
        } catch (error) {
          if (!(error instanceof SkillHubError) || ![409, 503].includes(error.status)) throw error;
          draft = await findDraft();
          if (!draft) throw error;
        }
      }
      const origin = parseOrigin(draft.requirement);
      if (!origin || origin.from !== identity.from || origin.namespace !== namespace || origin.source !== source) {
        fail(409, '该草稿已存在，原始来源与此次导入不一致');
      }
      function conflict(existing: Draft, message: string): never {
        const existingDraft = { id: existing.id, revision: existing.revision,
          displayName: typeof origin?.displayName === 'string' && origin.displayName || origin?.skillName };
        throw Object.assign(new Error(message), { status: 409, details: { existingDraft } });
      }
      if (input.expectedDraftId !== undefined && input.expectedDraftId !== draft.id) {
        conflict(draft, '此来源的草稿已更换，请打开现有草稿后核对');
      }
      if (origin.skillName !== skillName) conflict(draft, '此来源已有办理方法，请沿用原有英文标识');
      if ((input.license !== undefined && input.license !== (origin.license ?? ''))
          || (input.displayName !== undefined && input.displayName !== origin.displayName
            && (origin.displayName || input.displayName !== origin.skillName))) {
        conflict(draft, '此来源已有草稿，中文名和许可沿用建稿记录。本次正文尚未保存');
      }
      const draftPath = draftsPath + '/' + draft.id;
      const filePath = draftPath + '/files';
      const hash = createHash('sha256').update(input.markdown, 'utf8').digest('hex');
      async function matchingRevision(latest: Draft) {
        const file = await request(filePath + '/content?path=SKILL.md');
        if (!record(file) || file.path !== 'SKILL.md' || file.sha256 !== hash) return null;
        const verified = draftOf(await request(draftPath), name);
        return verified.id === latest.id && verified.revision === latest.revision ? latest.revision : null;
      }
      if (input.expectedRevision === undefined && draft.revision > 1) {
        const revision = await matchingRevision(draft);
        if (revision) return { id: draft.id, revision, name, changed: false };
        conflict(draft, '此来源已有草稿，请打开并核对后再更新正文');
      }
      try {
        const result = await request(filePath, 'PUT', {
          path: 'SKILL.md', content: input.markdown, contentType: 'text/markdown', encoding: 'text',
          expectedRevision: input.expectedRevision ?? draft.revision,
        });
        if (!record(result) || typeof result.revisionAdvanced !== 'boolean') throw new SkillHubError(502);
        const saved = draftOf(result.draft, name);
        if (saved.id !== draft.id || !record(result.file) || result.file.path !== 'SKILL.md'
            || result.file.sha256 !== hash) throw new SkillHubError(502);
        return { id: saved.id, revision: saved.revision, name, changed: result.revisionAdvanced };
      } catch (error) {
        if (!(error instanceof SkillHubError) || ![409, 503].includes(error.status)) throw error;
        const latest = draftOf(await request(draftPath), name);
        const revision = latest.id === draft.id && await matchingRevision(latest);
        if (revision) return { id: draft.id, revision, name, changed: false };
        if (error.status === 409) conflict(latest, '草稿已被修改，请重新打开后核对本次内容');
        throw error;
      }
    },
  };
}
