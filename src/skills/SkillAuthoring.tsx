import { useState } from 'react';
import type { SkillHubPackagePreview } from '../../server/skills/skillhub-import.ts';
import { api } from '../api/api.js';

type Props = { sourceRecordId: string };
export type ReviewState = { status: string; reason?: string; version?: string };
type SavedDraft = { id: number; revision: number };
type Draft = SavedDraft & { source: string; license: string; displayName: string; skillName: string; version?: string; review?: ReviewState };
type Preview = { preview: SkillHubPackagePreview; missingFiles: string[] };

const reviewStatuses: Record<string, string> = {
  SCANNING: '检查中', SCAN_FAILED: '检查未通过', PENDING: '待审核', REJECTED: '已退回', PUBLISHED: '已发布',
};
export function reviewStatusLabel(status: string) {
  return reviewStatuses[status] || '待确认';
}

export default function SkillAuthoring({ sourceRecordId }: Props) {
  const boundSource = sourceRecordId ? '研枢需求/' + sourceRecordId : '';
  const [source, setSource] = useState(boundSource);
  const [license, setLicense] = useState('');
  const [displayName, setDisplayName] = useState<string>();
  const [markdown, setMarkdown] = useState('');
  const [saved, setSaved] = useState<SavedDraft>();
  const [review, setReview] = useState<ReviewState>();
  const [fileVersion, setFileVersion] = useState('');
  const [changelog, setChangelog] = useState('');
  const [dirty, setDirty] = useState(false);
  const [result, setResult] = useState<Preview>();
  const [drafts, setDrafts] = useState<Draft[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const name = displayName ?? result?.preview.displayName ?? result?.preview.name ?? '';
  const awaitingReview = review?.status === 'SCANNING' || review?.status === 'PENDING';
  const alreadyPublished = review?.status === 'PUBLISHED' && review.version === fileVersion;

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await work(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  function edit(text: string) {
    setMarkdown(text); setResult(undefined); setDirty(true); setError(''); setNotice('');
  }
  function preview() {
    return run(async () => {
      const value: Preview = await api('/skill-center/preview', { markdown });
      setResult(value);
      setFileVersion(value.preview.version || '');
    });
  }
  function save() {
    return run(async () => {
      const value: SavedDraft & { changed: boolean } = await api('/skill-center/draft', {
        recordId: sourceRecordId, source, license, displayName: name, markdown, expectedRevision: saved?.revision,
      });
      setSaved(value);
      setDirty(false);
      setDrafts(undefined);
      setNotice(value.changed ? `已保存草稿，第 ${value.revision} 次修订。` : `草稿内容一致，仍为第 ${value.revision} 次修订。`);
    });
  }
  function submitForReview() {
    if (!saved || dirty || !fileVersion || awaitingReview || alreadyPublished) return;
    return run(async () => {
      const { status } = await api('/skill-center/submit', {
        id: saved.id, recordId: sourceRecordId, version: fileVersion, expectedRevision: saved.revision, changelog: changelog.trim(),
      });
      setReview({ status, version: fileVersion });
      setChangelog('');
      setNotice(status === 'SCAN_FAILED' ? '本版本检查未通过。' : '已提交审核。');
    });
  }
  function readDrafts(id?: number) {
    return run(async () => {
      const query = new URLSearchParams({ source: sourceRecordId });
      if (id === undefined) {
        setDrafts((await api('/skill-center/draft?' + query)).drafts);
        return;
      }
      query.set('id', String(id));
      const { draft }: { draft: Draft & { markdown: string } } = await api('/skill-center/draft?' + query);
      edit(draft.markdown);
      setSaved(draft);
      setDirty(false);
      setReview(draft.review);
      setFileVersion(draft.version || '');
      setChangelog('');
      setSource(boundSource || draft.source);
      setLicense(draft.license || '');
      setDisplayName(draft.displayName || undefined);
      setDrafts(undefined);
    });
  }
  function newDraft() {
    edit(''); setSaved(undefined); setReview(undefined); setFileVersion(''); setChangelog(''); setDisplayName(undefined);
    setLicense(''); setSource(boundSource); setDrafts(undefined);
  }

  return <details className="panel content-panel">
    <summary>导入 SKILL.md</summary>
    <div className="skill-actions">
      <button type="button" disabled={busy} onClick={() => readDrafts()}>查看我的草稿</button>
      {saved && !boundSource && <button type="button" disabled={busy} onClick={newDraft}>新建草稿</button>}
      {saved && <span>正在编辑第 {saved.revision} 次修订</span>}
    </div>
    {drafts && (drafts.length ? <ul className="skill-results" aria-label="我的草稿">{drafts.map(item => <li key={item.id}>
      <button type="button" disabled={busy} onClick={() => readDrafts(item.id)}>{item.displayName || item.skillName} · 第 {item.revision} 次修订</button>
      {item.review && <span className="muted"> {reviewStatusLabel(item.review.status)}</span>}
    </li>)}</ul> : <p role="status">当前没有草稿。</p>)}
    <form onSubmit={event => { event.preventDefault(); void preview(); }}>
      <label className="field"><span>选择文件</span><input type="file" accept=".md" disabled={busy} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void run(async () => {
          setResult(undefined);
          if (file.size > 1024 * 1024) throw new Error('请选择 1 MB 以内的 SKILL.md。');
          const bytes = await file.arrayBuffer();
          try { edit(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
          catch { throw new Error('请用 UTF-8 编码保存 SKILL.md。'); }
        });
      }} /></label>
      <label className="field"><span>或粘贴 SKILL.md 内容</span><textarea rows={6} value={markdown} disabled={busy} required onChange={event => edit(event.target.value)} /></label>
      <button disabled={busy} type="submit">核对导入内容</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {result && <section aria-label="导入核对结果">
      <h3>{result.preview.displayName || result.preview.name}</h3>
      <p>{result.preview.description}</p>
      <dl className="skill-detail-meta"><div><dt>英文标识</dt><dd>{result.preview.name}</dd></div>
        {result.preview.version && <div><dt>文件版本</dt><dd>{result.preview.version}</dd></div>}</dl>
      {result.missingFiles.length > 0 && <p role="alert">缺少引用文件 {result.missingFiles.join('、')}。请将相关步骤写入正文后重新核对。</p>}
      <form className="skill-authoring-fields" onSubmit={event => { event.preventDefault(); void save(); }}>
        {!boundSource && <label className="field"><span>原始来源</span><input value={source} readOnly={Boolean(saved)} disabled={busy} required onChange={event => { setSource(event.target.value); setDirty(true); }} /></label>}
        <label className="field"><span>许可说明</span><input value={license} disabled={busy} onChange={event => { setLicense(event.target.value); setDirty(true); }} /></label>
        <label className="field"><span>中文名称</span><input value={name} disabled={busy} onChange={event => { setDisplayName(event.target.value); setDirty(true); }} /></label>
        <button type="submit" disabled={busy || result.missingFiles.length > 0}>保存草稿</button>
      </form>
    </section>}
    {saved && <section aria-label="送审记录" className="skill-submission">
      {review && <p>{review.version && '版本 ' + review.version + ' · '}{reviewStatusLabel(review.status)}</p>}
      {review?.reason && <p>审核说明　{review.reason}</p>}
      <form className="skill-authoring-fields" onSubmit={event => { event.preventDefault(); void submitForReview(); }}>
        <label className="field"><span>修订说明</span><input value={changelog} disabled={busy || awaitingReview} onChange={event => setChangelog(event.target.value)} /></label>
        <button type="submit" className="primary" disabled={busy || dirty || !fileVersion || awaitingReview || alreadyPublished}>提交审核</button>
      </form>
      {dirty && <p className="muted">保存修改后可提交审核。</p>}
      {!dirty && !fileVersion && <p className="muted">提交审核前请确认文件头部已填写版本，再核对导入内容。</p>}
    </section>}
  </details>;
}
