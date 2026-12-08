import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { SkillHubPackagePreview } from '../../server/skills/skillhub-import.ts';
import { api } from '../api/api.js';

type Props = { hub: string; sourceRecordId: string };
type Draft = { id: number; revision: number; namespace: string; source: string; license: string; displayName: string; skillName: string };
type Preview = { preview: SkillHubPackagePreview; bundle: string; missingFiles: string[] };
type Failure = Error & { status?: number };

async function draftRequest<T>(query: URLSearchParams, body?: object): Promise<T> {
  const csrf = document.cookie.split(';').map(field => field.trim()).find(field => field.startsWith('XSRF-TOKEN='))?.slice('XSRF-TOKEN='.length);
  const headers = new Headers();
  if (csrf) headers.set('X-XSRF-TOKEN', decodeURIComponent(csrf));
  if (body) headers.set('Content-Type', 'application/json');
  const response = await fetch('/api/skill-center/draft' + (query.size ? '?' + query : ''), {
    credentials: 'same-origin', method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data?.error?.message || data?.error || data?.message || '草稿办理失败，请重试。'), { status: response.status });
  return data;
}

function AuthoringForm({ hub, sourceRecordId }: Props) {
  const boundSource = sourceRecordId ? '研枢需求/' + sourceRecordId : '';
  const [source, setSource] = useState(boundSource);
  const [license, setLicense] = useState('');
  const [displayName, setDisplayName] = useState<string>();
  const [markdown, setMarkdown] = useState('');
  const [revision, setRevision] = useState<number>();
  const [result, setResult] = useState<Preview>();
  const [drafts, setDrafts] = useState<Draft[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure>();
  const [notice, setNotice] = useState('');
  const name = displayName ?? result?.preview.displayName ?? result?.preview.name ?? '';

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setNotice('');
    try { await work(); }
    catch (cause) { setError(cause as Failure); }
    finally { setBusy(false); }
  }
  function edit(text: string) {
    setMarkdown(text); setResult(undefined); setError(undefined); setNotice('');
  }
  function preview() {
    return run(async () => {
      setResult(await api('/skill-center/preview', { markdown }));
    });
  }
  function save() {
    return run(async () => {
      const saved = await draftRequest<{ id: number; revision: number; changed: boolean }>(new URLSearchParams(), {
        recordId: sourceRecordId, source, license, displayName: name, markdown, expectedRevision: revision,
      });
      setRevision(saved.revision);
      setDrafts(undefined);
      setNotice(saved.changed ? `已保存草稿，第 ${saved.revision} 次修订。` : `草稿内容一致，仍为第 ${saved.revision} 次修订。`);
    });
  }
  function readDrafts(id?: number) {
    return run(async () => {
      const query = new URLSearchParams({ source: sourceRecordId });
      if (id === undefined) {
        setDrafts((await draftRequest<{ drafts: Draft[] }>(query)).drafts);
        return;
      }
      query.set('id', String(id));
      const { draft } = await draftRequest<{ draft: Draft & { markdown: string } }>(query);
      edit(draft.markdown); setRevision(draft.revision); setSource(boundSource || draft.source);
      setLicense(draft.license || ''); setDisplayName(draft.displayName || undefined); setDrafts(undefined);
    });
  }
  function newDraft() {
    edit(''); setRevision(undefined); setDisplayName(undefined); setLicense(''); setSource(boundSource); setDrafts(undefined);
  }

  return <details className="panel content-panel">
    <summary>导入 SKILL.md</summary>
    <div className="skill-hub-links">
      <button type="button" disabled={busy} onClick={() => readDrafts()}>查看我的草稿</button>
      {revision && !boundSource && <button type="button" disabled={busy} onClick={newDraft}>新建草稿</button>}
      {revision && <span>正在编辑第 {revision} 次修订</span>}
    </div>
    {drafts && (drafts.length ? <ul className="skill-results" aria-label="我的草稿">{drafts.map(item => <li key={item.id}>
      <button type="button" disabled={busy} onClick={() => readDrafts(item.id)}>{item.displayName || item.skillName} · 第 {item.revision} 次修订</button>
      <span className="muted"> {item.source}</span>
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
    {error && <p role="alert" className="error">{error.message} {error.message.includes('SkillHub') && error.message.includes('登录') &&
      <a href={hub + '/login'} target="_blank" rel="noreferrer">登录 SkillHub <ArrowUpRight size={14} /></a>}</p>}
    {notice && <p role="status">{notice}</p>}
    {result && <section aria-label="SkillHub 核对结果">
      <h3>{result.preview.displayName || result.preview.name}</h3>
      <p>{result.preview.description}</p>
      <dl className="skill-detail-meta"><div><dt>英文标识</dt><dd>{result.preview.name}</dd></div>
        {result.preview.version && <div><dt>文件版本</dt><dd>{result.preview.version}</dd></div>}</dl>
      {result.missingFiles.length > 0 && <p role="alert">缺少引用文件 {result.missingFiles.join('、')}。请将相关步骤写入正文后重新核对。</p>}
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <label className="field"><span>原始来源</span><input value={source} readOnly={Boolean(boundSource || revision)} disabled={busy} required onChange={event => setSource(event.target.value)} /></label>
        <label className="field"><span>许可说明</span><input value={license} disabled={busy} onChange={event => setLicense(event.target.value)} /></label>
        <label className="field"><span>中文名称</span><input value={name} disabled={busy} onChange={event => setDisplayName(event.target.value)} /></label>
        <button type="submit" disabled={busy || result.missingFiles.length > 0}>保存草稿</button>
      </form>
      {!result.missingFiles.length && <div className="skill-hub-links">
        <a download={result.preview.name + '.zip'} href={'data:application/zip;base64,' + result.bundle}>下载已核对的技能包</a>
        <a href={hub + '/dashboard/publish'} target="_blank" rel="noreferrer">到 SkillHub 提交技能包 <ArrowUpRight size={14} /></a>
      </div>}
    </section>}
  </details>;
}

export default function SkillAuthoring(props: Props) {
  return <AuthoringForm key={props.hub + '/' + props.sourceRecordId} {...props} />;
}
