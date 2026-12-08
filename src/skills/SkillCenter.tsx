import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowUpRight, Search, Sparkles } from 'lucide-react';
import type { SkillHubSkill } from '../../server/skills/skillhub.ts';
import type { SkillHubPackagePreview } from '../../server/skills/skillhub-import.ts';
import { api } from '../api/api.js';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { workspaceRoute } from '../workspace/workspace-route.js';
import { shanghaiDateTime } from '../../shared/time/time.mjs';
import './skill-center.css';

type Catalog = {
  hubUrl: string;
  issue?: string;
  canImport?: boolean;
  account: { userId: string; displayName: string } | null;
  skills: (SkillHubSkill & { sourceRecordId?: string })[];
  recent?: { threadId: string; messageId: string; skillId: string; title: string; time: string; name: string; version: string }[];
};

function SkillImport({ hub }: { hub: string }) {
  const [result, setResult] = useState<{ preview: SkillHubPackagePreview; bundle: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      if (file instanceof File && file.size > 1024 * 1024) throw new Error('请选择 1 MB 以内的 SKILL.md。');
      const markdown = file instanceof File && file.size
        ? new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) : String(data.get('markdown') || '');
      setResult(await api('/skill-center/preview', { markdown }));
    } catch (cause) {
      setError(cause instanceof TypeError ? '请用 UTF-8 编码保存 SKILL.md。' : (cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <details className="panel content-panel">
    <summary>导入 SKILL.md</summary>
    <form onSubmit={preview}>
      <label className="field"><span>选择文件</span><input type="file" name="file" accept=".md" disabled={busy} /></label>
      <label className="field"><span>或粘贴 SKILL.md 内容</span><textarea name="markdown" rows={4} disabled={busy} /></label>
      <button type="submit" disabled={busy}>{busy ? '正在核对…' : '核对导入内容'}</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}
    {result && <section aria-label="SkillHub 核对结果">
      <h3>{result.preview.displayName || result.preview.name}</h3>
      <p>{result.preview.description}</p>
      {result.preview.version && <p>文件版本 {result.preview.version}</p>}
      <div className="skill-hub-links">
        <a download={result.preview.name + '.zip'} href={'data:application/zip;base64,' + result.bundle}>下载已核对的技能包</a>
        <a href={hub + '/dashboard/publish'} target="_blank" rel="noreferrer">到 SkillHub 提交技能包 <ArrowUpRight size={14} /></a>
      </div>
    </section>}
  </details>;
}

export default function SkillCenter({ query, search, useSkill, openRecord, sourceRecordId }: {
  query: string;
  search: (query: string) => void;
  useSkill: (selection: string) => void;
  openRecord: (id: string) => void;
  sourceRecordId: string;
}) {
  const [result, setResult] = useState<{ query: string; revision: number; catalog: Catalog }>();
  const [revision, setRevision] = useState(0);
  const [readError, setReadError] = useState('');
  const [accountError, setAccountError] = useState('');
  const [saving, setSaving] = useState(false);
  const [changeAccount, setChangeAccount] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [claimed, setClaimed] = useState('');
  const catalog = result?.catalog;
  const current = result?.query === query && result.revision === revision;
  const hub = catalog?.hubUrl.replace(/\/+$/u, '');

  useEffect(() => {
    let active = true;
    setReadError('');
    api('/skill-center?' + new URLSearchParams({ q: query })).then((catalog: Catalog) => {
      if (active) setResult({ query, revision, catalog });
    }).catch((error: Error) => { if (active) setReadError(error.message); });
    return () => { active = false; };
  }, [query, revision]);

  async function updateAccount(token?: string) {
    setSaving(true);
    setAccountError('');
    try {
      const { account }: Pick<Catalog, 'account'> = await api('/skill-center/account',
        token === undefined ? {} : { token }, token === undefined ? 'DELETE' : 'PUT');
      setResult(previous => previous && { ...previous, catalog: { ...previous.catalog, account, skills: [] } });
      setChangeAccount(false);
      setRevision(value => value + 1);
    } catch (error) {
      setAccountError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = String(new FormData(event.currentTarget).get('token') || '').trim();
    if (token) void updateAccount(token);
    else setAccountError('请填写个人令牌。');
  }

  async function claim(skill: SkillHubSkill) {
    setClaiming(true);
    setClaimError('');
    setClaimed('');
    try {
      await api('/skill-center/source', { skill: [skill.id, skill.namespace, skill.slug].join('/'), recordId: sourceRecordId }, 'PUT');
      setClaimed('已将「' + (skill.displayName || skill.slug) + '」关联到来源需求。');
      setRevision(value => value + 1);
    } catch (error) {
      setClaimError((error as Error).message);
    } finally {
      setClaiming(false);
    }
  }

  return <div className="skill-center" data-tour-page="skill-center">
    <section className="panel content-panel" aria-label="SkillHub 账户" data-tour="skill-center-account">
      <div className="panel-title">
        <h2>SkillHub 账户</h2>
        {catalog?.account && <span className="muted">{catalog.account.displayName || catalog.account.userId}</span>}
      </div>
      {catalog?.account && !changeAccount ? <div className="skill-hub-links">
        <button type="button" className="text-button" onClick={() => { setChangeAccount(true); setAccountError(''); }}>更新个人令牌</button>
        <button type="button" className="text-button" disabled={saving} onClick={() => void updateAccount()}>解除关联</button>
      </div> : (catalog || readError) && <form onSubmit={connect} className="skill-center-account-form">
        <label className="field"><span>个人令牌</span><input required type="password" name="token" autoComplete="off" disabled={saving} /></label>
        <div className="skill-hub-links">
          <button type="submit" className="primary" disabled={saving}>{saving ? '正在关联…' : '关联账户'}</button>
          {changeAccount && <button type="button" disabled={saving} onClick={() => { setChangeAccount(false); setAccountError(''); }}>取消</button>}
        </div>
        <p className="muted">请在 SkillHub 账户中生成个人令牌。{hub && <a href={hub + '/dashboard/tokens'} target="_blank" rel="noreferrer">打开令牌管理 <ArrowUpRight size={14} /></a>}</p>
      </form>}
      {accountError && <p role="alert" className="error">{accountError}</p>}
    </section>
    {catalog?.canImport && hub && <SkillImport hub={hub} />}
    {current && Boolean(catalog?.recent?.length) && <section className="panel content-panel" aria-label="近期使用">
      <div className="panel-title"><h2>近期使用</h2></div>
      <ul className="skill-results">{catalog?.recent?.map(item => <li key={item.messageId + item.skillId}>
        <div className="skill-result-heading">
          <strong>{item.name} · {item.version}</strong><span className="muted">{shanghaiDateTime(item.time)}</span>
        </div>
        <a href={'#' + workspaceRoute('analysis/' + item.threadId, new URLSearchParams({ turn: item.messageId }))}>{item.title || '打开原对话'} <ArrowUpRight size={14} /></a>
      </li>)}</ul>
    </section>}
    <section className="panel content-panel" aria-labelledby="skill-list-title">
      <div className="panel-title"><h2 id="skill-list-title">需求分析办理方法</h2>
        {hub && <nav className="skill-hub-links" aria-label="SkillHub 入口">
          <a href={hub + '/skills'} target="_blank" rel="noreferrer">技能广场 <ArrowUpRight size={14} /></a>
          <a href={hub + '/dashboard/stars'} target="_blank" rel="noreferrer">我的收藏 <ArrowUpRight size={14} /></a>
          <a href={hub + '/dashboard/skills'} target="_blank" rel="noreferrer">我的技能 <ArrowUpRight size={14} /></a>
        </nav>}
      </div>
      {sourceRecordId && <p>请选择与这条需求中已发布的办理方法对应的技能。 <button type="button" className="text-button" onClick={() => openRecord(sourceRecordId)}>查看来源需求</button></p>}
      {claimed && <p role="status">{claimed}</p>}
      {claimError && <p className="error" role="alert">{claimError}</p>}
      {catalog?.account && <form key={query} className="skill-search" role="search" data-tour="skill-center-search" onSubmit={event => {
        event.preventDefault();
        search(String(new FormData(event.currentTarget).get('q') || '').trim());
      }}>
        <label className="field"><span>查找办理方法</span><input type="search" name="q" defaultValue={query} placeholder="输入方法名称或业务场景" /></label>
        <button type="submit"><Search size={15} aria-hidden="true" />搜索</button>
        {query && <button type="button" className="text-button" onClick={() => search('')}>清除搜索</button>}
      </form>}
      {readError || (current && catalog?.issue) ? <div role="alert" className="error">{readError || catalog?.issue} <button type="button" onClick={() => setRevision(value => value + 1)}>重新读取</button></div>
        : !current ? <p role="status">正在读取办理方法…</p>
        : !catalog?.account ? <p>关联个人 SkillHub 账户后，可在需求分析中选用办理方法。</p>
        : !catalog.skills.length ? <p>{query ? '没有找到匹配的办理方法。' : '当前没有可用于需求分析的办理方法。'}</p>
        : <ul className="skill-results">{catalog.skills.map(skill => <li key={skill.id}>
          <div className="skill-result-heading"><h3>{skill.displayName || skill.slug}</h3><span className="muted">版本 {skill.version}</span></div>
          {skill.summary && <p>{skill.summary}</p>}
          <div className="skill-hub-links">
            <button type="button" data-tour="skill-center-use" {...assistantPurposeProps('analysis')}
              onClick={() => useSkill([skill.id, skill.namespace, skill.slug].join('/'))}>
              <Sparkles size={15} aria-hidden="true" />在需求分析中使用
            </button>
            {hub && <a href={hub + '/space/' + encodeURIComponent(skill.namespace) + '/' + encodeURIComponent(skill.slug)
              + '?' + new URLSearchParams({ skillId: String(skill.id), version: skill.version })} target="_blank" rel="noreferrer">查看技能详情 <ArrowUpRight size={14} /></a>}
            {skill.sourceRecordId && <button type="button" className="text-button" onClick={() => openRecord(skill.sourceRecordId!)}>查看来源需求</button>}
            {sourceRecordId && !skill.sourceRecordId && <button type="button" disabled={claiming} onClick={() => void claim(skill)}>关联来源</button>}
          </div>
        </li>)}</ul>}
    </section>
  </div>;
}
