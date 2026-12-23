import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Search, Sparkles, Star } from 'lucide-react';
import type { SkillHubSkill } from '../../server/skills/skillhub.ts';
import SkillAuthoring, { reviewStatusLabel } from './SkillAuthoring.js';
import type { SkillScope } from './SkillAuthoring.js';
import { skillAssistantOptions } from '../../shared/skills/skill-assistants.mjs';
import { api } from '../api/api.js';
import { Badge } from '../components/Badge.jsx';
import { DetailDialog } from '../components/DetailDialog.js';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import SkillMarkdown from './SkillMarkdown.js';
import { workspaceRoute } from '../workspace/workspace-route.js';
import { shanghaiDateTime } from '../../shared/time/time.mjs';
import './skill-center.css';

type Lifecycle = { status: 'paused' | 'archived'; versionId: number; reason: string } | null;
type Method = SkillHubSkill & { sourceRecordId?: string; lifecycle?: Lifecycle; starred?: boolean; analysisDefault?: boolean;
  assistantScopes?: string[]; assistantScenarios?: Record<string, string> };
type Detail = { skill: Method; body: string; starred: boolean; canManage: boolean; lifecycle: Lifecycle; canAssociate?: boolean };
type Catalog = {
  issue?: string;
  canImport?: boolean;
  canMaintain?: boolean;
  more?: boolean;
  hasFavorites?: boolean;
  assistantOptions?: { id: string; label: string }[];
  sourceTitle?: string;
  recentIssue?: string;
  skills: Method[];
  recent?: { threadId: string; messageId: string; skillId: string; title: string; time: string; name: string; version: string; route?: string }[];
};
type Review = { id: number; skillName: string; displayName: string; version: string; status: string; submittedAt: string; submitter?: string; reason?: string };
type ReviewDetail = Review & {
  markdown: string;
  changelog?: string;
  canDecide: boolean;
  scope?: SkillScope;
  previousScope?: SkillScope;
  previousVersion?: string;
  source?: { id: string; name: string };
  previousRejection?: { reason: string; version: string; reviewedAt: string };
};

function selection(skill: SkillHubSkill) {
  return [skill.id, skill.namespace, skill.slug].join('/');
}

function lifecycleLabel(lifecycle?: Lifecycle) {
  if (lifecycle?.status === 'paused') return '已停用';
  if (lifecycle?.status === 'archived') return '已归档';
  return '使用中';
}

function SkillDetail({ skill, changed, onStar, sourceRecordId, sourceTitle, onAssociated, close }: {
  skill: Method;
  changed: (lifecycle: Lifecycle, skill: Method) => void;
  onStar: (starred: boolean) => void;
  sourceRecordId?: string;
  sourceTitle?: string;
  onAssociated?: (skill: Method) => void;
  close: () => void;
}) {
  const skillKey = selection(skill);
  const listStar = skill.starred;
  const [detail, setDetail] = useState<Detail>();
  const [attempt, setAttempt] = useState(0);
  const [versionChanged, setVersionChanged] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmArchive, setConfirmArchive] = useState(false);
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ skill: skillKey });
    if (sourceRecordId) params.set('source', sourceRecordId);
    api('/skill-center/detail?' + params).then((value: Detail) => {
      if (active) setDetail(value);
    }).catch((cause: Error) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [skillKey, sourceRecordId, attempt]);

  function reload() {
    setDetail(undefined);
    setError('');
    setVersionChanged(false);
    setConfirmArchive(false);
    setAttempt(value => value + 1);
  }

  async function update(action: 'star' | 'pause' | 'resume' | 'activate' | 'archive' | 'associate') {
    if (!detail || versionChanged) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      if (action === 'star') {
        const { starred } = await api('/skill-center/star', { skill: skillKey }, (listStar ?? detail.starred) ? 'DELETE' : 'PUT');
        setDetail({ ...detail, starred });
        onStar(starred);
      } else if (action === 'associate') {
        await api('/skill-center/source', { skill: skillKey, recordId: sourceRecordId, expectedVersionId: detail.skill.versionId }, 'PUT');
        onAssociated?.(detail.skill);
      } else {
        const { lifecycle } = await api('/skill-center/lifecycle', {
          skill: skillKey, action, reason: reason.trim(), expectedVersionId: detail.skill.versionId,
        }, 'PUT');
        setDetail({ ...detail, lifecycle });
        changed(lifecycle, detail.skill);
        setNotice({ pause: '已停用办理方法。', resume: '已恢复办理方法。', activate: '已启用新版办理方法。', archive: '已归档办理方法。' }[action]);
        setReason('');
        setConfirmArchive(false);
      }
    } catch (cause) {
      const failure = cause as Error & { status?: number };
      if (failure.status === 403 || failure.status === 404) setDetail(undefined);
      if (failure.status === 409 && action !== 'star') setVersionChanged(true);
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const activatingNewVersion = detail?.lifecycle?.status === 'paused' && detail.lifecycle.versionId !== detail.skill.versionId;
  return <DetailDialog label="技能详情" title={skill.displayName || skill.slug} onDismiss={close} busy={busy}>
    {error && <div role="alert" className="error">{error} {(!detail || versionChanged) && <button type="button" onClick={reload}>重新读取详情</button>}</div>}
    {!detail && !error && <p role="status">正在读取技能详情…</p>}
    {detail && <>
      <dl className="skill-detail-meta">
        <div><dt>英文标识</dt><dd>{detail.skill.slug}</dd></div>
        {detail.skill.ownerDisplayName && <div><dt>维护人</dt><dd>{detail.skill.ownerDisplayName}</dd></div>}
        <div><dt>发布版本</dt><dd>{detail.skill.version}</dd></div>
        <div><dt>使用状态</dt><dd>{lifecycleLabel(detail.lifecycle)}</dd></div>
      </dl>
      {detail.lifecycle?.reason && <p>办理原因　{detail.lifecycle.reason}</p>}
      <SkillMarkdown text={detail.body} />
      {sourceRecordId && detail.canAssociate && <div className="skill-actions">
        <span>将「{detail.skill.displayName || detail.skill.slug}」{detail.skill.version} 关联到「{sourceTitle || '来源需求'}」。</span>
        <button type="button" className="primary" disabled={busy || versionChanged} onClick={() => void update('associate')}>确认关联</button>
        <button type="button" disabled={busy} onClick={close}>取消关联</button>
      </div>}
      {!sourceRecordId && (!detail.lifecycle || (listStar ?? detail.starred)) && <button type="button" disabled={busy} aria-pressed={listStar ?? detail.starred} onClick={() => void update('star')}>
        {(listStar ?? detail.starred) ? '取消收藏' : detail.skill.analysisDefault ? '收藏' : '收藏并启用'}
      </button>}
      {detail.canManage && activatingNewVersion && <p>此前停用的是旧版本。核对 {detail.skill.version} 的内容后，可以启用新版。</p>}
      {detail.canManage && detail.lifecycle?.status !== 'archived' && <form className="skill-lifecycle" onSubmit={event => {
        event.preventDefault();
        void update(activatingNewVersion ? 'activate' : detail.lifecycle ? 'resume' : 'pause');
      }}>
        <label className="field"><span>办理原因{!detail.lifecycle && '（必填）'}</span>
          <input value={reason} onChange={event => setReason(event.target.value)} required={!detail.lifecycle} disabled={busy || versionChanged} />
        </label>
        <button type="submit" disabled={busy || versionChanged || (!detail.lifecycle && !reason.trim())}>
          {activatingNewVersion ? '启用新版' : detail.lifecycle ? '恢复使用' : '停用方法'}
        </button>
        {detail.lifecycle && !confirmArchive && <button type="button" disabled={busy || versionChanged} onClick={() => setConfirmArchive(true)}>归档方法</button>}
        {confirmArchive && <div className="skill-actions">
          <span>归档后将无法恢复使用。</span>
          <button type="button" disabled={busy || versionChanged} onClick={() => void update('archive')}>确认归档</button>
          <button type="button" disabled={busy} onClick={() => setConfirmArchive(false)}>取消归档</button>
        </div>}
      </form>}
      {notice && <p role="status">{notice}</p>}
    </>}
  </DetailDialog>;
}

function SkillReviews({ active, onPublished }: { active: boolean; onPublished: () => void }) {
  const [queue, setQueue] = useState<{ revision: number; reviews?: Review[]; error?: string }>();
  const [queueRevision, setQueueRevision] = useState(0);
  const [opened, setOpened] = useState<{ id: number; review?: ReviewDetail; error?: string }>();
  const [processed, setProcessed] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const selected = opened?.review;
  const source = selected?.source;
  const reading = queue?.revision !== queueRevision;
  const reviews = reading ? undefined : queue.reviews;
  const needsReview = (review: Review) => review.status === 'PENDING';
  const visibleReviews = reviews?.filter(review => needsReview(review) !== processed);

  useEffect(() => {
    if (!active) return;
    let current = true;
    api('/skill-center/reviews').then(({ reviews }: { reviews: Review[] }) => {
      if (current) setQueue({ revision: queueRevision, reviews });
    }).catch((cause: Error) => {
      if (current) setQueue({ revision: queueRevision, error: cause.message });
    });
    return () => { current = false; };
  }, [active, queueRevision]);

  async function openReview(id: number) {
    const opening = { id };
    setOpened(opening);
    setReason('');
    setNotice('');
    try {
      const { review }: { review: ReviewDetail } = await api('/skill-center/reviews?' + new URLSearchParams({ id: String(id) }));
      if (review.id !== id) throw new Error('未读到这份审核稿件，请重新读取。');
      setOpened(current => current === opening ? { id, review } : current);
    } catch (cause) {
      setOpened(current => current === opening ? { id, error: (cause as Error).message } : current);
    }
  }

  async function decide(action: 'approve' | 'reject') {
    if (busy || !selected || selected.status !== 'PENDING' || !selected.canDecide
        || (action === 'reject' && !reason.trim())) return;
    setBusy(true);
    setOpened({ id: selected.id, review: selected });
    setNotice('');
    try {
      const decisionReason = action === 'reject' ? reason.trim() : '';
      const { status } = await api('/skill-center/reviews', { id: selected.id, action, reason: decisionReason }, 'PUT');
      setQueue(current => current && {
        ...current, reviews: current.reviews?.map(review => review.id === selected.id ? { ...review, status } : review),
      });
      setOpened(undefined);
      requestAnimationFrame(() => heading.current?.focus());
      setNotice(action === 'reject' ? '已退回修改。'
        : status === 'PENDING_SOURCE_LINK' ? '已通过审核，等待维护人关联来源。' : '已通过审核并发布。');
      if (status === 'PUBLISHED') onPublished();
      setReason('');
    } catch (cause) {
      setOpened({ id: selected.id, review: selected, error: (cause as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel content-panel" aria-label="审核与发布">
    <div className="panel-title"><h3 tabIndex={-1} ref={heading}>审核与发布</h3>
      <button type="button" disabled={busy || reading} onClick={() => {
        setOpened(undefined);
        setNotice('');
        setQueueRevision(value => value + 1);
      }}>
        刷新审核列表
      </button>
    </div>
    <div className="skill-actions" role="group" aria-label="审核状态" data-tour="skill-review-views">
      <button type="button" disabled={busy} aria-pressed={!processed} className={!processed ? 'primary' : ''} onClick={() => { setProcessed(false); setOpened(undefined); }}>待我审核</button>
      <button type="button" disabled={busy} aria-pressed={processed} className={processed ? 'primary' : ''} onClick={() => { setProcessed(true); setOpened(undefined); }}>已处理</button>
    </div>
    {reading && <p role="status">正在读取审核列表…</p>}
    {!reading && queue?.error && <p role="alert" className="error">{queue.error}</p>}
    {notice && <p role="status">{notice}</p>}
    {visibleReviews && (visibleReviews.length ? <ul className="skill-results" aria-label="审核列表">{visibleReviews.map(review => <li key={review.id}>
      <div className="skill-result-heading"><strong>{review.displayName || review.skillName}</strong>
        <span className="muted">版本 {review.version}</span><Badge>{reviewStatusLabel(review.status)}</Badge>
      </div>
      {review.submittedAt && <p className="muted">{shanghaiDateTime(review.submittedAt)}{review.submitter && ' · ' + review.submitter}</p>}
      <button type="button" aria-haspopup="dialog" className="text-button" disabled={busy} onClick={() => void openReview(review.id)}>
        {processed ? '查看审核记录' : '审阅技能'}
      </button>
      {active && opened?.id === review.id && <DetailDialog label="审核稿件"
        title={review.displayName || review.skillName} busy={busy} onDismiss={() => setOpened(undefined)}>
        {opened.error && <p role="alert" className="error">{opened.error} <button type="button" onClick={() => void openReview(review.id)}>重新读取稿件</button></p>}
        {!opened.error && !selected && <p role="status">正在读取审核稿件…</p>}
        {selected && <>
          {source && <p><a href={'#' + workspaceRoute('record/' + source.id, new URLSearchParams())} target="_blank" rel="noreferrer"
            aria-label={`来源需求：${source.name}（新标签页）`}>
            来源需求：{source.name} <ArrowUpRight size={14} aria-hidden="true" />
          </a></p>}
          {selected.changelog && <p>修订说明　{selected.changelog}</p>}
          {selected.scope && <section aria-label="版本适用范围">
            {selected.previousScope && <p>已发布 {selected.previousVersion}　{skillAssistantOptions
              .filter(option => selected.previousScope?.assistantScopes.includes(option.id)).map(option => option.label).join('、')}</p>}
            <p>本稿适用助手</p>
            <ul>{skillAssistantOptions.filter(option => selected.scope?.assistantScopes.includes(option.id)).map(option =>
              <li key={option.id}>{option.label}{selected.scope?.assistantScenarios[option.id] && '　' + selected.scope.assistantScenarios[option.id]}</li>)}</ul>
            {(selected.previousScope?.capabilityChanges || selected.scope.capabilityChanges) && <dl className="skill-detail-meta">
              {selected.previousScope?.capabilityChanges && <div><dt>已发布版资料和工具说明</dt><dd>{selected.previousScope.capabilityChanges}</dd></div>}
              <div><dt>本稿资料和工具变更</dt><dd>{selected.scope.capabilityChanges || '沿用原有资料和工具'}</dd></div>
            </dl>}
          </section>}
          {selected.previousRejection && <p>上次退回（版本 {selected.previousRejection.version}，{shanghaiDateTime(selected.previousRejection.reviewedAt)}）　{selected.previousRejection.reason}</p>}
          {selected.reason && <p>审核说明　{selected.reason}</p>}
        <SkillMarkdown text={selected.markdown} />
          {selected.status === 'SCANNING' && <p role="status">稿件正在检查，完成后刷新审核列表。</p>}
          {selected.status === 'SCAN_FAILED' && <p role="status">稿件检查未通过，等待维护人修改。</p>}
          {selected.status === 'PENDING' && selected.canDecide && <>
            <p id={'skill-review-target-' + review.id}>办理「{selected.displayName || selected.skillName}」版本 {selected.version}</p>
            <form className="skill-authoring-fields" onSubmit={event => { event.preventDefault(); void decide('reject'); }}>
              <label className="field"><span>退回原因</span><textarea rows={2} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /></label>
              <div className="skill-actions">
                <button type="submit" aria-describedby={'skill-review-target-' + review.id} disabled={busy || !reason.trim()}>退回修改</button>
                <button type="button" aria-describedby={'skill-review-target-' + review.id} className="primary" disabled={busy} onClick={() => void decide('approve')}>通过并发布</button>
              </div>
            </form>
          </>}
        </>}
      </DetailDialog>}
    </li>)}</ul> : <p role="status">{processed ? '当前没有已处理记录。' : '当前没有待审核稿件。'}</p>)}
  </section>;
}

export default function SkillCenter({ query, search, useSkill, openRecord, sourceRecordId, favorites, showFavorites, page, changePage, maintenance, showMaintenance, onDraftDirtyChange,
  assistant, filterAssistant, returnAssistant, onReturn }: {
  query: string;
  search: (query: string) => void;
  useSkill: (selection: string, assistant: string) => void;
  openRecord?: (id: string) => void;
  sourceRecordId: string;
  favorites: boolean;
  showFavorites: (value: boolean) => void;
  page: number;
  changePage: (page: number) => void;
  maintenance: boolean;
  showMaintenance: () => void;
  onDraftDirtyChange: (dirty: boolean) => void;
  assistant: string;
  filterAssistant: (assistant: string) => void;
  returnAssistant?: string;
  onReturn?: () => void;
}) {
  const [result, setResult] = useState<{ query: string; assistant: string; favorites: boolean; published: boolean; page: number; revision: number; catalog: Catalog }>();
  const [revision, setRevision] = useState(0);
  const [readError, setReadError] = useState('');
  const [claimed, setClaimed] = useState('');
  const [detailId, setDetailId] = useState<number>();
  const [searchInput, setSearchInput] = useState(query);
  const [listFeedback, setListFeedback] = useState('');
  const [favoriteError, setFavoriteError] = useState('');
  const [savingFavorite, setSavingFavorite] = useState<number>();
  const [showPublished, setShowPublished] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const restoreListFocus = useRef(false);
  const returnButton = useRef<HTMLButtonElement>(null);
  const catalog = result?.catalog;
  const canManage = (catalog?.canImport || catalog?.canMaintain) && Boolean(openRecord);
  const showingMaintenance = Boolean(maintenance && canManage && !sourceRecordId);
  const showRecent = favorites && Boolean(openRecord) && !showingMaintenance;
  const managingPublished = showingMaintenance && Boolean(catalog?.canMaintain && showPublished);
  const current = result?.query === query && result.assistant === assistant && result.favorites === favorites && result.published === managingPublished
    && result.page === page && result.revision === revision;
  const displayedCatalog = useRef<Catalog | undefined>(undefined);
  useLayoutEffect(() => { displayedCatalog.current = current ? catalog : undefined; }, [current, catalog]);
  // 移除当前卡片时，触发按钮也会消失。等弹窗退出、列表提交后再将焦点移回标题。
  useLayoutEffect(() => {
    if (!restoreListFocus.current) return;
    restoreListFocus.current = false;
    listTitle.current?.focus();
  }, [catalog, revision]);
  useEffect(() => setSearchInput(query), [query]);
  useEffect(() => { if (returnAssistant) returnButton.current?.focus(); }, [returnAssistant]);

  useEffect(() => {
    let active = true;
    setReadError('');
    setDetailId(undefined);
    const params = new URLSearchParams({ q: query });
    if (assistant && !managingPublished && !sourceRecordId) params.set('assistant', assistant);
    if (sourceRecordId) params.set('source', sourceRecordId);
    if (favorites) params.set('favorite', '1');
    if (favorites && !showRecent) params.set('recent', '0');
    if (managingPublished) params.set('manage', '1');
    if (page) params.set('page', String(page));
    api('/skill-center?' + params).then((catalog: Catalog) => {
      if (active) setResult({ query, assistant, favorites, published: managingPublished, page, revision, catalog });
    }).catch((error: Error) => { if (active) setReadError(error.message); });
    return () => { active = false; };
  }, [query, assistant, sourceRecordId, favorites, showRecent, managingPublished, page, revision]);

  function associated(skill: SkillHubSkill) {
    setClaimed('已将「' + (skill.displayName || skill.slug) + '」关联到来源需求。');
    setRevision(value => value + 1);
  }

  function favoriteChanged(skill: Method, starred: boolean) {
    setListFeedback(starred ? (skill.analysisDefault ? '已收藏办理方法。' : '已收藏并启用办理方法。') : '已取消收藏。');
    // 切换名单后，按当前检索条件重读，不再沿用提交时的收藏范围和焦点。
    if (displayedCatalog.current !== catalog) {
      setRevision(value => value + 1);
      return;
    }
    if (!starred && favorites) {
      restoreListFocus.current = true;
      setDetailId(undefined);
    }
    setResult(previous => previous && { ...previous, catalog: { ...previous.catalog, ...(starred && { hasFavorites: true }),
      skills: previous.catalog.skills.flatMap(item => item.id !== skill.id ? [item]
        : !starred && previous.favorites ? [] : [{ ...item, starred }]),
    } });
  }

  async function toggleFavorite(skill: Method) {
    setListFeedback('');
    setFavoriteError('');
    setSavingFavorite(skill.id);
    try {
      const { starred } = await api('/skill-center/star', { skill: selection(skill) }, (skill.starred ?? favorites) ? 'DELETE' : 'PUT');
      favoriteChanged(skill, starred);
    } catch (error) {
      setFavoriteError((error as Error).message);
    } finally {
      setSavingFavorite(undefined);
    }
  }

  const tour = showingMaintenance ? 'skill-center/manage' : favorites ? 'skill-center/mine' : 'skill-center';
  const showCards = !sourceRecordId && !managingPublished;
  const assistantNames = new Map((catalog?.assistantOptions || []).map(item => [item.id, item.label]));
  return <div className="skill-center" data-tour-page={current || readError ? tour : undefined}>
    {!sourceRecordId && <nav className="skill-actions" aria-label="Skill 中心视图" data-tour="skill-center-views">
      {onReturn && <button type="button" ref={returnButton} onClick={onReturn}><ArrowLeft size={15} aria-hidden="true" />返回原对话</button>}
      <button type="button" className={!favorites && !showingMaintenance ? 'primary' : ''} aria-pressed={!favorites && !showingMaintenance} onClick={() => showFavorites(false)}>技能广场</button>
      <button type="button" className={favorites && !showingMaintenance ? 'primary' : ''} aria-pressed={favorites && !showingMaintenance} onClick={() => showFavorites(true)}>我的技能</button>
      {canManage && <button type="button" className={showingMaintenance ? 'primary' : ''} aria-pressed={showingMaintenance} data-tour="skill-center-maintenance" onClick={showMaintenance}>维护管理</button>}
    </nav>}
    {canManage && (!sourceRecordId || catalog?.canImport) && <section aria-labelledby="skill-maintenance-title" className="skill-maintenance" hidden={!showingMaintenance && !sourceRecordId}>
      <h2 id="skill-maintenance-title">维护管理</h2>
      {catalog?.canImport && <SkillAuthoring sourceRecordId={sourceRecordId}
        active={showingMaintenance || Boolean(sourceRecordId)} onDirtyChange={onDraftDirtyChange} />}
      {catalog?.canMaintain && !sourceRecordId && <SkillReviews active={showingMaintenance} onPublished={() => setRevision(value => value + 1)} />}
      {catalog?.canMaintain && !sourceRecordId && <button type="button" className="skill-published-toggle"
        data-tour="skill-manage-release" aria-controls={managingPublished ? 'skill-list-panel' : undefined} aria-expanded={managingPublished}
        onClick={() => setShowPublished(value => !value)}>{managingPublished ? '收起已发布技能' : '管理已发布技能'}</button>}
    </section>}
    {(!showingMaintenance || managingPublished) && <section id="skill-list-panel" className={showCards ? 'skill-catalog' : 'panel content-panel'} aria-labelledby="skill-list-title">
      <div className="panel-title"><h2 id="skill-list-title" ref={listTitle} tabIndex={-1}>{managingPublished ? '已发布技能' : favorites ? '已收藏的办理方法' : sourceRecordId ? '需求分析办理方法' : '办理方法'}</h2></div>
      {showCards && catalog?.hasFavorites && <p className="skill-favorite-intro">收藏的技能可供适用助手选用。
        {!favorites && <button type="button" className="text-button" onClick={() => showFavorites(true)}>管理我的技能</button>}
      </p>}
      {sourceRecordId && catalog?.sourceTitle && <p>来源需求　<strong>{catalog.sourceTitle}</strong> {openRecord && <button type="button" className="text-button" onClick={() => openRecord(sourceRecordId)}>查看来源需求</button>}</p>}
      {claimed && <p role="status">{claimed}</p>}
      {catalog && <form className="skill-search" role="search" data-tour="skill-center-search" onSubmit={event => {
        event.preventDefault();
        setListFeedback('');
        search(searchInput.trim());
      }}>
        <label className="field"><span>查找办理方法</span><input ref={searchBox} type="search" name="q" value={searchInput}
          onChange={event => setSearchInput(event.target.value)} placeholder="输入方法名称或业务场景" /></label>
        {showCards && !!catalog.assistantOptions?.length && <label className="field skill-assistant-filter"><span>适用助手</span>
          <select value={assistant} data-tour="skill-center-assistant" onChange={event => filterAssistant(event.target.value)}>
            <option value="">全部助手</option>
            {catalog.assistantOptions.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>}
        <button type="submit"><Search size={15} aria-hidden="true" />搜索</button>
        {query && <button type="button" className="text-button" onClick={() => { setSearchInput(''); search(''); searchBox.current?.focus(); }}>清除搜索</button>}
      </form>}
      <p role="status" className="skill-list-feedback">{listFeedback || (current && !catalog?.issue && query && catalog?.skills.length ? `本页找到 ${catalog.skills.length} 项办理方法。` : '')}</p>
      {favoriteError && <p role="alert" className="error">{favoriteError}</p>}
      {readError || (current && catalog?.issue) ? <div role="alert" className="error">{readError || catalog?.issue} <button type="button" onClick={() => setRevision(value => value + 1)}>重新读取</button></div>
        : !current ? <p role="status">正在读取办理方法…</p>
        : !catalog?.skills.length ? <p role="status">{page || catalog?.more ? '本页没有可查看的办理方法。' : query || assistant ? '没有找到匹配的办理方法。' : favorites ? '还没有收藏办理方法。' : '当前没有可用的办理方法。'}</p>
        : <ul className={showCards ? 'skill-cards' : 'skill-results'} aria-labelledby="skill-list-title">{catalog.skills.map(skill => {
          const scopes = skill.assistantScopes || [];
          const destination = assistant || returnAssistant || (scopes.includes('analysis') ? 'analysis' : 'knowledge-search');
          const fromConversation = destination === returnAssistant;
          const canSelect = (skill.starred ?? favorites) || (destination === 'analysis' && skill.analysisDefault);
          const saveLabel = skill.analysisDefault ? '收藏' : '收藏并启用';
          const useHere = showCards && !skill.lifecycle && canSelect && scopes.includes(destination)
            && (fromConversation || Boolean(openRecord) && ['analysis', 'knowledge-search'].includes(destination));
          const scenario = skill.assistantScenarios?.[destination];
          return <li key={skill.id}>
          <div className="skill-result-heading"><h3>{skill.displayName || skill.slug}</h3>
            <div className="skill-method-meta"><span className="muted">版本 {skill.version}</span>
              {skill.analysisDefault && !skill.lifecycle && <span>需求分析默认可用</span>}
              {skill.lifecycle && <span>{lifecycleLabel(skill.lifecycle)}</span>}</div>
            {!sourceRecordId && !managingPublished && (!skill.lifecycle || skill.starred || favorites) &&
              <button type="button" className="skill-list-star" data-tour="skill-center-star" aria-pressed={skill.starred ?? favorites}
                aria-label={((skill.starred ?? favorites) ? '取消收藏' : saveLabel) + '：' + (skill.displayName || skill.slug)}
                aria-disabled={savingFavorite !== undefined} onClick={() => { if (savingFavorite === undefined) void toggleFavorite(skill); }}>
                <Star size={16} aria-hidden="true" fill={(skill.starred ?? favorites) ? 'currentColor' : 'none'} />
                {(skill.starred ?? favorites) ? '已收藏' : saveLabel}
              </button>}
          </div>
          {showCards && scopes.length > 0 && <p className="skill-card-scopes">适用助手　{scopes.map(id => assistantNames.get(id)).filter(Boolean).join('、')}</p>}
          {(scenario || skill.summary) && <p>{scenario || skill.summary}</p>}
          <div className="skill-actions">
            {useHere && <button type="button" data-tour="skill-center-use" {...assistantPurposeProps(destination)}
              onClick={() => useSkill(selection(skill), destination)}>
              <Sparkles size={15} aria-hidden="true" />{fromConversation ? '返回原对话并选用' : `在${assistantNames.get(destination) || '需求分析'}中使用`}
            </button>}
            <button type="button" className="text-button" aria-haspopup="dialog"
              onClick={() => setDetailId(skill.id)}>查看技能详情</button>
            {openRecord && skill.sourceRecordId && !sourceRecordId && <button type="button" className="text-button" onClick={() => openRecord(skill.sourceRecordId!)}>查看来源需求</button>}
            {skill.sourceRecordId && sourceRecordId && <span>已关联来源</span>}
          </div>
          {detailId === skill.id && <SkillDetail skill={skill} sourceRecordId={sourceRecordId}
            sourceTitle={catalog.sourceTitle} onAssociated={associated} close={() => setDetailId(undefined)} changed={(lifecycle, detailSkill) => {
              if (lifecycle?.status === 'archived' && !managingPublished) {
                setListFeedback('已归档办理方法。');
                restoreListFocus.current = true;
                setDetailId(undefined);
                setRevision(value => value + 1);
                return;
              }
              setResult(previous => previous && {
                ...previous, catalog: { ...previous.catalog, skills: previous.catalog.skills.map(item => item.id === skill.id ? { ...item, ...detailSkill, lifecycle } : item) },
              });
            }} onStar={starred => favoriteChanged(skill, starred)} />}
        </li>; })}</ul>}
      {(page > 0 || catalog?.more) && <nav className="skill-actions skill-pagination" aria-label="技能列表分页">
        <button type="button" disabled={!page} onClick={() => changePage(page - 1)}>上一页</button>
        <span role="status">第 {page + 1} 页</span>
        <button type="button" disabled={!current || !catalog?.more} onClick={() => changePage(page + 1)}>下一页</button>
      </nav>}
    </section>}
    {showRecent && <section className="panel content-panel" aria-label="近期使用" data-tour="skill-center-recent">
      <div className="panel-title"><h2>近期使用</h2></div>
      {readError || (current && catalog?.recentIssue) ? <div className="error" role="alert">{catalog?.recentIssue || '暂时无法读取近期使用。'}{' '}
        <button type="button" onClick={() => setRevision(value => value + 1)}>重新读取近期使用</button></div>
        : !current ? <p role="status">正在读取近期使用…</p> : !catalog?.recent?.length ? <p>尚无可回看的办理记录。</p>
        : <ul className="skill-results">{catalog.recent.map(item => <li key={item.messageId + item.skillId}>
          <div className="skill-result-heading">
            <strong>{item.name} · {item.version}</strong><span className="muted">{shanghaiDateTime(item.time)}</span>
          </div>
          <a href={'#' + (item.route || workspaceRoute('analysis/' + item.threadId, new URLSearchParams({ turn: item.messageId })))}>{item.title || '打开原对话'} <ArrowUpRight size={14} /></a>
        </li>)}</ul>}
    </section>}
  </div>;
}
