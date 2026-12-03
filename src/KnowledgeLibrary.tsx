import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, Plus, Sparkles } from 'lucide-react';
import { api, dateText, newRequestId } from './api.js';
import { useConversationDraft, type ConversationDrafts } from './conversation-drafts.ts';
import { RecordAttachments } from './RecordAttachments.jsx';
import { knowledgeBodyParts, knowledgeMatch } from '../shared/knowledge-passages.mjs';
import { workspaceRoute } from './workspace-route.js';
import { assistantPurposeProps } from './assistant-purpose.js';
import './knowledge-library.css';

type Scope = 'department' | 'center';
type Entry = {
  id: string; title: string; body: string; managed: boolean; status: 'draft' | 'submitted' | 'published' | 'withdrawn' | 'existing';
  version: number; revision?: number; seriesId?: string; active: boolean; updatedAt?: string; sourceStatus?: string;
  scope?: Scope; organizationName?: string; ownerName?: string; confirmedAt?: string; confirmedBy?: string;
  canEdit: boolean; canRevise: boolean; canPublish: boolean; canWithdraw?: boolean;
};
type EntrySummary = Omit<Entry, 'body'> & { hit?: ReturnType<typeof knowledgeMatch> };
type Library = {
  items?: EntrySummary[]; item?: Entry | null; versions?: { id: string; revision: number }[];
  page?: number; pageCount?: number; pageSize?: number; total?: number;
  organizations: { id: string; name: string }[]; centerId?: string; canDraft: boolean;
  draftSetup?: 'configure' | 'contact';
};
type KnowledgeDraft = { title: string; body: string; scope: Scope; organizationId: string; requestId: string; version?: number };
function entryStatus(entry: EntrySummary) {
  if (entry.status === 'existing') return ['业务参考资料', entry.sourceStatus && '原记录：' + entry.sourceStatus].filter(Boolean).join(' · ');
  if (entry.status === 'published') return entry.active ? '已发布 · 当前生效' : '已发布 · 历史版本';
  if (entry.status === 'withdrawn') return '已撤回';
  return entry.status === 'draft' ? '草稿' : '待发布';
}

export default function KnowledgeLibrary({ open, search, params, navigate, updateParams, drafts }: {
  open: (id: string) => void; search: (id?: string) => void | Promise<void>;
  params: URLSearchParams; navigate: (route: string) => void; updateParams: (patch: Record<string, string | null>) => void;
  drafts: ConversationDrafts;
}) {
  const [receipt, setReceipt] = useState<{ path: string; data: Library }>();
  const entryId = params.get('entry') || '', sourceLocation = params.get('location');
  const filter = params.get('filter') || 'current', query = params.get('q') || '';
  const requestedPage = params.get('page') || '1';
  const readPath = '/knowledge-library?' + new URLSearchParams(entryId ? { entry: entryId } : { filter, q: query, page: requestedPage });
  const focusId = params.get('focusRecord');
  const [serialized, writeDraft] = useConversationDraft(drafts, 'knowledge-editor:' + entryId);
  const draft: KnowledgeDraft | undefined = serialized ? JSON.parse(serialized) : undefined;
  const [readError, setReadError] = useState<{ path: string; attempt: number; message: string }>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const passage = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(false);
  const library = receipt?.path === readPath ? receipt.data : undefined;
  const options = receipt?.data;
  const loadError = readError?.path === readPath && readError.attempt === loadAttempt ? readError.message : '';

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api(readPath).then(data => {
        if (active) {
          setReceipt({ path: readPath, data });
          setReadError(undefined);
        }
      }).catch((cause: Error) => { if (active) setReadError({ path: readPath, attempt: loadAttempt, message: cause.message }); });
    }, !entryId && query.trim() ? 180 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [readPath, loadAttempt, entryId, query]);

  const item = library?.item;
  const editing = Boolean(draft && (entryId ? item?.canEdit : options?.canDraft));
  const defaultScope = options?.organizations.length ? 'department' : 'center';
  const defaultOrganization = options?.organizations[0]?.id || '';
  const dirty = editing && draft && (draft.title !== (item?.title || '') || draft.body !== (item?.body || '')
    || !item && (draft.scope !== defaultScope || draft.organizationId !== defaultOrganization));
  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
  const latestDraft = draft && item?.canEdit && draft.version !== item.version ? item : undefined;
  function updateDraft(patch: Partial<KnowledgeDraft>) {
    if (draft) writeDraft(JSON.stringify({ ...draft, ...patch }));
  }
  useEffect(() => {
    if (sourceLocation && item?.id === entryId) passage.current?.focus();
  }, [sourceLocation, item, entryId]);
  useEffect(() => {
    if (!library || entryId || !focusId || editing) return;
    const button = document.querySelector<HTMLButtonElement>('[data-knowledge-id="' + CSS.escape(focusId) + '"]');
    button?.focus({ preventScroll: true });
    const position = window.history.state?.knowledgeListY;
    if (button && typeof position === 'number') window.scrollTo(0, position);
    else button?.scrollIntoView({ block: 'nearest' });
  }, [library, entryId, focusId, editing]);
  const { items: rows = [], versions = [], page = 1, pageCount = 1 } = library || {};

  function go(id: string, location?: string, category?: string) {
    const next = new URLSearchParams(params);
    if (id) next.set('entry', id); else next.delete('entry');
    if (location) next.set('location', location); else next.delete('location');
    if (category) {
      next.set('filter', category);
      if (category !== filter) { next.delete('page'); next.delete('q'); next.delete('focusRecord'); }
    }
    if (!id && entryId && !next.has('focusRecord')) next.set('focusRecord', entryId);
    if (id && !entryId && !category) {
      next.set('focusRecord', id);
      updateParams({ focusRecord: id });
      window.history.replaceState({ ...window.history.state, knowledgeListY: window.scrollY }, '');
    }
    navigate(workspaceRoute('knowledge-library', next));
  }
  function pick(id: string, location?: string) {
    go(id, location); setNotice(''); setError('');
  }
  function edit(entry?: Entry) {
    const key = 'knowledge-editor:' + (entry?.id || '');
    if (!drafts.read(key)) drafts.write(key, JSON.stringify({ title: entry?.title || '', body: entry?.body || '',
      scope: defaultScope, organizationId: defaultOrganization,
      requestId: newRequestId(), version: entry?.version } satisfies KnowledgeDraft));
    if (!entry && entryId) go('');
    setNotice(''); setError('');
  }
  async function askSource(id?: string) {
    setBusy(true); setError('');
    try { await search(id); } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function act(action: 'save' | 'submit' | 'publish' | 'return' | 'revise' | 'withdraw') {
    if (busy || (action === 'save' && latestDraft)) return;
    const origin = window.location.hash;
    const draftKey = 'knowledge-editor:' + entryId;
    const stillHere = () => mounted.current && window.location.hash === origin;
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = {
        action, ...(item && { id: item.id, version: item.version }),
        ...(action === 'save' && draft && { title: draft.title, body: draft.body, ...(item ? { version: draft.version } :
          { scope: draft.scope, organizationId: draft.organizationId, requestId: draft.requestId }) }),
      };
      const result: { item: Entry; memorySyncPending?: boolean } = await api('/knowledge-library', payload);
      if (action === 'save' && drafts.read(draftKey) === serialized) drafts.write(draftKey, '');
      if (!stillHere()) return;
      go(result.item.id, undefined, result.item.status === 'published' ? 'current' : result.item.status === 'withdrawn' ? 'previous' : 'drafts');
      const notice = { save: '草稿已保存', submit: '已提交发布确认', publish: '新版本已生效', return: '已退回起草人',
        revise: '已创建修订草稿', withdraw: '发布已撤回' }[action];
      setNotice(result.memorySyncPending ? notice + '，共享记忆待同步。' : notice);
      setLoadAttempt(value => value + 1);
    } catch (cause) {
      if (!stillHere()) return;
      const failure = cause as Error & { status?: number };
      if (action === 'save' && item && failure.status === 409) {
        setError('草稿已有更新，请核对最新版后继续。');
        setLoadAttempt(value => value + 1);
      } else setError(failure.message);
    } finally { if (mounted.current) setBusy(false); }
  }
  async function removeAttachment(fileId: string) {
    if (!item || busy) throw new Error('当前知识正在更新，请稍后再移除');
    setBusy(true);
    try {
      const result: { item: Entry } = await api('/knowledge-library', { action: 'removeAttachment', id: item.id, version: item.version, fileId });
      setReceipt(current => current?.path === readPath ? { path: readPath, data: { ...current.data, item: result.item } } : current);
    } finally { setBusy(false); }
  }

  const retry = <div className="knowledge-notice"><p className="error" role="alert">{loadError}</p>
    <button type="button" onClick={() => setLoadAttempt(value => value + 1)}>重新读取</button></div>;
  if (!options && !entryId) return loadError ? retry : <p role="status">正在读取知识库…</p>;
  return <div className="knowledge-library" data-tour-page={editing ? 'knowledge-library/editor'
    : item ? item.canPublish ? 'knowledge-library/review' : item.canEdit ? 'knowledge-library/draft' : 'knowledge-library/detail'
    : !entryId && library && !loadError ? 'knowledge-library' : undefined}>
    <div className="heading-actions">
      <button type="button" {...assistantPurposeProps('knowledge.search')} disabled={busy} onClick={() => void askSource()}><Sparkles size={16} aria-hidden="true" />查研发知识</button>
      {options?.canDraft && <button className="primary" type="button" disabled={busy} onClick={() => edit()}>
        <Plus size={16} aria-hidden="true" />起草知识
      </button>}
    </div>
    {loadError && retry}
    {!entryId && options?.draftSetup && <div className="knowledge-notice">
      <p>{options.draftSetup === 'configure'
        ? '请在组织与团队登记知识发布组织，再起草知识。'
        : '当前没有可用的知识发布范围，请联系管理员核对所属组织。'}</p>
      {options.draftSetup === 'configure' && <button type="button" onClick={() => navigate('D01/organizations')}>前往组织与团队</button>}
    </div>}
    {error && !latestDraft && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {editing && draft ? <form className="panel knowledge-editor" onSubmit={event => { event.preventDefault(); void act('save'); }}>
      <div className="panel-title"><h2>{item ? '修改草稿' : '起草知识'}</h2></div>
      {latestDraft && <div className="field">
        <p role="status">草稿已有更新。请核对最新内容后，继续修改自己的草稿或采用最新版。</p>
        <details>
          <summary>查看最新版</summary>
          <strong>{latestDraft.title}</strong>
          <p className="knowledge-passage">{latestDraft.body}</p>
        </details>
        <div className="button-row">
          <button type="button" onClick={() => {
            updateDraft({ version: latestDraft.version }); setError('');
          }}>保留我的填写并继续修改</button>
          <button type="button" onClick={() => {
            updateDraft({ title: latestDraft.title, body: latestDraft.body, version: latestDraft.version }); setError('');
          }}>采用最新版</button>
        </div>
      </div>}
      <label className="field"><span>标题</span><input required maxLength={160} disabled={busy} value={draft.title} onChange={event => updateDraft({ title: event.target.value })} /></label>
      <label className="field"><span id="knowledge-body-label">正文</span><textarea aria-labelledby="knowledge-body-label" rows={10} required maxLength={48000} disabled={busy}
        value={draft.body} onChange={event => updateDraft({ body: event.target.value })} /></label>
      {!item && <div className="button-row">
        <label className="field"><span>发布范围</span><select value={draft.scope} disabled={busy} onChange={event => updateDraft({ scope: event.target.value as Scope })}>
          {Boolean(options?.organizations.length) && <option value="department">部门内使用</option>}
          {options?.centerId && <option value="center">研发中心统一使用</option>}
        </select></label>
        {draft.scope === 'department' && <label className="field"><span>所属部门</span><select required disabled={busy} value={draft.organizationId}
          onChange={event => updateDraft({ organizationId: event.target.value })}>
          {options?.organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
        </select></label>}
      </div>}
      <div className="button-row"><button className="primary" type="submit" disabled={busy || !!latestDraft}>保存草稿</button>
        <button type="button" disabled={busy} onClick={() => writeDraft('')}>取消</button></div>
    </form> : item ? <section className="panel knowledge-detail">
      <div className="panel-title"><div><h2>{item.title}</h2>
        <p>{[item.revision && '第 ' + item.revision + ' 版', item.organizationName, entryStatus(item), item.managed && item.ownerName && '起草人 ' + item.ownerName]
          .filter(Boolean).join(' · ')}</p></div><button type="button" onClick={() => pick('')}>返回知识库列表</button></div>
      <div className="knowledge-content">
      {(item.status === 'published' || item.status === 'withdrawn') && <p>{item.confirmedBy ? '发布人 ' + item.confirmedBy + ' · ' : ''}
        {dateText(item.confirmedAt)}</p>}
      {knowledgeBodyParts(item.body).map(part => {
        const match = part.location === sourceLocation && item.id === entryId;
        return <p key={part.location} ref={match ? passage : undefined} tabIndex={match ? -1 : undefined}
          className="knowledge-passage">{part.text}</p>;
      })}
      <div className="button-row">
        {item.canEdit && <button type="button" onClick={() => edit(item)} disabled={busy}>修改草稿</button>}
        {item.canEdit && <button className="primary" type="button" data-tour="knowledge-submit" onClick={() => void act('submit')} disabled={busy}>提交发布确认</button>}
        {item.canPublish && <button className="primary" type="button" data-tour="knowledge-publish" onClick={() => void act('publish')} disabled={busy}>确认发布</button>}
        {item.canPublish && <button type="button" onClick={() => void act('return')} disabled={busy}>退回草稿</button>}
        {item.canRevise && <button type="button" data-tour="knowledge-revise" onClick={() => void act('revise')} disabled={busy}>起草修订</button>}
        {item.canWithdraw && <button type="button" onClick={() => void act('withdraw')} disabled={busy}>撤回发布</button>}
        {(!item.managed || item.status === 'published') && <button type="button" {...assistantPurposeProps('knowledge.search')} disabled={busy} onClick={() => void askSource(item.id)}><Sparkles size={16} aria-hidden="true" />查这份资料</button>}
        {!item.managed && <button type="button" onClick={() => open(item.id)}>打开原业务记录</button>}
      </div>
      {!!versions?.length && <div className="button-row"><span>其他已发布版本</span>{versions.map(version =>
        <button key={version.id} type="button" onClick={() => pick(version.id)}>第 {version.revision} 版</button>)}</div>}
      <RecordAttachments key={item.id} record={{ id: item.id, version: item.version, canEdit: item.canEdit, frozen: !item.canEdit }}
        removeFile={item.canEdit ? removeAttachment : undefined} />
      </div>
    </section> : entryId ? <section className="panel content-panel">
      {library ? <p role="status">当前账号无法查看这份知识</p> : !loadError && <p role="status">正在读取知识详情…</p>}
      <button type="button" onClick={() => pick('')}>返回知识库列表</button>
    </section> : <section className="panel knowledge-directory">
      <div className="panel-title"><h2>资料</h2><div className="button-row">
        <select aria-label="筛选版本" value={filter} onChange={event => updateParams({ filter: event.target.value, focusRecord: null, page: null })}>
          <option value="current">当前生效知识</option><option value="reference">业务参考资料</option>
          <option value="previous">历史发布版本</option><option value="drafts">草稿与待发布</option><option value="all">全部可见资料</option>
        </select>
        <input type="search" aria-label="搜索知识" placeholder="搜索标题或正文"
          value={query} onChange={event => updateParams({ q: event.target.value, focusRecord: null, page: null })} />
      </div></div>
      {!library && !loadError && <p className="knowledge-empty" role="status">正在读取知识目录…</p>}
      {library && !rows.length && !loadError && <p className="knowledge-empty">当前没有符合条件的资料</p>}
      {!!rows.length && <div className="knowledge-column-titles" aria-hidden="true"><span>资料名称</span><span>状态与版本</span></div>}
      <ul className="knowledge-rows">
        {rows.map(entry => {
          const hit = entry.hit;
          return <li key={entry.id} className="knowledge-row">
          <button type="button" data-knowledge-id={entry.id} aria-label={entry.title || '未命名知识'} aria-describedby={hit ? 'knowledge-hit-' + entry.id : undefined} onClick={() => pick(entry.id, hit?.location)}>
            <BookOpen size={15} aria-hidden="true" /><span>{entry.title || '未命名知识'}
              {hit && <span className="knowledge-hit" id={'knowledge-hit-' + entry.id}><small>{[hit.section, hit.location].filter(Boolean).join(' · ')}</small><br />{hit.before}<mark>{hit.match}</mark>{hit.after}</span>}
            </span>
          </button>
          <small>{[entry.organizationName, entry.revision && '第 ' + entry.revision + ' 版', entryStatus(entry)].filter(Boolean).join(' · ')}</small>
        </li>; })}
      </ul>
      {pageCount > 1 && <div className="pagination"><span>共 {library?.total} 条 · 每页 {library?.pageSize} 条</span><div>
        <button type="button" aria-label="上一页" disabled={page === 1} onClick={() => updateParams({ page: String(page - 1), focusRecord: null })}><ChevronLeft size={16} /></button>
        <span>{page} / {pageCount}</span><button type="button" aria-label="下一页" disabled={page === pageCount}
          onClick={() => updateParams({ page: String(page + 1), focusRecord: null })}><ChevronRight size={16} /></button>
      </div></div>}
    </section>}
  </div>;
}
