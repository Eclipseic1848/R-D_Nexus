import { createHash, randomUUID } from 'node:crypto';
import { containsOrganization, effectiveManagementOrganizationId, isManagedOrganization } from '../../shared/organization/account-roles.mjs';
import { canReadSharedKnowledge } from './knowledge-access.ts';
import { canUseCenterWence } from '../wence/wence-scope.ts';
import { recordPassages } from './knowledge-search.mjs';
import { knowledgeMatch, knowledgeSourceTypes } from '../../shared/knowledge/knowledge-passages.mjs';
import type { DatabaseSync } from 'node:sqlite';

type Actor = { id: string; name?: string; role: string; personId?: string; managementOrgId?: string; knowledgeAdministrator?: string };
type Disposition = { by: string; name?: string; at: string; reason: string };
type Publication = {
  seriesId: string; scope: 'department' | 'center'; organizationId: string; owner: string; ownerPersonId?: string;
  status: 'draft' | 'submitted' | 'published' | 'withdrawn'; revision: number; previousId?: string; confirmedBy?: string; confirmedAt?: string;
  withdrawal?: Disposition; archive?: Disposition; returned?: Disposition;
  category?: string; topic?: string; sourceId?: string; derivedBody?: boolean;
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
type Context = { user: Actor; store: Store; canRead: (user: Actor, record: Row, records: Row[]) => boolean; administrator?: string;
  documentReady?: boolean; reviewMaintainer?: string; onRevision?: (revisionId: string) => void };
type Input = { action?: unknown; id?: unknown; version?: unknown; title?: unknown; body?: unknown; scope?: unknown;
  organizationId?: unknown; requestId?: unknown; fileId?: unknown; reason?: unknown;
  category?: unknown; topic?: unknown; sourceId?: unknown };
const live = (record: Row) => !record.deleted && !record.archived;
const managed = (record: Row): record is PublicationRow => !!record.knowledgeLibrary;
const wasPublished = (publication: Publication) => publication.status === 'published' || publication.status === 'withdrawn';
const knowledgeTypes = new Set(knowledgeSourceTypes);
const categories = new Set(['policy', 'manual', 'practice', 'businessRule']);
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
    && (!record.knowledgeLibrary || (record.knowledgeLibrary.status === 'published' && !record.knowledgeLibrary.archive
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

export function canPublishKnowledge({ user, administrator }: Context, item: Row, records: Row[]) {
  if (!managed(item)) return false;
  return item.knowledgeLibrary.scope === 'center'
    ? canUseCenterWence(user, administrator ?? defaultAdministrator)
    : departmentReviewer(user, item.knowledgeLibrary, records);
}
const canPublish = canPublishKnowledge;

function canRevise(context: Context, item: PublicationRow, records: Row[]) {
  return context.user.role !== 'viewer' && (item.knowledgeLibrary.owner === context.user.id
    || context.reviewMaintainer === context.user.id || canPublish(context, item, records));
}

const knowledgeBody = (item: Row) => text(item.data.answerText || item.data.resolution || item.data.description);
const isActive = (item: Row, latest: Map<string, PublicationRow>) => item.knowledgeLibrary?.status === 'published'
  && !item.knowledgeLibrary.archive && latest.get(item.knowledgeLibrary.seriesId)?.id === item.id;
const isArchivable = (item: PublicationRow, active: boolean) => wasPublished(item.knowledgeLibrary) && !item.knowledgeLibrary.archive && !active;

function describe(context: Context, item: Row, records: Row[], latest: Map<string, PublicationRow>, withBody = true,
  names?: Map<string, string>) {
  const publication = item.knowledgeLibrary;
  const owner = item.data.ownedBy;
  const name = (id: unknown) => typeof id !== 'string' ? '' : names ? names.get(id) ?? ''
    : text(records.find(record => live(record) && record.id === id)?.data.nameZh);
  const active = isActive(item, latest);
  return { id: item.id, title: text(item.data.nameZh), ...(withBody && { body: knowledgeBody(item) }),
    version: item.version, updatedAt: item.updatedAt, managed: !!publication, active, status: publication?.status || 'existing',
    sourceStatus: publication ? undefined : name(item.data.currentStatus) || (item.frozen ? '已冻结' : '草稿'),
    seriesId: publication?.seriesId, revision: publication?.revision, scope: publication?.scope,
    organizationName: name(publication?.organizationId), ownerName: name(owner), confirmedAt: publication?.confirmedAt,
    confirmedBy: publication?.confirmedBy && name(publication.confirmedBy),
    withdrawal: publication?.withdrawal, archive: publication?.archive, returned: publication?.returned,
    category: publication?.category, topic: publication?.topic,
    ...(withBody && publication?.sourceId && { source: { id: publication.sourceId, title: name(publication.sourceId) } }),
    canEdit: knowledgeLibraryWritable(context.user, item) === true,
    canPublish: managed(item) && publication?.status === 'submitted' && canPublish(context, item, records),
    canWithdraw: managed(item) && active && canPublish(context, item, records),
    canArchive: managed(item) && isArchivable(item, active) && canPublish(context, item, records),
    canRevise: managed(item) && wasPublished(item.knowledgeLibrary)
      && latest.get(item.knowledgeLibrary.seriesId)?.id === item.id && canRevise(context, item, records) };
}

export function readKnowledgeLibrary(context: Context, params?: URLSearchParams, records = context.store.records()) {
  const { user, canRead } = context, latest = latestRevisions(records);
  const actor = { ...user, knowledgeAdministrator: context.administrator };
  const visible = (item: Row) => live(item) && knowledgeTypes.has(item.type) && canRead(actor, item, records);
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
  const names = new Map<string, string>();
  for (const record of records) if (live(record)) names.set(record.id, text(record.data.nameZh));
  if (!params?.has('filter')) return { ...options, items: records.filter(item => !item.knowledgeLibrary?.archive && visible(item))
    .map(item => describe(context, item, records, latest, true, names)) };

  const filter = params.get('filter');
  const category = params.get('category');
  const query = (params.get('q') || '').trim().toLocaleLowerCase();
  const source = records.filter(item => {
    const status = item.knowledgeLibrary?.status;
    if (!live(item) || !knowledgeTypes.has(item.type)) return false;
    if ((filter === 'archived') !== !!item.knowledgeLibrary?.archive) return false;
    if (category && category !== item.knowledgeLibrary?.category) return false;
    if (filter === 'current' && !isActive(item, latest)) return false;
    if (filter === 'reference' && status) return false;
    if (filter === 'previous' && (!managed(item) || !wasPublished(item.knowledgeLibrary) || isActive(item, latest))) return false;
    if (filter === 'drafts' && status !== 'draft' && status !== 'submitted') return false;
    return visible(item) && (!query || [text(item.data.nameZh), item.knowledgeLibrary?.topic, knowledgeBody(item)].join('\n').toLocaleLowerCase().includes(query));
  }).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || text(a.data.nameZh).localeCompare(text(b.data.nameZh), 'zh'));
  const pageCount = Math.max(1, Math.ceil(source.length / pageSize));
  const page = Math.min(pageCount, Math.max(1, Number.parseInt(params.get('page') || '', 10) || 1));
  const items = source.slice((page - 1) * pageSize, page * pageSize).map(item => ({
    ...describe(context, item, records, latest, false, names), hit: query ? knowledgeMatch(knowledgeBody(item), query) : undefined,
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
    const actor = { ...user, knowledgeAdministrator: context.administrator };
    if (input.id && (!before || !context.canRead(actor, before, records))) fail(404, '知识不存在或无查看权限');
    if (before && before.version !== input.version) fail(409, '知识已由同事更新，请重新打开');
    const time = new Date().toISOString();
    let next: PublicationRow;
    if (input.action === 'save') {
      const category = input.category === undefined ? before?.knowledgeLibrary.category : text(input.category) || undefined;
      const topic = input.topic === undefined ? before?.knowledgeLibrary.topic : text(input.topic) || undefined;
      const sourceId = input.sourceId === undefined ? before?.knowledgeLibrary.sourceId : text(input.sourceId) || undefined;
      if (category && !categories.has(category)) fail(422, '请选择知识类型');
      if (topic && topic.length > 80) fail(422, '主题最多 80 字');
      const source = sourceId ? records.find(record => record.id === sourceId) : undefined;
      if (sourceId && (!source || !live(source) || managed(source) || !context.canRead(actor, source, records)))
        fail(422, '请选择当前有权查看的原业务记录');
      const title = text(input.title);
      const retainedSourceText = before?.knowledgeLibrary.derivedBody && text(input.body) === text(before.data.answerText);
      const suppliedBody = retainedSourceText && sourceId !== before?.knowledgeLibrary.sourceId ? '' : text(input.body);
      const body = suppliedBody || (source ? recordPassages(source).map(part => part.text).join('\n\n').slice(0, 48000) : '');
      const classification = { category, topic, sourceId, derivedBody: Boolean(source && (!suppliedBody || retainedSourceText)) || undefined };
      if (!title || title.length > 160 || body.length > 48000) fail(400, '请填写标题（160 字以内），正文最多 48000 字');
      if (before) {
        if (!knowledgeLibraryWritable(user, before)) fail(403, '请由起草人修改草稿');
        next = { ...before, data: { ...before.data, nameZh: title, answerText: body }, knowledgeLibrary: { ...before.knowledgeLibrary, ...classification },
          version: before.version + 1, updatedAt: time };
      } else {
        const scope = input.scope;
        const organizationId = scope === 'center' ? centerOrganization(context, records)
          : scope === 'department' && organizationsOf(user, records).find(item => item.id === input.organizationId)?.id;
        if ((scope !== 'center' && scope !== 'department') || !organizationId) fail(422, '请选择已登记的发布组织');
        const requestId = typeof input.requestId === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/u.test(input.requestId) ? input.requestId : null;
        const id = 'KnowledgeItem-' + (requestId
          ? createHash('sha256').update(user.id + '\n' + requestId).digest('hex').slice(0, 24) : randomUUID());
        if (requestId) {
          const key = 'knowledge/' + id;
          const fingerprint = createHash('sha256').update(JSON.stringify({
            title, body: suppliedBody, category, topic, sourceId, scope, organizationId,
          })).digest('hex');
          const repeated = records.find(record => record.id === id);
          if (repeated) {
            if (!managed(repeated) || !context.canRead(actor, repeated, records)) fail(404, '知识不存在或无查看权限');
            const receipt = store.db.prepare('SELECT fingerprint FROM requests WHERE id=? AND username=?').get(key, user.id);
            const item = describe(context, repeated, records, latest);
            if (item.version === 1 && receipt?.fingerprint === fingerprint) return { item };
            const sameScope = item.scope === scope && repeated.knowledgeLibrary.organizationId === organizationId;
            const message = !item.canEdit ? '原稿已不在起草阶段，请核对原稿。'
              : !sameScope ? '原稿的发布范围不同，请核对后选择原发布范围。' : '已保存的草稿与本次填写不同，请核对后继续。';
            throw Object.assign(new Error(message), { status: 409, details: {
              recordId: id, version: item.version, canResume: item.canEdit && sameScope,
            } });
          }
          store.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(key, user.id, fingerprint, JSON.stringify({ recordId: id, version: 1 }));
        }
        next = { id, type: 'KnowledgeItem', version: 1, createdAt: time, updatedAt: time, archived: false, frozen: false,
          data: { entityId: id, nameZh: title, answerText: body, ownedBy: user.personId, belongsToOrg: [organizationId], securityLevel: 'restricted' },
          knowledgeLibrary: { seriesId: id, scope, organizationId, owner: user.id, ownerPersonId: user.personId, status: 'draft', revision: 1, ...classification } };
      }
    } else {
      if (!before) fail(400, '请选择知识记录');
      const publication = before.knowledgeLibrary;
      next = { ...before, version: before.version + 1, updatedAt: time };
      if (input.action === 'submit') {
        if (!knowledgeLibraryWritable(user, before)) fail(403, '请由起草人提交草稿');
        if (!text(before.data.nameZh) || (!text(before.data.answerText) && !context.documentReady))
          fail(422, '请填写正文，或等知识原件解析完成后提交');
        next.knowledgeLibrary = { ...publication, status: 'submitted' };
      } else if (input.action === 'removeAttachment') {
        if (!knowledgeLibraryWritable(user, before)) fail(403, '只可移除本人草稿中的附件');
        if (typeof input.fileId !== 'string') fail(400, '请选择要移除的附件');
        const result = store.db.prepare('DELETE FROM files WHERE id=? AND recordId=?').run(input.fileId, before.id);
        if (!result.changes) fail(404, '当前草稿没有这份附件');
      } else if (input.action === 'publish' || input.action === 'return') {
        if (publication.status !== 'submitted' || !canPublish(context, before, records)) fail(403, '请由该范围的发布负责人办理');
        if (input.action === 'return') {
          const reason = text(input.reason);
          if (!reason || reason.length > 1000) fail(422, '请填写退回意见（1000 字以内）');
          next.knowledgeLibrary = { ...publication, status: 'draft', returned: { at: time, by: user.id, name: user.name, reason } };
        } else {
          if (!text(before.data.answerText) && !context.documentReady) fail(422, '请等知识原件解析完成后发布');
          const previous = latest.get(publication.seriesId);
          if (previous?.id !== publication.previousId) fail(409, '知识已有更新的生效版本，请基于最新版修订');
          next = { ...next, frozen: true,
            data: { ...next.data, ownedBy: publication.ownerPersonId, belongsToOrg: [publication.organizationId], securityLevel: 'restricted' },
            knowledgeLibrary: { ...publication, status: 'published', confirmedBy: user.personId, confirmedAt: time } };
        }
      } else if (input.action === 'withdraw' || input.action === 'archive') {
        const withdraw = input.action === 'withdraw';
        const verb = withdraw ? '撤回' : '归档';
        if (!canPublish(context, before, records)) fail(403, `请由该范围的发布负责人${verb}`);
        const active = isActive(before, latest);
        if (withdraw && !active) fail(409, '请选择当前生效版本撤回');
        if (!withdraw && !isArchivable(before, active)) fail(409, '请选择已撤回或被替代且尚未归档的版本');
        const reason = text(input.reason);
        if (!reason || reason.length > 1000) fail(422, `请填写${verb}原因（1000 字以内）`);
        const disposition = { at: time, by: user.id, name: user.name, reason };
        next.knowledgeLibrary = withdraw ? { ...publication, status: 'withdrawn', withdrawal: disposition }
          : { ...publication, archive: disposition };
      } else if (input.action === 'revise') {
        if (!wasPublished(publication) || latest.get(publication.seriesId)?.id !== before.id) fail(409, '请选择最新发布版本修订');
        if (!canRevise(context, before, records)) fail(403, '请由起草人或发布负责人修订');
        const draft = records.filter(managed).find(record => live(record) && record.knowledgeLibrary.seriesId === publication.seriesId
          && !wasPublished(record.knowledgeLibrary));
        if (draft) {
          if (draft.knowledgeLibrary.owner === user.id) {
            context.onRevision?.(draft.id);
            return { item: describe(context, draft, records, latest) };
          }
          fail(409, '当前知识已有修订，请待本次修订完成');
        }
        const id = 'KnowledgeItem-' + randomUUID();
        next = { ...next, id, frozen: false, createdAt: time, version: 1,
          data: { ...before.data, entityId: id, ownedBy: user.personId },
          knowledgeLibrary: { seriesId: publication.seriesId, scope: publication.scope, organizationId: publication.organizationId,
            owner: user.id, ownerPersonId: user.personId, status: 'draft', revision: publication.revision + 1, previousId: before.id,
            category: publication.category, topic: publication.topic, sourceId: publication.sourceId, derivedBody: publication.derivedBody } };
      } else fail(400, '请选择知识办理操作');
    }
    store.save([next]);
    if (input.action === 'revise' && before) {
      const copy = store.db.prepare('INSERT INTO files(id,recordId,name,mediaType,size,sha256,createdAt,createdBy,content) SELECT ?,?,name,mediaType,size,sha256,?, ?,content FROM files WHERE id=?');
      for (const file of store.db.prepare('SELECT id FROM files WHERE recordId=?').all(before.id))
        copy.run(randomUUID(), next.id, time, user.id, file.id);
      context.onRevision?.(next.id);
    }
    store.audit(user.id, 'knowledge.library.' + input.action, next.id, '成功', '办理知识 v' + next.knowledgeLibrary.revision);
    const series = next.knowledgeLibrary.seriesId;
    if (wasPublished(next.knowledgeLibrary) && next.knowledgeLibrary.revision >= (latest.get(series)?.knowledgeLibrary.revision ?? 0)) {
      latest.set(series, next);
    }
    return { item: describe(context, next, records, latest) };
  });
}
