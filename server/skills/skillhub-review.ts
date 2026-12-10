import { prepareSkillHubPackage } from './skillhub-import.ts';
import type { SkillHubRole, SkillHubSessionRequest } from './skillhub-session.ts';
import { SkillHubError } from './skillhub.ts';

const reviews = '/api/web/reviews';
const reviewStatuses = ['PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED'] as const;
const versionStatuses = ['DRAFT', 'SCANNING', 'SCAN_FAILED', 'UPLOADED', 'PENDING_REVIEW', 'PUBLISHED', 'REJECTED', 'YANKED'] as const;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;

type ReviewStatus = typeof reviewStatuses[number];
type VersionStatus = typeof versionStatuses[number];
type SkillVersion = { namespace: string; slug: string; skillId: number; version: string };
type Submission = { namespace: string; markdown: string; displayName?: string; skillId?: number; version?: string; changelog?: string };

export type SkillHubReviewTask = SkillVersion & {
  id: number;
  skillVersionId: number;
  displayName: string;
  status: ReviewStatus;
  canReview: boolean;
  reason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function listed<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && values.some(item => item === value);
}

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export function createSkillHubReview(request: SkillHubSessionRequest, namespaces: readonly string[]) {
  const spaces = new Set(namespaces.filter(namespace => slugPattern.test(namespace)));

  function task(value: unknown, namespace?: string, detached: 'skip' | 'rejection' | 'error' = 'error'): SkillHubReviewTask | null {
    if (!record(value) || typeof value.namespace !== 'string') throw new SkillHubError(502);
    if (!spaces.has(value.namespace) || (namespace && value.namespace !== namespace)
        || value.subjectType !== 'SKILL_VERSION' || value.originType !== 'USER') return null;
    if (!validId(value.id) || !validId(value.subjectId) || typeof value.skillSlug !== 'string' || !slugPattern.test(value.skillSlug)
        || typeof value.version !== 'string' || !versionPattern.test(value.version) || !listed(reviewStatuses, value.status)
        || typeof value.submittedAt !== 'string') throw new SkillHubError(502);
    const versionId = value.skillVersionId ?? (detached === 'rejection' && value.status === 'REJECTED' ? value.subjectVersionId : undefined);
    if (versionId == null && value.status !== 'PENDING') {
      // 上游允许用相同版本号重新送审，并解除已办理旧审核与被替换原件的关联。
      if (detached !== 'error') return null;
      fail(404, '该历史审核的原件已随版本替换，无法打开');
    }
    if (!validId(versionId) || value.subjectVersionId !== versionId) throw new SkillHubError(502);
    return { id: value.id, namespace: value.namespace, skillId: value.subjectId, skillVersionId: versionId,
      slug: value.skillSlug, version: value.version, displayName: typeof value.displayName === 'string' && value.displayName || value.skillSlug,
      status: value.status, canReview: value.canReview === true, submittedAt: value.submittedAt,
      reason: typeof value.reviewComment === 'string' ? value.reviewComment : null,
      reviewedAt: typeof value.reviewedAt === 'string' ? value.reviewedAt : null };
  }

  async function readTask(id: number) {
    if (!validId(id)) fail(400, '审核编号无效');
    const result = task(await request('reviewer', `${reviews}/${id}`));
    if (!result) fail(404, '当前空间找不到此技能审核');
    if (result.id !== id) throw new SkillHubError(502);
    return result;
  }

  async function listTasks(role: SkillHubRole, path: string, params: URLSearchParams, namespace?: string, includeReplacedRejections = false) {
    const tasks = new Map<number, SkillHubReviewTask>();
    params.set('size', '100');
    for (let page = 0; ; page++) {
      params.set('page', String(page));
      const data = await request(role, `${path}?${params}`);
      if (!record(data) || !Array.isArray(data.items) || data.page !== page || !validId(data.size)
          || typeof data.total !== 'number' || !Number.isSafeInteger(data.total) || data.total < 0) throw new SkillHubError(502);
      for (const item of data.items) {
        const review = task(item, namespace, includeReplacedRejections ? 'rejection' : 'skip');
        if (review) tasks.set(review.id, review);
      }
      if ((page + 1) * data.size >= data.total) return [...tasks.values()];
    }
  }

  return {
    async submit({ namespace, markdown, displayName, skillId, version, changelog }: Submission): Promise<SkillVersion & { status: VersionStatus }> {
      if (!spaces.has(namespace)) fail(403, '当前空间不接受研枢送审');
      if (typeof markdown !== 'string' || Buffer.byteLength(markdown, 'utf8') > 1024 * 1024) fail(400, '请选择 1 MB 以内的 SKILL.md');
      if (displayName !== undefined && typeof displayName !== 'string') fail(400, '请用文本填写中文名');
      if (changelog !== undefined && (typeof changelog !== 'string' || changelog.trim().length > 4000)) fail(400, '发布说明最多 4000 字符');
      if (skillId !== undefined && !validId(skillId)) fail(400, '技能编号无效');
      const { name, version: declaredVersion, zip } = prepareSkillHubPackage(markdown);
      if (version !== undefined && (typeof version !== 'string' || !versionPattern.test(version) || version !== declaredVersion)) {
        fail(400, '送审版本应与 SKILL.md 中的版本一致');
      }
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(zip).buffer], { type: 'application/zip' }), `${name}.zip`);
      form.set('visibility', 'NAMESPACE_ONLY');
      form.set('expectedSlug', name);
      if (displayName?.trim()) form.set('displayName', displayName.trim());
      if (skillId !== undefined) form.set('skillId', String(skillId));
      if (changelog?.trim()) form.set('changelog', changelog.trim());
      const data = await request('maintainer', `/api/web/skills/${encodeURIComponent(namespace)}/publish`, 'POST', form);
      if (!record(data) || !validId(data.skillId) || (skillId !== undefined && skillId !== data.skillId)
          || data.namespace !== namespace || data.slug !== name || typeof data.version !== 'string' || !versionPattern.test(data.version)
          || (declaredVersion !== null && declaredVersion !== data.version) || !listed(versionStatuses, data.status)) throw new SkillHubError(502);
      return { skillId: data.skillId, namespace, slug: name, version: data.version, status: data.status };
    },
    async status({ namespace, slug, skillId, version }: SkillVersion) {
      if (!spaces.has(namespace)) fail(403, '当前空间不接受研枢查询');
      if (!validId(skillId) || typeof slug !== 'string' || !slugPattern.test(slug)
          || typeof version !== 'string' || !versionPattern.test(version)) fail(400, '技能版本标识无效');
      const path = `/api/web/skills/${encodeURIComponent(namespace)}/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version)}?skillId=${skillId}`;
      const value = await request('maintainer', path);
      if (!record(value) || !validId(value.id) || value.version !== version || !listed(versionStatuses, value.status)) throw new SkillHubError(502);
      return { id: value.id, version, status: value.status };
    },
    async list(status: ReviewStatus | 'ALL' = 'PENDING', query = '') {
      if (status !== 'ALL' && !listed(reviewStatuses, status)) fail(400, '请选择有效的审核状态');
      const scopes = await request('reviewer', `${reviews}/scopes`);
      if (!Array.isArray(scopes)) throw new SkillHubError(502);
      const requested = scopes.filter(scope => record(scope) && typeof scope.slug === 'string' && spaces.has(scope.slug));
      const pages = await Promise.all(requested.map(scope => {
        if (!validId(scope.id)) throw new SkillHubError(502);
        const params = new URLSearchParams({ status, namespaceId: String(scope.id), originType: 'USER', ...(query && { q: query }) });
        return listTasks('reviewer', reviews, params, scope.slug);
      }));
      return pages.flat().sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || b.id - a.id);
    },
    summary: readTask,
    async previousRejection(current: SkillHubReviewTask) {
      if (!spaces.has(current.namespace)) return null;
      const scopes = await request('reviewer', `${reviews}/scopes`);
      if (!Array.isArray(scopes)) throw new SkillHubError(502);
      const scope = scopes.find(value => record(value) && value.slug === current.namespace);
      if (!scope) return null;
      if (!validId(scope.id)) throw new SkillHubError(502);
      const params = new URLSearchParams({ status: 'REJECTED', namespaceId: String(scope.id), originType: 'USER', q: current.slug });
      const earlier = (await listTasks('reviewer', reviews, params, current.namespace, true))
        .filter(row => row.skillId === current.skillId && row.slug === current.slug && row.id !== current.id && row.reviewedAt
          && Date.parse(row.reviewedAt) <= Date.parse(current.submittedAt))
        .sort((a, b) => Date.parse(b.reviewedAt!) - Date.parse(a.reviewedAt!) || b.id - a.id)[0];
      return earlier?.reason ? { reason: earlier.reason, version: earlier.version, reviewedAt: earlier.reviewedAt } : null;
    },
    async read(id: number) {
      const review = await readTask(id);
      const snapshot = await request('reviewer', `${reviews}/${id}/skill-detail?includeDocumentation=true`);
      if (!record(snapshot) || !record(snapshot.skill) || snapshot.skill.id !== review.skillId
          || snapshot.skill.namespace !== review.namespace || snapshot.skill.slug !== review.slug
          || snapshot.activeVersion !== review.version || !record(snapshot.skill.headlineVersion)
          || snapshot.skill.headlineVersion.id !== review.skillVersionId) throw new SkillHubError(502);
      const markdown = snapshot.documentationPath === 'SKILL.md' && typeof snapshot.documentationContent === 'string'
        ? snapshot.documentationContent : await request('reviewer', `${reviews}/${id}/file?path=SKILL.md`);
      if (typeof markdown !== 'string' || !markdown.trim()) throw new SkillHubError(502);
      const { status: versionStatus } = snapshot.skill.headlineVersion;
      const version = Array.isArray(snapshot.versions)
        && snapshot.versions.find(value => record(value) && value.id === review.skillVersionId && value.version === review.version);
      const published = snapshot.skill.publishedVersion;
      const previous = record(published) && published.status === 'PUBLISHED' && validId(published.id)
        && published.id !== review.skillVersionId && typeof published.version === 'string' && versionPattern.test(published.version)
        ? { id: published.id, version: published.version } : undefined;
      return { ...review, displayName: typeof snapshot.skill.displayName === 'string' && snapshot.skill.displayName || review.displayName, markdown,
        ...(previous && { previous }),
        ...(record(version) && typeof version.changelog === 'string' && { changelog: version.changelog }),
        ...(listed(versionStatuses, versionStatus) && { versionStatus }) };
    },
    async decide(id: number, action: 'approve' | 'reject', reason?: string, authorize?: (task: SkillHubReviewTask) => void) {
      if (action !== 'approve' && action !== 'reject') fail(400, '请选择发布或退回');
      if (reason !== undefined && typeof reason !== 'string') fail(400, '请用文本填写审核说明');
      const comment = reason?.trim() ?? '';
      if (action === 'reject' && !comment) fail(400, '请填写退回原因');
      const review = await readTask(id);
      if (review.status !== 'PENDING') fail(409, '该技能审核已办理，请刷新列表');
      if (!review.canReview) fail(403, '当前岗位无法办理这次技能审核');
      authorize?.(review);
      const result = task(await request('reviewer', `${reviews}/${id}/${action}`, 'POST', { comment }), review.namespace);
      if (!result || result.id !== id || result.skillVersionId !== review.skillVersionId
          || result.status !== (action === 'approve' ? 'APPROVED' : 'REJECTED')) throw new SkillHubError(502);
      return result;
    },
  };
}
