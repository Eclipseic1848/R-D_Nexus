import { useEffect, useRef, useState } from 'react';
import type { SkillHubPackagePreview } from '../../server/skills/skillhub-import.ts';
import { skillAssistantOptions } from '../../shared/skills/skill-assistants.mjs';
import { api } from '../api/api.js';

type Props = { sourceRecordId: string; active?: boolean; onDirtyChange?: (dirty: boolean) => void };
export type ReviewState = { status: string; reason?: string; version?: string };
type SavedDraft = { id: number; revision: number };
type Draft = SavedDraft & { source: string; license: string; displayName: string; skillName: string; recordId?: string; version?: string; review?: ReviewState };
export type SkillScope = { assistantScopes: string[]; assistantScenarios: Record<string, string>; capabilityChanges: string };
type DraftContent = Draft & { markdown: string; scope?: SkillScope | null };
type ExistingDraft = SavedDraft & { displayName: string };
type Preview = { preview: SkillHubPackagePreview; missingFiles: string[]; scope?: SkillScope | null };

const reviewStatuses: Record<string, string> = {
  SCANNING: '检查中', SCAN_FAILED: '检查未通过', PENDING: '待审核', REJECTED: '已退回', PUBLISHED: '已发布',
  PENDING_SOURCE_LINK: '待关联来源',
  SUPERSEDED: '已被新稿替代', DRAFT: '草稿', UPLOADED: '待检查', YANKED: '已撤回',
};
export function reviewStatusLabel(status: string) {
  return reviewStatuses[status] || '待确认';
}

export default function SkillAuthoring({ sourceRecordId, active = true, onDirtyChange }: Props) {
  const [recordId, setRecordId] = useState(sourceRecordId);
  const [source, setSource] = useState('');
  const [license, setLicense] = useState('');
  const [displayName, setDisplayName] = useState<string>();
  const [markdown, setMarkdown] = useState('');
  const [assistantScenarios, setAssistantScenarios] = useState<Record<string, string>>({});
  const [capabilityChanges, setCapabilityChanges] = useState('');
  const [saved, setSaved] = useState<SavedDraft>();
  const [review, setReview] = useState<ReviewState>();
  const [fileVersion, setFileVersion] = useState('');
  const [changelog, setChangelog] = useState('');
  const [dirty, setDirty] = useState(false);
  const [result, setResult] = useState<Preview>();
  const [drafts, setDrafts] = useState<Draft[]>();
  const [fileName, setFileName] = useState('');
  const [existing, setExisting] = useState<ExistingDraft>();
  const [comparison, setComparison] = useState<DraftContent>();
  const [discard, setDiscard] = useState<{ action: () => void; trigger: HTMLElement | null }>();
  const editor = useRef<HTMLDetailsElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draftError, setDraftError] = useState('');
  const [notice, setNotice] = useState('');
  const [listRevision, setListRevision] = useState(0);
  const name = displayName ?? result?.preview.displayName ?? result?.preview.name ?? '';
  const awaitingReview = review?.status === 'SCANNING' || review?.status === 'PENDING';
  const alreadyPublished = (review?.status === 'PUBLISHED' || review?.status === 'PENDING_SOURCE_LINK') && review.version === fileVersion;
  const hasChanges = dirty || Boolean(changelog.trim());

  useEffect(() => {
    if (!active) return;
    let current = true;
    setDraftError('');
    api('/skill-center/draft?' + new URLSearchParams({ source: sourceRecordId }))
      .then(value => { if (current) setDrafts(value.drafts); })
      .catch((cause: Error) => { if (current) setDraftError(cause.message); });
    return () => { current = false; };
  }, [active, sourceRecordId, listRevision]);

  useEffect(() => {
    onDirtyChange?.(hasChanges);
    if (!hasChanges) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [hasChanges, onDirtyChange]);

  useEffect(() => { if (discard) stay.current?.focus(); }, [discard]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await work(); }
    catch (cause) {
      const failure = cause as Error & { details?: { existingDraft?: ExistingDraft } };
      setError(failure.message);
      if (failure.details?.existingDraft) setExisting(failure.details.existingDraft);
    }
    finally { setBusy(false); }
  }
  function edit(text: string) {
    setMarkdown(text); setResult(undefined); setDirty(true); setError(''); setNotice('');
    setExisting(undefined); setComparison(undefined);
  }
  function preview() {
    return run(async () => {
      const value: Preview = await api('/skill-center/preview', { markdown });
      setResult(value);
      setFileVersion(value.preview.version || '');
      setAssistantScenarios(value.scope?.assistantScenarios || { analysis: value.preview.description.slice(0, 300) });
      setCapabilityChanges(value.scope?.capabilityChanges || '');
    });
  }
  function save() {
    return run(async () => {
      const value: SavedDraft & { changed: boolean; markdown: string } = await api('/skill-center/draft', {
        recordId, source, license, displayName: name, markdown, assistantScenarios, capabilityChanges,
        expectedRevision: saved?.revision, expectedDraftId: saved?.id,
      });
      setSaved(value);
      if (value.markdown) setMarkdown(value.markdown);
      setDirty(false);
      setDisplayName(name);
      setExisting(undefined);
      setComparison(undefined);
      setListRevision(value => value + 1);
      setNotice(value.changed ? `已保存草稿，第 ${value.revision} 次修订。` : `草稿内容一致，仍为第 ${value.revision} 次修订。`);
    });
  }
  function submitForReview() {
    if (!saved || dirty || !fileVersion || awaitingReview || alreadyPublished) return;
    return run(async () => {
      const { status } = await api('/skill-center/submit', {
        id: saved.id, recordId, version: fileVersion, expectedRevision: saved.revision, changelog: changelog.trim(),
      });
      setReview({ status, version: fileVersion });
      setChangelog('');
      setListRevision(value => value + 1);
      setNotice(status === 'SCAN_FAILED' ? '本版本检查未通过。' : '已提交审核。');
    });
  }
  async function loadDraft(id: number, sourceId: string): Promise<DraftContent> {
    const query = new URLSearchParams({ source: sourceId, id: String(id) });
    return (await api('/skill-center/draft?' + query)).draft;
  }
  function openDraft(target: Draft) {
    return run(async () => {
      const nextSource = target.recordId || sourceRecordId;
      const draft = await loadDraft(target.id, nextSource);
      edit(draft.markdown);
      setSaved(draft);
      setDirty(false);
      setReview(draft.review);
      setFileVersion(draft.version || '');
      setChangelog('');
      setFileName('');
      setRecordId(nextSource);
      setSource(draft.source);
      setLicense(draft.license || '');
      setDisplayName(draft.displayName || undefined);
      setAssistantScenarios(draft.scope?.assistantScenarios || {});
      setCapabilityChanges(draft.scope?.capabilityChanges || '');
      focusEditor();
    });
  }
  function focusEditor() {
    if (editor.current) editor.current.open = true;
    requestAnimationFrame(() => body.current?.focus());
  }
  function replace(action: () => void) {
    if (!hasChanges) { action(); return; }
    setDiscard({ action, trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null });
    if (editor.current) editor.current.open = true;
  }
  function newDraft() {
    edit(''); setSaved(undefined); setReview(undefined); setFileVersion(''); setChangelog(''); setDisplayName(undefined);
    setLicense(''); setSource(''); setRecordId(sourceRecordId); setFileName(''); setDirty(false);
    setAssistantScenarios({}); setCapabilityChanges('');
    focusEditor();
  }
  function adoptDraft(draft: DraftContent) {
    setSaved(draft);
    setReview(draft.review);
    setSource(draft.source);
    setLicense(draft.license);
    setDisplayName(draft.displayName);
    setExisting(undefined);
    setComparison(undefined);
    setError('');
    setNotice(`已打开第 ${draft.revision} 次修订。本次导入正文仍在编辑区，请核对后保存。`);
  }

  return <>
    <section className="panel content-panel skill-author-drafts" aria-label="我的草稿" data-tour="skill-center-drafts">
      <div className="panel-title"><h3>我的草稿</h3>
        <div className="skill-actions">
          <button type="button" disabled={busy} onClick={() => setListRevision(value => value + 1)}>查看我的草稿</button>
          {!sourceRecordId && <button type="button" disabled={busy} onClick={() => replace(newDraft)}>新建草稿</button>}
        </div>
      </div>
      {draftError && <p role="alert" className="error">{draftError}</p>}
      {!drafts && !draftError && <p role="status">正在读取草稿…</p>}
      {drafts && (drafts.length ? <ul className="skill-results" aria-label="我的草稿">{[...drafts].sort((a, b) =>
        Number(b.review?.status === 'REJECTED') - Number(a.review?.status === 'REJECTED')).map(item => <li key={item.id}>
        <button type="button" disabled={busy} onClick={() => replace(() => void openDraft(item))}>{item.displayName || item.skillName} · 第 {item.revision} 次修订</button>
        {item.review && <span className="muted"> {item.review.version && '版本 ' + item.review.version + ' · '}
          {item.review.status === 'REJECTED' ? '退回待修改' : reviewStatusLabel(item.review.status)}</span>}
      </li>)}</ul> : <p role="status">当前没有草稿。</p>)}
    </section>
    <details ref={editor} className="panel content-panel skill-author-editor">
      <summary data-tour="skill-center-import">导入 SKILL.md</summary>
      {saved && <p>正在编辑「{displayName}」第 {saved.revision} 次修订</p>}
      {discard && <section className="form-intro" aria-label="未保存的草稿修改">
        <p>当前草稿有未保存的修改。</p>
        <div className="skill-actions">
          <button ref={stay} type="button" onClick={() => { setDiscard(undefined); discard.trigger?.focus(); }}>继续编辑</button>
          <button type="button" onClick={() => { setDiscard(undefined); discard.action(); }}>放弃修改</button>
        </div>
      </section>}
      <form onSubmit={event => { event.preventDefault(); void preview(); }}>
        <label className="field"><span>选择文件</span><input type="file" accept=".md" disabled={busy} aria-describedby="skill-import-hint" onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void run(async () => {
            if (file.size > 1024 * 1024) throw new Error('请选择 1 MB 以内的 SKILL.md。');
            const bytes = await file.arrayBuffer();
            let text: string;
            try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
            catch { throw new Error('请用 UTF-8 编码保存 SKILL.md。'); }
            replace(() => { edit(text); setFileName(file.name); focusEditor(); });
          });
        }} /></label>
        <p id="skill-import-hint" className="muted">支持 1 MB 以内的单个 UTF-8 Markdown 文件。引用的办理步骤请写入正文。</p>
        {fileName && <p role="status">已读入 {fileName}</p>}
        <label className="field skill-author-body"><span>或粘贴 SKILL.md 内容</span><textarea ref={body} rows={12} value={markdown} disabled={busy} required onChange={event => edit(event.target.value)} /></label>
        <button disabled={busy} type="submit">核对导入内容</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {existing && <section className="form-intro" aria-label="核对已有草稿">
        <p>已有「{existing.displayName}」第 {existing.revision} 次修订。</p>
        {!comparison && <button type="button" disabled={busy} onClick={() => void run(async () => {
          setComparison(await loadDraft(existing.id, recordId));
        })}>查看已有草稿</button>}
        {comparison && <>
          <label className="field skill-author-body"><span>已保存的正文 · 第 {comparison.revision} 次修订</span>
            <textarea readOnly rows={8} value={comparison.markdown} /></label>
          {comparison.skillName === result?.preview.name
            ? <button type="button" disabled={busy} onClick={() => adoptDraft(comparison)}>沿用已有草稿继续编辑</button>
            : <p>当前正文的英文标识需改为 {comparison.skillName}，才能更新已有草稿。</p>}
        </>}
      </section>}
      {result && <section aria-label="导入核对结果">
        <h3>{result.preview.displayName || result.preview.name}</h3>
        <p>{result.preview.description}</p>
        <dl className="skill-detail-meta"><div><dt>英文标识</dt><dd>{result.preview.name}</dd></div>
          {result.preview.version && <div><dt>文件版本</dt><dd>{result.preview.version}</dd></div>}</dl>
        {result.missingFiles.length > 0 && <p role="alert">缺少引用文件 {result.missingFiles.join('、')}。请将相关步骤写入正文后重新核对。</p>}
        <form className="skill-authoring-fields" onSubmit={event => { event.preventDefault(); void save(); }}>
          {!recordId && <label className="field"><span>原始来源</span><input value={source} readOnly={Boolean(saved)} disabled={busy} required onChange={event => {
            setSource(event.target.value); setDirty(true); setExisting(undefined); setComparison(undefined); setError('');
          }} /></label>}
          <label className="field"><span>许可说明</span><input value={license} readOnly={Boolean(saved)} disabled={busy} onChange={event => { setLicense(event.target.value); setDirty(true); }} /></label>
          <label className="field"><span>中文名称</span><input value={name} readOnly={Boolean(saved)} disabled={busy} onChange={event => { setDisplayName(event.target.value); setDirty(true); }} /></label>
          <fieldset className="skill-author-body">
            <legend>适用助手</legend>
            {skillAssistantOptions.map(({ id, label }) => <div key={id}>
              <label><input type="checkbox" checked={Object.hasOwn(assistantScenarios, id)} disabled={busy} onChange={event => {
                const next = { ...assistantScenarios };
                if (event.target.checked) next[id] = '';
                else delete next[id];
                setAssistantScenarios(next);
                setDirty(true);
              }} /> {label}</label>
              {Object.hasOwn(assistantScenarios, id) && <label className="field">
                <span>{label}的业务场景和预期结果</span>
                <textarea required maxLength={300} rows={2} value={assistantScenarios[id]} disabled={busy} onChange={event => {
                  setAssistantScenarios(current => ({ ...current, [id]: event.target.value }));
                  setDirty(true);
                }} />
              </label>}
            </div>)}
          </fieldset>
          <label className="field"><span>资料和工具变更</span><textarea rows={2} value={capabilityChanges} maxLength={500}
            disabled={busy} onChange={event => { setCapabilityChanges(event.target.value); setDirty(true); }} /></label>
          <button type="submit" disabled={busy || result.missingFiles.length > 0 || !Object.keys(assistantScenarios).length}>保存草稿</button>
        </form>
      </section>}
      {saved && <section aria-label="送审记录" className="skill-submission">
        {review && <p>{review.version && '版本 ' + review.version + ' · '}{reviewStatusLabel(review.status)}</p>}
        {review?.reason && <p>审核说明　{review.reason}</p>}
        {awaitingReview && <button type="button" disabled={busy} onClick={() => void run(async () => {
          setReview((await loadDraft(saved.id, recordId)).review);
          setListRevision(value => value + 1);
        })}>刷新送审状态</button>}
        <form className="skill-authoring-fields" onSubmit={event => { event.preventDefault(); void submitForReview(); }}>
          <label className="field"><span>修订说明</span><input value={changelog} disabled={busy || awaitingReview} onChange={event => setChangelog(event.target.value)} /></label>
          <button type="submit" className="primary" disabled={busy || dirty || !fileVersion || awaitingReview || alreadyPublished}>提交审核</button>
        </form>
        {dirty && <p className="muted">保存修改后可提交审核。</p>}
        {!dirty && !fileVersion && <p className="muted">提交审核前请确认文件头部已填写版本，再核对导入内容。</p>}
      </section>}
    </details>
  </>;
}
