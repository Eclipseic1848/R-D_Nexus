import { createHash, randomUUID } from 'node:crypto';
import { containsOrganization, effectiveManagementOrganizationId, isManagedOrganization } from '../shared/account-roles.mjs';
import { canReadSharedKnowledge } from './knowledge-access.ts';
import { canUseCenterWence } from './wence-scope.ts';
import { knowledgeMatch, knowledgeSourceTypes } from '../shared/knowledge-passages.mjs';
import type { DatabaseSync } from 'node:sqlite';

type Actor = { id: string; name?: string; role: string; personId?: string; managementOrgId?: string };
type Publication = {
  seriesId: string; scope: 'department' | 'center'; organizationId: string; owner: string; ownerPersonId?: string;
  status: 'draft' | 'submitted' | 'published' | 'withdrawn'; revision: number; previousId?: string; confirmedBy?: string; confirmedAt?: string;
};
type Row = {
  id: string; type: string; data: Record<string, unknown>; deleted?: boolean; archived?: boolean; version: number;
  updatedAt?: string; createdAt?: string; frozen?: boolean; knowledgeLibrary?: Publication;
};
type PublicationRow = Row & { knowledgeLibrary: Publication };
type Store = {
  db: DatabaseSync; records(): Row[]; accounts(): (Actor & { active: boolean })[];
  transaction<T>(operation: () => T): T; save(rows: Row[]): void;
  audit(actor: string, action: string, subject: string, result: string, detail: string): void;
};
type Context = { user: Actor; store: Store; canRead: (user: Actor, record: Row, records: Row[]) => boolean; administrator?: string };
type Input = { action?: unknown; id?: unknown; version?: unknown; title?: unknown; body?: unknown; scope?: unknown; organizationId?: unknown; requestId?: unknown; fileId?: unknown };
const live = (record: Row) => !record.deleted && !record.archived;
const managed = (record: Row): record is PublicationRow => !!record.knowledgeLibrary;
const wasPublished = (publication: Publication) => publication.status === 'published' || publication.status === 'withdrawn';
const knowledgeTypes = new Set(knowledgeSourceTypes);
const pageSize = 15;
const defaultAdministrator = 'Eclipseic1848';
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

function membership(user: Actor, records: Row[]): string[] {
  const person = records.find(record => live(record) && record.id === user.personId && record.type === 'Person');
  const value = person?.data.belongsToOrg;
  return (Array.isArray(value) ? value : [value]).filter((id): id is string => typeof id === 'string');
}

function departmentReviewer(user: Actor, publication: Publication, records: Row[]) {
  return user.role === 'manager' && effectiveManagementOrganizationId(user, records) === publication.organizationId;
}

export function knowledgeLibraryAccess(user: Actor, record: Row, records: Row[], administrator = defaultAdministrator): boolean | undefined {
  const publication = record?.knowledgeLibrary;
  if (!publication) return;
  if (!live(record)) return false;
  if (publication.status === 'draft') return publication.owner === user.id;
  if (publication.status === 'submitted')
    return publication.owner === user.id || (publication.scope === 'center' ? canUseCenterWence(user, administrator) : departmentReviewer(user, publication, records));
  return user.role === 'admin' || (publication.scope === 'center' && canUseCenterWence(user, administrator))
    || departmentReviewer(user, publication, records)
    || membership(user, records).some(id => containsOrganization(publication.organizationId, id, records))
    || canReadSharedKnowledge(record, user.personId, records);
}

export function knowledgeLibraryWritable(user: Actor, record: Row): boolean | undefined {
  const publication = record?.knowledgeLibrary;
  if (!publication) return;
  return live(record) && ownsWritableDraft(user, publication);
}

function ownsWritableDraft(user: Actor, publication: Publication) {
  return publication.status === 'draft' && publication.owner === user.id && user.role !== 'viewer';
}

export function canRestoreKnowledgeDraft(user: Actor, record: Row): boolean {
  return !!record.knowledgeLibrary && !!record.deleted && !record.archived && !record.frozen
    && ownsWritableDraft(user, record.knowledgeLibrary);
}

export function checkKnowledgeDraftRestore(item: Row, records: Row[]) {
  if (!managed(item)) return;
  const { seriesId, revision } = item.knowledgeLibrary;
  if (records.filter(managed).some(record => live(record) && record.knowledgeLibrary.seriesId === seriesId
    && (!wasPublished(record.knowledgeLibrary) || record.knowledgeLibrary.revision >= revision))) {
    fail(409, '这份知识已有更新的修订，请在知识库打开当前版本');
  }
}

function latestRevisions(records: Row[]) {
  const versions = new Map<string, PublicationRow>();
  for (const item of records.filter(managed)) {
    const publication = item.knowledgeLibrary;
    if (!live(item) || !wasPublished(publication)) continue;
    if ((versions.get(publication.seriesId)?.knowledgeLibrary.revision ?? 0) < publication.revision) versions.set(publication.seriesId, item);
  }
  return versions;
}

export function ordinaryKnowledgeSources<T extends Row>(records: T[], includePrevious = false, all: Row[] = records): T[] {
  const latest = includePrevious ? null : latestRevisions(all);
  return records.filter(record => live(record) && knowledgeTypes.has(record.type)
    && (!record.knowledgeLibrary || (record.knowledgeLibrary.status === 'published'
      && (includePrevious || latest?.get(record.knowledgeLibrary.seriesId)?.id === record.id))));
}

function centerOrganization({ store }: Context, records: Row[]) {
  const director = store.accounts().find(user => user.id === 'lipengbo' && user.active && user.role === 'director');
  const scope = director && effectiveManagementOrganizationId(director, records);
  if (scope) return scope;
  const centers = records.filter(record => isManagedOrganization(record) && record.type === 'OrganizationalUnit' && record.data.nameZh === '研发中心');
  return centers.length === 1 ? centers[0]?.id : undefined;
}

function organizationsOf(user: Actor, records: Row[]) {
  const direct = membership(user, records);
  const departments = records.filter(record => record.type === 'OrganizationalUnit' && isManagedOrganization(record)
    && direct.some(id => containsOrganization(record.id, id, records)));
  return departments.filter(department => !departments.some(other => department.id !== other.id
    && containsOrganization(department.id, other.id, records)));
}

function canPublish({ user, administrator }: Context, item: PublicationRow, records: Row[]) {
  return item.knowledgeLibrary.scope === 'center'
    ? canUseCenterWence(user, administrator ?? defaultAdministrator)
    : departmentReviewer(user, item.knowledgeLibrary, records);
}

function canRevise(context: Context, item: PublicationRow, records: Row[]) {
  return context.user.role !== 'viewer' && (item.knowledgeLibrary.owner === context.user.id || canPublish(context, item, records));
}

const knowledgeBody = (item: Row) => text(item.data.answerText || item.data.resolution || item.data.description);
const isActive = (item: Row, latest: Map<string, PublicationRow>) => item.knowledgeLibrary?.status === 'published'
  && latest.get(item.knowledgeLibrary.seriesId)?.id === item.id;

function describe(context: Context, item: Row, records: Row[], latest: Map<string, PublicationRow>, withBody = true) {
  const publication = item.knowledgeLibrary;
  const owner = item.data.ownedBy;
  const name = (id: unknown) => text(records.find(record => live(record) && record.id === id)?.data.nameZh);
  const active = isActive(item, latest);
  return { id: item.id, title: text(item.data.nameZh), ...(withBody && { body: knowledgeBody(item) }),
    version: item.version, updatedAt: item.updatedAt, managed: !!publication, active, status: publication?.status || 'existing',
    sourceStatus: publication ? undefined : name(item.data.currentStatus) || (item.frozen ? '已冻结' : '草稿'),
    seriesId: publication?.seriesId, revision: publication?.revision, scope: publication?.scope,
    organizationName: name(publication?.organizationId), ownerName: name(owner), confirmedAt: publication?.confirmedAt,
    confirmedBy: publication?.confirmedBy && name(publication.confirmedBy),
    canEdit: knowledgeLibraryWritable(context.user, item) === true,
    canPublish: managed(item) && publication?.status === 'submitted' && canPublish(context, item, records),
    canWithdraw: managed(item) && active && canPublish(context, item, records),
    canRevise: managed(item) && wasPublished(item.knowledgeLibrary)
      && latest.get(item.knowledgeLibrary.seriesId)?.id === item.id && canRevise(context, item, records) };
}

export function readKnowledgeLibrary(context: Context, params?: URLSearchParams) {
  const { user, store, canRead } = context, records = store.records(), latest = latestRevisions(records);
  const visible = (item: Row) => live(item) && knowledgeTypes.has(item.type)
    && (item.knowledgeLibrary ? knowledgeLibraryAccess(user, item, records, context.administrator) : canRead(user, item, records));
  const organizationOptions = organizationsOf(user, records).map(record => ({ id: record.id, name: text(record.data.nameZh) }));
  const centerId = centerOrganization(context, records);
  const canDraft = user.role !== 'viewer' && Boolean(centerId || organizationOptions.length);
  const draftSetup = !canDraft && user.role !== 'viewer' ? user.role === 'admin' ? 'configure' : 'contact' : undefined;
  const options = { organizations: organizationOptions, centerId, canDraft, draftSetup };
  if (params?.has('entry')) {
    const entry = records.find(item => item.id === params.get('entry') && visible(item));
    if (!entry) return { ...options, item: null, versions: [] };
    const seriesId = entry.knowledgeLibrary?.seriesId;
    const versions = seriesId ? records.filter(managed).filter(item => item.id !== entry.id
      && item.knowledgeLibrary.seriesId === seriesId && wasPublished(item.knowledgeLibrary) && visible(item))
      .map(item => ({ id: item.id, revision: item.knowledgeLibrary.revision })).sort((a, b) => b.revision - a.revision) : [];
    return { ...options, item: describe(context, entry, records, latest), versions };
  }
  if (!params?.has('filter')) return { ...options, items: records.filter(visible).map(item => describe(context, item, records, latest)) };

  const filter = params.get('filter');
  const query = (params.get('q') || '').trim().toLocaleLowerCase();
  const source = records.filter(item => {
    const status = item.knowledgeLibrary?.status;
    if (!live(item) || !knowledgeTypes.has(item.type)) return false;
    if (filter === 'current' && !isActive(item, latest)) return false;
    if (filter === 'reference' && status) return false;
    if (filter === 'previous' && (!managed(item) || !wasPublished(item.knowledgeLibrary) || isActive(item, latest))) return false;
    if (filter === 'drafts' && status !== 'draft' && status !== 'submitted') return false;
    return visible(item) && (!query || (text(item.data.nameZh) + '\n' + knowledgeBody(item)).toLocaleLowerCase().includes(query));
  }).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || text(a.data.nameZh).localeCompare(text(b.data.nameZh), 'zh'));
  const pageCount = Math.max(1, Math.ceil(source.length / pageSize));
  const page = Math.min(pageCount, Math.max(1, Number.parseInt(params.get('page') || '', 10) || 1));
  const items = source.slice((page - 1) * pageSize, page * pageSize).map(item => ({
    ...describe(context, item, records, latest, false), hit: query ? knowledgeMatch(knowledgeBody(item), query) : undefined,
  }));
  return { ...options, items, total: source.length, pageCount, page, pageSize };
}

export function writeKnowledgeLibrary(context: Context & { input: Input }) {
  const { user, store, input } = context;
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '请填写知识内容');
  if (user.role === 'viewer') fail(403, '当前账号无权起草或维护知识');
  if (input.id !== undefined && typeof input.id !== 'string') fail(400, '请选择知识记录');
  return store.transaction(() => {
    const records = store.records();
    const latest = latestRevisions(records);
    const before = records.find(record => record.id === input.id && managed(record)) as PublicationRow | undefined;
    if (input.id && (!before || !knowledgeLibraryAccess(user, before, records, context.administrator))) fail(404, '知识不存在或无查看权限');
    if (before && before.version !== input.version) fail(409, '知识已由同事更新，请重新打开');
    const time = new Date().toISOString();
    let next: PublicationRow;
    if (input.action === 'save') {
      const title = text(input.title), body = text(input.body);
      if (!title || title.length > 160 || !body || body.length > 48000) fail(400, '请填写标题（160 字以内）和正文（48000 字以内）');
      if (before) {
        if (!knowledgeLibraryWritable(user, before)) fail(403, '请由起草人修改草稿');
        next = { ...before, data: { ...before.data, nameZh: title, answerText: body }, version: before.version + 1, updatedAt: time };
      } else {
        const scope = input.scope;
        const organizationId = scope === 'center' ? centerOrganization(context, records)
          : scope === 'department' && organizationsOf(user, records).find(item => item.id === input.organizationId)?.id;
        if ((scope !== 'center' && scope !== 'department') || !organizationId) fail(422, '请选择已登记的发布组织');
        const id = 'KnowledgeItem-' + (typeof input.requestId === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/u.test(input.requestId)
          ? createHash('sha256').update(user.id + '\n' + input.requestId).digest('hex').slice(0, 24) : randomUUID());
        const repeated = records.find(record => record.id === id && managed(record));
        if (repeated && repeated.knowledgeLibrary?.owner === user.id) return { item: describe(context, repeated, records, latest) };
        next = { id, type: 'KnowledgeItem', version: 1, createdAt: time, updatedAt: time, archived: false, frozen: false,
          data: { entityId: id, nameZh: title, answerText: body, ownedBy: user.personId, belongsToOrg: [organizationId], securityLevel: 'restricted' },
          knowledgeLibrary: { seriesId: id, scope, organizationId, owner: user.id, ownerPersonId: user.personId, status: 'draft', revision: 1 } };
      }
    } else {
      if (!before) fail(400, '请选择知识记录');
      const publication = before.knowledgeLibrary;
      next = { ...before, version: before.version + 1, updatedAt: time };
      if (input.action === 'submit') {
        if (!knowledgeLibraryWritable(user, before)) fail(403, '请由起草人提交草稿');
        if (!text(before.data.nameZh) || !text(before.data.answerText)) fail(422, '请填写标题和正文后提交');
        next.knowledgeLibrary = { ...publication, status: 'submitted' };
      } else if (input.action === 'removeAttachment') {
        if (!knowledgeLibraryWritable(user, before)) fail(403, '只可移除本人草稿中的附件');
        if (typeof input.fileId !== 'string') fail(400, '请选择要移除的附件');
        const result = store.db.prepare('DELETE FROM files WHERE id=? AND recordId=?').run(input.fileId, before.id);
        if (!result.changes) fail(404, '当前草稿没有这份附件');
      } else if (input.action === 'publish' || input.action === 'return') {
        if (publication.status !== 'submitted' || !canPublish(context, before, records)) fail(403, '请由该范围的发布负责人办理');
        if (input.action === 'return') {
          next.knowledgeLibrary = { ...publication, status: 'draft' };
        } else {
          const previous = latest.get(publication.seriesId);
          if (previous?.id !== publication.previousId) fail(409, '知识已有更新的生效版本，请基于最新版修订');
          next = { ...next, frozen: true,
            data: { ...next.data, ownedBy: publication.ownerPersonId, belongsToOrg: [publication.organizationId], securityLevel: 'restricted' },
            knowledgeLibrary: { ...publication, status: 'published', confirmedBy: user.personId, confirmedAt: time } };
        }
      } else if (input.action === 'withdraw') {
        if (!canPublish(context, before, records)) fail(403, '请由该范围的发布负责人撤回');
        if (!isActive(before, latest)) fail(409, '请选择当前生效版本撤回');
        next.knowledgeLibrary = { ...publication, status: 'withdrawn' };
      } else if (input.action === 'revise') {
        if (!wasPublished(publication) || latest.get(publication.seriesId)?.id !== before.id) fail(409, '请选择最新发布版本修订');
        if (!canRevise(context, before, records)) fail(403, '请由起草人或发布负责人修订');
        const draft = records.filter(managed).find(record => live(record) && record.knowledgeLibrary.seriesId === publication.seriesId
          && !wasPublished(record.knowledgeLibrary));
        if (draft) {
          if (draft.knowledgeLibrary.owner === user.id) return { item: describe(context, draft, records, latest) };
          fail(409, '当前知识已有修订，请待本次修订完成');
        }
        const id = 'KnowledgeItem-' + randomUUID();
        next = { ...next, id, frozen: false, createdAt: time, version: 1,
          data: { ...before.data, entityId: id, ownedBy: user.personId },
          knowledgeLibrary: { seriesId: publication.seriesId, scope: publication.scope, organizationId: publication.organizationId,
            owner: user.id, ownerPersonId: user.personId, status: 'draft', revision: publication.revision + 1, previousId: before.id } };
      } else fail(400, '请选择知识办理操作');
    }
    store.save([next]);
    if (input.action === 'revise' && before) {
      const copy = store.db.prepare('INSERT INTO files(id,recordId,name,mediaType,size,sha256,createdAt,createdBy,content) SELECT ?,?,name,mediaType,size,sha256,?, ?,content FROM files WHERE id=?');
      for (const file of store.db.prepare('SELECT id FROM files WHERE recordId=?').all(before.id))
        copy.run(randomUUID(), next.id, time, user.id, file.id);
    }
    store.audit(user.id, 'knowledge.library.' + input.action, next.id, '成功', '办理知识 v' + next.knowledgeLibrary.revision);
    if (wasPublished(next.knowledgeLibrary)) latest.set(next.knowledgeLibrary.seriesId, next);
    return { item: describe(context, next, records, latest) };
  });
}
