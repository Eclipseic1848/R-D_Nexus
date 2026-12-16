import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, Plus, Sparkles } from 'lucide-react';
import { diffChars, type Change } from 'diff';
import { api, dateText, newRequestId } from '../api/api.js';
import { useConversationDraft, type ConversationDrafts } from '../conversations/conversation-drafts.ts';
import { RecordAttachments } from '../records/RecordAttachments.jsx';
import { knowledgePublicationStatus } from '../../shared/knowledge/knowledge-status.ts';
import { knowledgeBodyParts, knowledgeMatch } from '../../shared/knowledge/knowledge-passages.mjs';
import { workspaceRoute } from '../workspace/workspace-route.js';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import './knowledge-library.css';

type Scope = 'department' | 'center';
const categoryLabels = { policy: '制度', manual: '手册', practice: '经验', businessRule: '业务口径' };
type Category = keyof typeof categoryLabels;
type KnowledgeSource = { id: string; title: string };
type KnowledgeDocument = { fileId: string; status: 'pending' | 'processing' | 'ready' | 'failed'; message?: string };
const documentStatus = { pending: '等待解析', processing: '正在解析', ready: '解析完成', failed: '解析失败' };
type Review = {
  ownerName?: string; dueOn?: string; version?: number; canSetReview: boolean; canManage: boolean; canCompleteReview: boolean; canGiveFeedback: boolean; due: boolean;
  canTransfer?: boolean; owners?: { id: string; name: string }[];
  feedback: { id: string; content: string; location?: string; openedAt: string; authorName?: string;
    status: 'open' | 'closed'; decision?: string }[];
  lastReview?: { decision: string; reason: string; actorName?: string; openedAt: string; revisionId?: string };
};
const reviewActions = { giveFeedback: '提交资料反馈', completeReview: '办理复审', setReviewDate: '设置复审日期', transferReview: '交接负责人' };
const reviewDecisions: Record<string, string> = { continue: '继续适用', revise: '发起修订', requestWithdrawal: '建议撤回' };
type ReviewAction = keyof typeof reviewActions;
type ReviewBasis = { version: number; reviewVersion?: number; feedbackIds: string[] };
type Disposition = { at: string; by: string; name?: string; reason: string };
const dispositionLabels = { return: '退回草稿', withdraw: '撤回发布', archive: '归档知识' };
const dispositionReasons = { return: '退回原因', withdraw: '撤回原因', archive: '归档原因' };
type DispositionAction = keyof typeof dispositionLabels;
type Entry = {
  id: string; title: string; body: string; managed: boolean; status: 'draft' | 'submitted' | 'published' | 'withdrawn' | 'existing';
  version: number; revision?: number; seriesId?: string; active: boolean; updatedAt?: string; sourceStatus?: string;
  scope?: Scope; organizationName?: string; ownerName?: string; confirmedAt?: string; confirmedBy?: string;
  canEdit: boolean; canRevise: boolean; canPublish: boolean; canWithdraw?: boolean; canArchive?: boolean;
  returned?: Disposition; withdrawal?: Disposition; archive?: Disposition;
  category?: Category; topic?: string; source?: KnowledgeSource;
  documents?: KnowledgeDocument[];
  comparisonText?: string;
  review?: Review;
};
type EntrySummary = Omit<Entry, 'body'> & { hit?: ReturnType<typeof knowledgeMatch> };
type Library = {
  items?: EntrySummary[]; item?: Entry | null; versions?: { id: string; revision: number }[];
  page?: number; pageCount?: number; pageSize?: number; total?: number;
  organizations: { id: string; name: string }[]; centerId?: string; canDraft: boolean;
  draftSetup?: 'configure' | 'contact';
};
type KnowledgeDraft = { title: string; body: string; scope: Scope; organizationId: string; requestId: string; version?: number; previousId?: string;
  category?: Category | ''; topic?: string; sourceId?: string };
type VersionComparison = { entry: Entry; previous: Entry; changes?: Change[] };
function entryStatus(entry: EntrySummary) {
  if (entry.status === 'existing') return ['业务参考资料', entry.sourceStatus && '原记录：' + entry.sourceStatus].filter(Boolean).join(' · ');
  return knowledgePublicationStatus(entry);
}

function KnowledgeReview({ review, recordVersion, location, busy, save, openRevision }: {
  review: Review; recordVersion: number; location: string | null; busy: boolean;
  save: (action: ReviewAction, fields: Record<string, string>, basis: ReviewBasis) => Promise<boolean>;
  openRevision: (id: string) => void;
}) {
  const [action, setAction] = useState<ReviewAction>();
  const [decision, setDecision] = useState('continue');
  const currentBasis = () => ({ version: recordVersion, reviewVersion: review.version,
    feedbackIds: review.feedback.filter(item => item.status === 'open').map(item => item.id) });
  const [basis, setBasis] = useState(currentBasis);
  const changed = action !== 'giveFeedback' && (basis.version !== recordVersion || basis.reviewVersion !== review.version);
  const last = review.lastReview, revisionId = last?.revisionId;
  const actions = {
    giveFeedback: review.canGiveFeedback, completeReview: review.canCompleteReview, setReviewDate: review.canSetReview,
    transferReview: review.canTransfer && !!review.owners?.length,
  };

  return <section className="knowledge-review" aria-label="反馈与复审">
    <h3>反馈与复审</h3>
    {(review.ownerName || review.dueOn || review.due) && <p>{[
      review.ownerName && `负责人 ${review.ownerName}`, review.dueOn && `复审日期 ${review.dueOn}`, review.due && '待复审',
    ].filter(Boolean).join(' · ')}</p>}
    {last && <div className="knowledge-disposition">
      <p>{['最近复审', reviewDecisions[last.decision], last.actorName, dateText(last.openedAt)]
        .filter(Boolean).join(' · ')}</p>
      <p className="knowledge-passage">{last.reason}</p>
      {revisionId && <button type="button" onClick={() => openRevision(revisionId)}>打开复审修订</button>}
    </div>}
    {Object.values(actions).some(Boolean) && <div className="button-row">
      {(Object.keys(actions) as ReviewAction[]).filter(key => actions[key]).map(key => <button type="button" key={key}
        aria-expanded={action === key} disabled={busy} data-tour={key === 'giveFeedback' ? 'knowledge-feedback' : undefined}
        onClick={() => { setAction(action === key ? undefined : key); setDecision('continue'); setBasis(currentBasis()); }}>{reviewActions[key]}</button>)}
    </div>}
    {action && actions[action] && <form className="knowledge-review-form" key={action} aria-label={reviewActions[action]} onSubmit={async event => {
      event.preventDefault();
      const fields = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value).trim()]));
      if (!changed && await save(action, fields, basis)) setAction(undefined);
    }}>
      {action === 'giveFeedback' && <>
        <label className="field"><span>条款位置</span><input name="location" defaultValue={location || ''} disabled={busy} /></label>
        <label className="field"><span>反馈内容</span><textarea name="content" rows={3} required disabled={busy} /></label>
      </>}
      {action === 'completeReview' && <>
        <label className="field"><span>复审结论</span><select name="decision" value={decision} onChange={event => setDecision(event.target.value)} disabled={busy}>
          {Object.entries(reviewDecisions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="field"><span>复审依据</span><textarea name="reason" rows={3} required disabled={busy} /></label>
      </>}
      {(action === 'setReviewDate' || action === 'completeReview' && decision === 'continue') &&
        <label className="field"><span>{action === 'setReviewDate' ? '复审日期' : '下次复审日期'}</span><input type="date"
          name="dueOn" defaultValue={action === 'setReviewDate' ? review.dueOn : undefined} disabled={busy} /></label>}
      {action === 'transferReview' && <label className="field"><span>接手人</span><select name="ownerId" defaultValue="" required disabled={busy}>
        <option value="" disabled>选择接手人</option>
        {review.owners?.map(owner => <option value={owner.id} key={owner.id}>{owner.name}</option>)}
      </select></label>}
      {changed && <p role="status">复审信息已有更新，请核对下方反馈和最新复审信息。
        <button type="button" disabled={busy} onClick={() => setBasis(currentBasis())}>已核对，继续办理</button>
      </p>}
      <div className="button-row"><button className="primary" type="submit" disabled={busy || changed}>{action === 'giveFeedback' ? '提交反馈' : '确认办理'}</button>
        <button type="button" disabled={busy} onClick={() => setAction(undefined)}>取消</button></div>
    </form>}
    {!!review.feedback.length && <ul className="knowledge-feedback-list">
      {review.feedback.map(item => <li key={item.id}>
        <p className="knowledge-passage">{item.content}</p>
        <small>{[item.authorName, dateText(item.openedAt), item.location,
          item.status === 'open' ? '待处理' : '已处理', item.decision && (reviewDecisions[item.decision] || item.decision),
        ].filter(Boolean).join(' · ')}</small>
      </li>)}
    </ul>}
  </section>;
}

export default function KnowledgeLibrary({ open, search, params, navigate, updateParams, drafts, sourceChoices = [] }: {
  open: (id: string) => void; search: (id?: string) => void | Promise<void>;
  params: URLSearchParams; navigate: (route: string) => void; updateParams: (patch: Record<string, string | null>) => void;
  drafts: ConversationDrafts; sourceChoices?: KnowledgeSource[];
}) {
  const [receipt, setReceipt] = useState<{ path: string; data: Library }>();
  const entryId = params.get('entry') || '', sourceLocation = params.get('location');
  const filter = params.get('filter') || 'current', query = params.get('q') || '';
  const category = params.get('category') || '', startingSource = params.get('source') || '';
  const requestedPage = params.get('page') || '1';
  const focusId = params.get('focusRecord');
  const draftKey = 'knowledge-editor:' + (entryId || (startingSource ? `source:${startingSource}` : ''));
  const [serialized, writeDraft] = useConversationDraft(drafts, draftKey);
  const draft: KnowledgeDraft | undefined = serialized ? JSON.parse(serialized) : undefined;
  const readId = entryId || draft?.previousId;
  const readPath = '/knowledge-library?' + new URLSearchParams(readId ? { entry: readId }
    : { filter, q: query, page: requestedPage, ...(category && { category }) });
  const [readError, setReadError] = useState<{ path: string; attempt: number; message: string }>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [comparison, setComparison] = useState<VersionComparison>();
  const [disposition, setDisposition] = useState<DispositionAction>();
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
    }, !readId && query.trim() ? 180 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [readPath, loadAttempt, readId, query]);

  const item = library?.item;
  const source = item?.source;
  const sourceTitle = (sourceChoices.find(choice => choice.id === draft?.sourceId)
    || (source?.id === draft?.sourceId ? source : undefined))?.title;
  const processingDocuments = item?.documents?.some(document => document.status === 'pending' || document.status === 'processing');
  useEffect(() => {
    if (!processingDocuments || busy || loadError) return;
    const timer = setTimeout(() => setLoadAttempt(value => value + 1), 2000);
    return () => clearTimeout(timer);
  }, [processingDocuments, busy, loadError, readPath, library]);
  const editing = Boolean(draft && (entryId ? item?.canEdit : options?.canDraft));
  const defaultScope = options?.organizations.length ? 'department' : 'center';
  const defaultOrganization = options?.organizations[0]?.id || '';
  const dirty = editing && draft && (draft.title !== (item?.title || '') || draft.body !== (item?.body || '')
    || (draft.category || '') !== (item?.category || '') || (draft.topic || '') !== (item?.topic || '')
    || (draft.sourceId || '') !== (item?.source?.id || '')
    || !item && (draft.scope !== defaultScope || draft.organizationId !== defaultOrganization));
  useEffect(() => {
    if (entryId || !startingSource || !options?.canDraft) return;
    if (!drafts.read(draftKey)) drafts.write(draftKey, JSON.stringify({ title: '', body: '',
      scope: defaultScope, organizationId: defaultOrganization, requestId: newRequestId(), sourceId: startingSource } satisfies KnowledgeDraft));
  }, [entryId, startingSource, options?.canDraft, drafts, draftKey, defaultScope, defaultOrganization]);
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
  const cannotResume = draft?.previousId && !item?.canEdit;
  function updateDraft(patch: Partial<KnowledgeDraft>) {
    if (draft) writeDraft(JSON.stringify({ ...draft, ...patch }));
  }
  useEffect(() => {
    if (sourceLocation && item?.id === entryId) passage.current?.focus();
  }, [sourceLocation, item?.id, item?.version, entryId]);
  useEffect(() => {
    if (!library || entryId || !focusId || editing) return;
    const button = document.querySelector<HTMLButtonElement>('[data-knowledge-id="' + CSS.escape(focusId) + '"]');
    button?.focus({ preventScroll: true });
    const position = window.history.state?.knowledgeListY;
    if (button && typeof position === 'number') window.scrollTo(0, position);
    else button?.scrollIntoView({ block: 'nearest' });
  }, [library, entryId, focusId, editing]);
  const { items: rows = [], versions = [], page = 1, pageCount = 1 } = library || {};
  const previousVersion = versions.find(version => version.revision === (item?.revision ?? 1) - 1);
  const visibleComparison = comparison?.entry.id === item?.id && comparison?.entry.version === item?.version ? comparison : undefined;

  function go(id: string, location?: string, category?: string) {
    setComparison(undefined);
    setDisposition(undefined);
    const next = new URLSearchParams(params);
    next.delete('source');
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
    const key = entry ? 'knowledge-editor:' + entry.id : entryId ? 'knowledge-editor:' : draftKey;
    if (!drafts.read(key)) drafts.write(key, JSON.stringify({ title: entry?.title || '', body: entry?.body || '',
      scope: defaultScope, organizationId: defaultOrganization,
      requestId: newRequestId(), version: entry?.version, category: entry?.category, topic: entry?.topic, sourceId: entry?.source?.id } satisfies KnowledgeDraft));
    if (!entry && entryId) go('');
    setNotice(''); setError('');
  }
  async function askSource(id?: string) {
    setBusy(true); setError('');
    try { await search(id); } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function act(action: 'save' | 'submit' | 'publish' | 'revise' | DispositionAction, reason?: string) {
    if (busy || (action === 'save' && (latestDraft || cannotResume))) return;
    const origin = window.location.hash;
    const stillHere = () => mounted.current && window.location.hash === origin;
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = {
        action, ...(item && { id: item.id, version: item.version }), ...(reason !== undefined && { reason }),
        ...(action === 'save' && draft && { title: draft.title, body: draft.body, category: draft.category || '',
          topic: draft.topic || '', sourceId: draft.sourceId || '', ...(item ? { version: draft.version } :
          { scope: draft.scope, organizationId: draft.organizationId, requestId: draft.requestId }) }),
      };
      const result: { item: Entry; memorySyncPending?: boolean } = await api('/knowledge-library', payload);
      if (action === 'save' && drafts.read(draftKey) === serialized) drafts.write(draftKey, '');
      if (!stillHere()) return;
      go(result.item.id, undefined, result.item.archive ? 'archived'
        : result.item.active ? 'current' : result.item.status === 'withdrawn' ? 'previous' : 'drafts');
      const notice = { save: '草稿已保存', submit: '已提交发布确认', publish: '新版本已生效', return: '已退回起草人',
        revise: '已创建修订草稿', withdraw: '发布已撤回', archive: '知识已归档' }[action];
      setNotice(result.memorySyncPending ? notice + '，共享记忆待同步。' : notice);
      setLoadAttempt(value => value + 1);
    } catch (cause) {
      if (!stillHere()) return;
      const failure = cause as Error & { status?: number; details?: { recordId: string; canResume: boolean } };
      if (action === 'save' && !item && failure.status === 409 && failure.details?.canResume) {
        updateDraft({ previousId: failure.details.recordId });
      } else if (action === 'save' && item && failure.status === 409) {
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

  async function retryDocument(fileId: string) {
    if (!item || busy) return;
    const origin = window.location.hash;
    setBusy(true); setError('');
    try {
      const result: { item: Entry } = await api('/knowledge-library', { action: 'retryDocument', id: item.id, fileId });
      setReceipt(current => current?.path === readPath ? { path: readPath, data: { ...current.data, item: result.item } } : current);
      if (mounted.current && window.location.hash === origin) setLoadAttempt(value => value + 1);
    } catch (cause) {
      if (mounted.current && window.location.hash === origin) setError((cause as Error).message);
    } finally { if (mounted.current) setBusy(false); }
  }

  async function compareVersions() {
    if (!item || !previousVersion || busy) return;
    if (visibleComparison) { setComparison(undefined); return; }
    const origin = window.location.hash;
    const stillHere = () => mounted.current && window.location.hash === origin;
    const readVersion = (id: string): Promise<Library> => api('/knowledge-library?' + new URLSearchParams({ entry: id, compare: '1' }));
    setBusy(true); setError('');
    try {
      const [{ item: entry }, { item: previous }] = await Promise.all([readVersion(item.id), readVersion(previousVersion.id)]);
      if (!stillHere()) return;
      if (!entry || !previous) { setError('当前账号无法查看用于对比的版本'); return; }
      if (entry.version !== item.version) {
        setError('知识内容已有更新，请核对后重新对比。');
        setLoadAttempt(value => value + 1);
        return;
      }
      const changes = diffChars(previous.comparisonText ?? previous.body, entry.comparisonText ?? entry.body, { timeout: 100 });
      setComparison({ entry, previous, changes });
    } catch (cause) {
      if (stillHere()) setError((cause as Error).message);
    } finally { if (mounted.current) setBusy(false); }
  }

  async function saveReview(action: ReviewAction, fields: Record<string, string>, basis: ReviewBasis) {
    if (!item || busy) return false;
    const origin = window.location.hash;
    const stillHere = () => mounted.current && window.location.hash === origin;
    setBusy(true); setError(''); setNotice('');
    try {
      const result: { item: Entry } = await api('/knowledge-library', {
        action, id: item.id, version: basis.version, reviewVersion: basis.reviewVersion, ...fields,
        ...(action === 'completeReview' && { feedbackIds: basis.feedbackIds }),
      });
      if (!stillHere()) return true;
      if (result.item.id !== item.id) go(result.item.id, undefined, 'drafts');
      else setReceipt(current => current?.path === readPath ? { path: readPath, data: { ...current.data, item: result.item } } : current);
      setLoadAttempt(value => value + 1);
      setNotice({ giveFeedback: '反馈已提交', completeReview: '复审结论已记录', setReviewDate: '复审日期已更新', transferReview: '负责人已交接' }[action]);
      return true;
    } catch (cause) {
      if (stillHere()) {
        const failure = cause as Error & { status?: number };
        setError(failure.message);
        if (failure.status === 409) setLoadAttempt(value => value + 1);
      }
      return false;
    } finally { if (mounted.current) setBusy(false); }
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
      <div className="panel-title"><h2>{readId ? '修改草稿' : '起草知识'}</h2></div>
      {cannotResume && library && <p role="alert">原稿已不能修改，请保留填写内容并核对原稿状态。</p>}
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
            updateDraft({ title: latestDraft.title, body: latestDraft.body, version: latestDraft.version,
              category: latestDraft.category, topic: latestDraft.topic, sourceId: latestDraft.source?.id }); setError('');
          }}>采用最新版</button>
        </div>
      </div>}
      <label className="field"><span>标题</span><input required maxLength={160} disabled={busy} value={draft.title} onChange={event => updateDraft({ title: event.target.value })} /></label>
      <div className="button-row">
        <label className="field"><span id="knowledge-category-label">知识类型</span><select aria-labelledby="knowledge-category-label"
          value={draft.category || ''} disabled={busy}
          onChange={event => updateDraft({ category: event.target.value as Category | '' })}>
          <option value="">选择类型</option>
          {Object.entries(categoryLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="field"><span>主题</span><input value={draft.topic || ''} maxLength={80} disabled={busy}
          onChange={event => updateDraft({ topic: event.target.value })} /></label>
      </div>
      <label className="field"><span id="knowledge-source-label">原业务来源</span><input value={draft.sourceId || ''} list="knowledge-source-choices"
        aria-labelledby="knowledge-source-label"
        placeholder="输入或选择业务记录编号" maxLength={160} disabled={busy}
        onChange={event => updateDraft({ sourceId: event.target.value })} />
        <datalist id="knowledge-source-choices">{sourceChoices.map(source => <option value={source.id} label={source.title} key={source.id} />)}</datalist>
        {sourceTitle && <small>{sourceTitle}</small>}
      </label>
      <label className="field"><span id="knowledge-body-label">正文</span><textarea aria-labelledby="knowledge-body-label" rows={10} maxLength={48000} disabled={busy}
        value={draft.body} onChange={event => updateDraft({ body: event.target.value })} />
        <small>可填写正文，或保存草稿后上传 PDF、Word 原件。</small></label>
      {!readId && <div className="button-row">
        <label className="field"><span>发布范围</span><select data-tour="knowledge-scope" value={draft.scope} disabled={busy} onChange={event => updateDraft({ scope: event.target.value as Scope })}>
          {Boolean(options?.organizations.length) && <option value="department">部门内使用</option>}
          {options?.centerId && <option value="center">研发中心统一使用</option>}
        </select></label>
        {draft.scope === 'department' && <label className="field"><span>所属部门</span><select required disabled={busy} value={draft.organizationId}
          onChange={event => updateDraft({ organizationId: event.target.value })}>
          {options?.organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
        </select></label>}
      </div>}
      <div className="button-row"><button className="primary" type="submit" disabled={busy || !!latestDraft || !!cannotResume}>保存草稿</button>
        <button type="button" disabled={busy} onClick={() => {
          writeDraft('');
          if (startingSource) updateParams({ source: null });
        }}>取消</button></div>
    </form> : item ? <section className="panel knowledge-detail">
      <div className="panel-title"><div><h2>{item.title}</h2>
        <p>{[item.revision && '第 ' + item.revision + ' 版', item.category && categoryLabels[item.category], item.topic,
          item.organizationName, entryStatus(item), item.managed && item.ownerName && '起草人 ' + item.ownerName]
          .filter(Boolean).join(' · ')}</p></div><button type="button" onClick={() => pick('')}>返回知识库列表</button></div>
      <div className="knowledge-content">
      {(item.status === 'published' || item.status === 'withdrawn') && <p>{item.confirmedBy ? '发布人 ' + item.confirmedBy + ' · ' : ''}
        {dateText(item.confirmedAt)}</p>}
      {source && <p>原业务来源　<button type="button" className="text-button" onClick={() => open(source.id)}>{source.title}</button></p>}
      {(['returned', 'withdrawal', 'archive'] as const).map(key => {
        const record = item[key];
        const label = { returned: '退回', withdrawal: '撤回', archive: '归档' }[key];
        return record && <div className="knowledge-disposition" key={key}>
          <p>{label}人 {record.name || record.by} · {dateText(record.at)}</p>
          <p className="knowledge-passage">{label}原因　{record.reason}</p>
        </div>;
      })}
      {knowledgeBodyParts(item.body).map(part => {
        const match = part.location === sourceLocation && item.id === entryId;
        return <p key={part.location} ref={match ? passage : undefined} tabIndex={match ? -1 : undefined}
          className="knowledge-passage">{part.text}</p>;
      })}
      <div className="button-row">
        {item.canEdit && <button type="button" onClick={() => edit(item)} disabled={busy}>修改草稿</button>}
        {item.canEdit && <button className="primary" type="button" data-tour="knowledge-submit" onClick={() => void act('submit')} disabled={busy}>提交发布确认</button>}
        {item.canPublish && <button className="primary" type="button" data-tour="knowledge-publish" onClick={() => void act('publish')} disabled={busy}>确认发布</button>}
        {item.canPublish && <button type="button" onClick={() => setDisposition('return')} disabled={busy}>退回草稿</button>}
        {item.canRevise && <button type="button" data-tour="knowledge-revise" onClick={() => void act('revise')} disabled={busy}>起草修订</button>}
        {item.canWithdraw && <button type="button" onClick={() => setDisposition('withdraw')} disabled={busy}>撤回发布</button>}
        {item.canArchive && <button type="button" onClick={() => setDisposition('archive')} disabled={busy}>归档知识</button>}
        {(!item.managed || item.active) && <button type="button" {...assistantPurposeProps('knowledge.search')} disabled={busy} onClick={() => void askSource(item.id)}><Sparkles size={16} aria-hidden="true" />查这份资料</button>}
        {!item.managed && <button type="button" onClick={() => open(item.id)}>打开原业务记录</button>}
      </div>
      {disposition && { withdraw: item.canWithdraw, archive: item.canArchive, return: item.canPublish }[disposition] && <form className="knowledge-disposition"
        key={disposition} aria-label={dispositionLabels[disposition]} onSubmit={event => {
          event.preventDefault();
          const reason = String(new FormData(event.currentTarget).get('reason')).trim();
          void act(disposition, reason);
        }}>
        <label className="field"><span>{dispositionReasons[disposition]}</span>
          <textarea name="reason" rows={3} maxLength={1000} required disabled={busy} /></label>
        <div className="button-row"><button className="primary" type="submit" disabled={busy}>确认{dispositionLabels[disposition]}</button>
          <button type="button" disabled={busy} onClick={() => setDisposition(undefined)}>取消</button></div>
      </form>}
      {!!versions?.length && <div className="button-row"><span>其他已发布版本</span>{versions.map(version =>
        <button key={version.id} type="button" onClick={() => pick(version.id)}>第 {version.revision} 版</button>)}
        {previousVersion && <button type="button" aria-expanded={!!visibleComparison} aria-controls="knowledge-version-comparison"
          disabled={busy} onClick={() => void compareVersions()}>与上一版对比</button>}
      </div>}
      {visibleComparison && <section className="knowledge-version-compare" id="knowledge-version-comparison" aria-label="版本对比">
        {(['previous', 'entry'] as const).map(side => {
          const version = visibleComparison[side];
          const body = version.comparisonText ?? version.body;
          const changes = visibleComparison.changes?.filter(change => side === 'previous' ? !change.added : !change.removed);
          return <div key={version.id}>
            <h3>第 {version.revision} 版</h3>
            <p>{version.title}</p>
            {body ? <p className="knowledge-passage">{changes ? changes.map((change, index) => change.added ? <ins key={index}>{change.value}</ins>
              : change.removed ? <del key={index}>{change.value}</del> : change.value) : body}</p>
              : <p>请查阅该版本的附件原件。</p>}
            {side === 'previous' && <button type="button" onClick={() => pick(version.id)}>打开第 {version.revision} 版原件</button>}
          </div>;
        })}
      </section>}
      <RecordAttachments key={item.id} record={{ id: item.id, version: item.version, canEdit: item.canEdit, frozen: !item.canEdit }}
        removeFile={item.canEdit ? removeAttachment : undefined} onUploaded={() => setLoadAttempt(value => value + 1)}
        renderFileStatus={file => {
          const document = item.documents?.find(entry => entry.fileId === file.id);
          if (!document) return;
          return <>
            <small role="status">{documentStatus[document.status]}{document.message && `：${document.message}`}</small>
            {item.canEdit && document.status === 'failed' && <button className="text-button knowledge-document-retry" type="button"
              aria-label={'重新解析 ' + file.name} disabled={busy} onClick={() => void retryDocument(file.id)}>重新解析</button>}
          </>;
        }} />
      {item.review && <KnowledgeReview key={'review:' + item.id} review={item.review} recordVersion={item.version} location={sourceLocation} busy={busy}
        save={saveReview} openRevision={id => pick(id)} />}
      </div>
    </section> : entryId ? <section className="panel content-panel">
      {library ? <p role="status">当前账号无法查看这份知识</p> : !loadError && <p role="status">正在读取知识详情…</p>}
      <button type="button" onClick={() => pick('')}>返回知识库列表</button>
    </section> : <section className="panel knowledge-directory">
      <div className="panel-title"><h2>资料</h2><div className="button-row">
        <select aria-label="筛选版本" value={filter} onChange={event => updateParams({ filter: event.target.value, focusRecord: null, page: null })}>
          <option value="current">当前生效知识</option><option value="reference">业务参考资料</option>
          <option value="previous">历史发布版本</option><option value="drafts">草稿与待发布</option><option value="all">全部可见资料</option>
          <option value="archived">归档记录</option>
        </select>
        <select aria-label="筛选知识类型" value={category} onChange={event => updateParams({ category: event.target.value || null, focusRecord: null, page: null })}>
          <option value="">全部类型</option>
          {Object.entries(categoryLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <input type="search" aria-label="搜索知识" placeholder="搜索标题、主题或正文"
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
          <small>{[entry.category && categoryLabels[entry.category], entry.organizationName, entry.revision && '第 ' + entry.revision + ' 版', entryStatus(entry)]
            .filter(Boolean).join(' · ')}</small>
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
