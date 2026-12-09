import { useEffect, useState } from 'react';
import { ArrowUpRight, Search, Sparkles } from 'lucide-react';
import type { SkillHubSkill } from '../../server/skills/skillhub.ts';
import SkillAuthoring, { reviewStatusLabel } from './SkillAuthoring.js';
import { api } from '../api/api.js';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import AssistantReplyBody from '../assistants/AssistantReplyBody.js';
import { workspaceRoute } from '../workspace/workspace-route.js';
import { shanghaiDateTime } from '../../shared/time/time.mjs';
import './skill-center.css';

type Lifecycle = { status: 'paused' | 'archived'; versionId: number; reason: string } | null;
type Method = SkillHubSkill & { sourceRecordId?: string; lifecycle?: Lifecycle };
type Detail = { skill: Method; body: string; starred: boolean; canManage: boolean; lifecycle: Lifecycle };
type Catalog = {
  issue?: string;
  canImport?: boolean;
  canMaintain?: boolean;
  skills: Method[];
  recent?: { threadId: string; messageId: string; skillId: string; title: string; time: string; name: string; version: string }[];
};
type Review = { id: number; skillName: string; displayName: string; version: string; status: string; submittedAt: string; submitter?: string; reason?: string; changelog?: string; needsSourceLink?: boolean };

function selection(skill: SkillHubSkill) {
  return [skill.id, skill.namespace, skill.slug].join('/');
}

function lifecycleLabel(lifecycle?: Lifecycle) {
  if (lifecycle?.status === 'paused') return '已停用';
  if (lifecycle?.status === 'archived') return '已归档';
  return '使用中';
}

function SkillDetail({ skillKey, changed, onStar }: {
  skillKey: string; changed: (lifecycle: Lifecycle) => void; onStar: (starred: boolean) => void;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmArchive, setConfirmArchive] = useState(false);
  useEffect(() => {
    let active = true;
    api('/skill-center/detail?' + new URLSearchParams({ skill: skillKey })).then((value: Detail) => {
      if (active) setDetail(value);
    }).catch((cause: Error) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [skillKey]);

  async function update(action: 'star' | 'pause' | 'resume' | 'archive') {
    if (!detail) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      if (action === 'star') {
        const { starred } = await api('/skill-center/star', { skill: skillKey }, detail.starred ? 'DELETE' : 'PUT');
        setDetail({ ...detail, starred });
        onStar(starred);
        setNotice(starred ? '已收藏办理方法。' : '已取消收藏。');
      } else {
        const { lifecycle } = await api('/skill-center/lifecycle', { skill: skillKey, action, reason: reason.trim() }, 'PUT');
        setDetail({ ...detail, lifecycle });
        changed(lifecycle);
        setNotice({ pause: '已停用办理方法。', resume: '已恢复办理方法。', archive: '已归档办理方法。' }[action]);
        setReason('');
        setConfirmArchive(false);
      }
    } catch (cause) {
      const failure = cause as Error & { status?: number };
      if (failure.status === 403 || failure.status === 404) setDetail(undefined);
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="skill-detail" aria-label="技能详情">
    {error && <p role="alert" className="error">{error}</p>}
    {!detail && !error && <p role="status">正在读取技能详情…</p>}
    {detail && <>
      <dl className="skill-detail-meta">
        <div><dt>英文标识</dt><dd>{detail.skill.slug}</dd></div>
        {detail.skill.ownerDisplayName && <div><dt>维护人</dt><dd>{detail.skill.ownerDisplayName}</dd></div>}
        <div><dt>发布版本</dt><dd>{detail.skill.version}</dd></div>
        <div><dt>使用状态</dt><dd>{lifecycleLabel(detail.lifecycle)}</dd></div>
      </dl>
      {detail.lifecycle?.reason && <p>办理原因　{detail.lifecycle.reason}</p>}
      <AssistantReplyBody text={detail.body} />
      <button type="button" disabled={busy || Boolean(detail.lifecycle && !detail.starred)} aria-pressed={detail.starred} onClick={() => void update('star')}>
        {detail.starred ? '取消收藏' : '收藏办理方法'}
      </button>
      {detail.canManage && detail.lifecycle?.status !== 'archived' && <form className="skill-lifecycle" onSubmit={event => {
        event.preventDefault();
        void update(detail.lifecycle ? 'resume' : 'pause');
      }}>
        <label className="field"><span>办理原因{!detail.lifecycle && '（必填）'}</span>
          <input value={reason} onChange={event => setReason(event.target.value)} required={!detail.lifecycle} disabled={busy} />
        </label>
        <button type="submit" disabled={busy || (!detail.lifecycle && !reason.trim()) || Boolean(detail.lifecycle && detail.lifecycle.versionId !== detail.skill.versionId)}>
          {detail.lifecycle ? '恢复使用' : '停用方法'}
        </button>
        {detail.lifecycle && !confirmArchive && <button type="button" disabled={busy} onClick={() => setConfirmArchive(true)}>归档方法</button>}
        {confirmArchive && <div className="skill-actions">
          <span>归档后将无法恢复使用。</span>
          <button type="button" disabled={busy} onClick={() => void update('archive')}>确认归档</button>
          <button type="button" disabled={busy} onClick={() => setConfirmArchive(false)}>取消归档</button>
        </div>}
      </form>}
      {notice && <p role="status">{notice}</p>}
    </>}
  </section>;
}

function SkillReviews({ onPublished }: { onPublished: () => void }) {
  const [reviews, setReviews] = useState<Review[]>();
  const [selected, setSelected] = useState<(Review & { markdown: string })>();
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await work(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  function openReview(id: number) {
    return run(async () => {
      const { review } = await api('/skill-center/reviews?' + new URLSearchParams({ id: String(id) }));
      setSelected(review);
      setReason('');
    });
  }

  function readReviews() {
    return run(async () => {
      setReviews((await api('/skill-center/reviews')).reviews);
      setSelected(undefined);
      setReason('');
    });
  }

  function decide(action: 'approve' | 'reject') {
    if (!selected || (selected.status !== 'PENDING' && !(action === 'approve' && selected.needsSourceLink))
        || (action === 'reject' && !reason.trim())) return;
    return run(async () => {
      const decisionReason = action === 'reject' ? reason.trim() : '';
      const { status } = await api('/skill-center/reviews', { id: selected.id, action, reason: decisionReason }, 'PUT');
      setReviews(current => current?.map(review => review.id === selected.id ? { ...review, status } : review));
      setSelected({ ...selected, status, reason: decisionReason, needsSourceLink: false });
      setNotice(action === 'reject' ? '已退回修改。' : status === 'PUBLISHED' ? '已通过审核并发布。' : '已通过审核，等待发布。');
      if (status === 'PUBLISHED') onPublished();
      setReason('');
    });
  }

  return <section className="panel content-panel" aria-label="审核与发布">
    <div className="panel-title"><h3>审核与发布</h3>
      <button type="button" disabled={busy} onClick={() => void readReviews()}>
        {reviews ? '刷新审核列表' : '查看审核列表'}
      </button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {reviews && (reviews.length ? <ul className="skill-results" aria-label="审核列表">{reviews.map(review => <li key={review.id}>
      <div className="skill-result-heading"><strong>{review.displayName || review.skillName}</strong>
        <span className="muted">版本 {review.version}</span><span>{reviewStatusLabel(review.status)}</span>
      </div>
      {review.submittedAt && <p className="muted">{shanghaiDateTime(review.submittedAt)}{review.submitter && ' · ' + review.submitter}</p>}
      <button type="button" aria-expanded={selected?.id === review.id} className="text-button" disabled={busy} onClick={() => void openReview(review.id)}>审阅技能</button>
      {selected?.id === review.id && <section className="skill-detail" aria-label="审核稿件">
        {selected.changelog && <p>修订说明　{selected.changelog}</p>}
        {selected.reason && <p>审核说明　{selected.reason}</p>}
        <AssistantReplyBody text={selected.markdown} />
        {selected.needsSourceLink && <button type="button" disabled={busy} onClick={() => void decide('approve')}>完成来源关联</button>}
        {selected.status === 'PENDING' && <form className="skill-authoring-fields" onSubmit={event => { event.preventDefault(); void decide('reject'); }}>
          <label className="field"><span>退回原因</span><textarea rows={2} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /></label>
          <div className="skill-actions">
            <button type="submit" disabled={busy || !reason.trim()}>退回修改</button>
            <button type="button" className="primary" disabled={busy} onClick={() => void decide('approve')}>通过并发布</button>
          </div>
        </form>}
      </section>}
    </li>)}</ul> : <p role="status">当前没有审核记录。</p>)}
  </section>;
}

export default function SkillCenter({ query, search, useSkill, openRecord, sourceRecordId, favorites, showFavorites }: {
  query: string;
  search: (query: string) => void;
  useSkill: (selection: string) => void;
  openRecord: (id: string) => void;
  sourceRecordId: string;
  favorites: boolean;
  showFavorites: (value: boolean) => void;
}) {
  const [result, setResult] = useState<{ query: string; favorites: boolean; revision: number; catalog: Catalog }>();
  const [revision, setRevision] = useState(0);
  const [readError, setReadError] = useState('');
  const [maintaining, setMaintaining] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [claimed, setClaimed] = useState('');
  const [expanded, setExpanded] = useState<number>();
  const catalog = result?.catalog;
  const current = result?.query === query && result.favorites === favorites && result.revision === revision;
  const canManage = catalog?.canImport || catalog?.canMaintain;
  const showingMaintenance = Boolean(maintaining && canManage && !sourceRecordId);

  useEffect(() => {
    let active = true;
    setReadError('');
    setExpanded(undefined);
    const params = new URLSearchParams({ q: query });
    if (sourceRecordId) params.set('source', sourceRecordId);
    if (favorites) params.set('favorite', '1');
    api('/skill-center?' + params).then((catalog: Catalog) => {
      if (active) setResult({ query, favorites, revision, catalog });
    }).catch((error: Error) => { if (active) setReadError(error.message); });
    return () => { active = false; };
  }, [query, sourceRecordId, favorites, revision]);

  async function claim(skill: SkillHubSkill) {
    setClaiming(true);
    setClaimError('');
    setClaimed('');
    try {
      await api('/skill-center/source', { skill: selection(skill), recordId: sourceRecordId }, 'PUT');
      setClaimed('已将「' + (skill.displayName || skill.slug) + '」关联到来源需求。');
      setRevision(value => value + 1);
    } catch (error) {
      setClaimError((error as Error).message);
    } finally {
      setClaiming(false);
    }
  }

  return <div className="skill-center" data-tour-page={current || readError ? 'skill-center' : undefined}>
    {!sourceRecordId && <nav className="skill-actions" aria-label="Skill 中心视图" data-tour="skill-center-views">
      <button type="button" className={!favorites && !showingMaintenance ? 'primary' : ''} aria-pressed={!favorites && !showingMaintenance} onClick={() => { setMaintaining(false); showFavorites(false); }}>技能广场</button>
      <button type="button" className={favorites && !showingMaintenance ? 'primary' : ''} aria-pressed={favorites && !showingMaintenance} onClick={() => { setMaintaining(false); showFavorites(true); }}>我的技能</button>
      {canManage && <button type="button" className={showingMaintenance ? 'primary' : ''} aria-pressed={showingMaintenance} data-tour="skill-center-maintenance" onClick={() => setMaintaining(true)}>维护管理</button>}
    </nav>}
    {canManage && (!sourceRecordId || catalog?.canImport) && <section aria-labelledby="skill-maintenance-title" className="skill-maintenance" hidden={!showingMaintenance && !sourceRecordId}>
      <h2 id="skill-maintenance-title">维护管理</h2>
      {catalog?.canImport && <SkillAuthoring sourceRecordId={sourceRecordId} />}
      {catalog?.canMaintain && !sourceRecordId && <SkillReviews onPublished={() => setRevision(value => value + 1)} />}
    </section>}
    {!showingMaintenance && favorites && current && <section className="panel content-panel" aria-label="近期使用">
      <div className="panel-title"><h2>近期使用</h2></div>
      {!catalog?.recent?.length && <p>尚无可回看的办理记录。</p>}
      <ul className="skill-results">{catalog?.recent?.map(item => <li key={item.messageId + item.skillId}>
        <div className="skill-result-heading">
          <strong>{item.name} · {item.version}</strong><span className="muted">{shanghaiDateTime(item.time)}</span>
        </div>
        <a href={'#' + workspaceRoute('analysis/' + item.threadId, new URLSearchParams({ turn: item.messageId }))}>{item.title || '打开原对话'} <ArrowUpRight size={14} /></a>
      </li>)}</ul>
    </section>}
    {!showingMaintenance && <section className="panel content-panel" aria-labelledby="skill-list-title">
      <div className="panel-title"><h2 id="skill-list-title">{favorites ? '已收藏的办理方法' : '需求分析办理方法'}</h2></div>
      {sourceRecordId && <p>请选择与这条需求中已发布的办理方法对应的技能。 <button type="button" className="text-button" onClick={() => openRecord(sourceRecordId)}>查看来源需求</button></p>}
      {claimed && <p role="status">{claimed}</p>}
      {claimError && <p className="error" role="alert">{claimError}</p>}
      {catalog && <form key={query} className="skill-search" role="search" data-tour="skill-center-search" onSubmit={event => {
        event.preventDefault();
        search(String(new FormData(event.currentTarget).get('q') || '').trim());
      }}>
        <label className="field"><span>查找办理方法</span><input type="search" name="q" defaultValue={query} placeholder="输入方法名称或业务场景" /></label>
        <button type="submit"><Search size={15} aria-hidden="true" />搜索</button>
        {query && <button type="button" className="text-button" onClick={() => search('')}>清除搜索</button>}
      </form>}
      {readError || (current && catalog?.issue) ? <div role="alert" className="error">{readError || catalog?.issue} <button type="button" onClick={() => setRevision(value => value + 1)}>重新读取</button></div>
        : !current ? <p role="status">正在读取办理方法…</p>
        : !catalog?.skills.length ? <p>{query ? '没有找到匹配的办理方法。' : favorites ? '还没有收藏办理方法。' : '当前没有可用于需求分析的办理方法。'}</p>
        : <ul className="skill-results">{catalog.skills.map(skill => <li key={skill.id}>
          <div className="skill-result-heading"><h3>{skill.displayName || skill.slug}</h3><span className="muted">版本 {skill.version}</span>
            {skill.lifecycle && <span>{lifecycleLabel(skill.lifecycle)}</span>}
          </div>
          {skill.summary && <p>{skill.summary}</p>}
          <div className="skill-actions">
            {!skill.lifecycle && !sourceRecordId && <button type="button" data-tour="skill-center-use" {...assistantPurposeProps('analysis')}
              onClick={() => useSkill(selection(skill))}>
              <Sparkles size={15} aria-hidden="true" />在需求分析中使用
            </button>}
            {(!sourceRecordId || skill.sourceRecordId) && <button type="button" className="text-button" aria-expanded={expanded === skill.id}
              onClick={() => setExpanded(expanded === skill.id ? undefined : skill.id)}>{expanded === skill.id ? '收起技能详情' : '查看技能详情'}</button>}
            {skill.sourceRecordId && <button type="button" className="text-button" onClick={() => openRecord(skill.sourceRecordId!)}>查看来源需求</button>}
            {sourceRecordId && !skill.sourceRecordId && <button type="button" disabled={claiming} onClick={() => void claim(skill)}>关联来源</button>}
          </div>
          {expanded === skill.id && <SkillDetail skillKey={selection(skill)} changed={lifecycle => setResult(previous => previous && {
            ...previous, catalog: { ...previous.catalog, skills: previous.catalog.skills.map(item => item.id === skill.id ? { ...item, lifecycle } : item) },
          })} onStar={starred => {
            if (!starred && favorites) {
              setExpanded(undefined);
              setRevision(value => value + 1);
            }
          }} />}
        </li>)}</ul>}
    </section>}
  </div>;
}
