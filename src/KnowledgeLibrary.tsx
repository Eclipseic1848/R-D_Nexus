import { useEffect, useRef, useState } from 'react';
import { BookOpen, Plus, Search } from 'lucide-react';
import { api, dateText, newRequestId } from './api.js';
import { RecordAttachments } from './RecordAttachments.jsx';
import { knowledgeBodyParts } from '../shared/knowledge-passages.mjs';

type Scope = 'department' | 'center';
type Entry = {
  id: string; title: string; body: string; managed: boolean; status: 'draft' | 'submitted' | 'published' | 'existing';
  version: number; revision?: number; seriesId?: string; active: boolean; updatedAt?: string; sourceStatus?: string;
  scope?: Scope; organizationName?: string; ownerName?: string; confirmedAt?: string; confirmedBy?: string;
  canEdit: boolean; canRevise: boolean; canPublish: boolean;
};
type Library = { items: Entry[]; organizations: { id: string; name: string }[]; centerId?: string; canDraft: boolean };
function entryStatus(entry: Entry) {
  if (entry.status === 'existing') return ['业务参考资料', entry.sourceStatus && '原记录：' + entry.sourceStatus].filter(Boolean).join(' · ');
  if (entry.status === 'published') return entry.active ? '已发布 · 当前生效' : '已发布 · 历史版本';
  return entry.status === 'draft' ? '草稿' : '待发布';
}

export default function KnowledgeLibrary({ open, search, entryId, sourceLocation }: {
  open: (id: string) => void; search: (id?: string) => void | Promise<void>; entryId?: string | null; sourceLocation?: string | null;
}) {
  const [library, setLibrary] = useState<Library>();
  const [selected, setSelected] = useState(entryId || '');
  const [filter, setFilter] = useState('current');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState<Scope>('department');
  const [organizationId, setOrganizationId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const request = useRef('');
  const passage = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let active = true;
    api('/knowledge-library').then(data => { if (active) setLibrary(data); })
      .catch((cause: Error) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [loadAttempt]);

  useEffect(() => {
    if (entryId) setSelected(entryId);
  }, [entryId]);

  const item = library?.items.find(entry => entry.id === selected);
  useEffect(() => {
    if (sourceLocation && item?.id === entryId) passage.current?.focus();
  }, [sourceLocation, item, entryId]);
  const rows = (library?.items || []).filter(entry => {
    if (filter === 'current' && !(entry.status === 'published' && entry.active)) return false;
    if (filter === 'reference' && entry.status !== 'existing') return false;
    if (filter === 'previous' && !(entry.status === 'published' && !entry.active)) return false;
    if (filter === 'drafts' && !['draft', 'submitted'].includes(entry.status)) return false;
    return !query.trim() || (entry.title + '\n' + entry.body).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  }).sort((left, right) => (right.updatedAt || '').localeCompare(left.updatedAt || '') || left.title.localeCompare(right.title, 'zh'));
  const versions = item?.seriesId ? library?.items.filter(entry => entry.seriesId === item.seriesId && entry.id !== item.id
    && entry.status === 'published').sort((left, right) => (right.revision || 0) - (left.revision || 0)) : [];

  function pick(id: string) {
    setSelected(id); setEditing(false); setNotice(''); setError('');
  }
  function edit(entry?: Entry) {
    setSelected(entry?.id || ''); setEditing(true); setTitle(entry?.title || ''); setBody(entry?.body || '');
    setScope(library?.organizations.length ? 'department' : 'center'); setOrganizationId(library?.organizations[0]?.id || '');
    setNotice(''); setError(''); request.current = newRequestId();
  }
  async function askSource(id?: string) {
    setBusy(true); setError('');
    try { await search(id); } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function act(action: 'save' | 'submit' | 'publish' | 'return' | 'revise') {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = {
        action, ...(item && { id: item.id, version: item.version }),
        ...(action === 'save' && { title, body, ...(item ? {} : { scope, organizationId, requestId: request.current }) }),
      };
      const result: { item: Entry } = await api('/knowledge-library', payload);
      setSelected(result.item.id); setEditing(false);
      setNotice({ save: '草稿已保存', submit: '已提交发布确认', publish: '新版本已生效', return: '已退回起草人', revise: '已创建修订草稿' }[action]);
      if (result.item.status !== 'published') setFilter('drafts'); else setFilter('current');
      setLoadAttempt(value => value + 1);
    } catch (cause) {
      setError((cause as Error).message);
    } finally { setBusy(false); }
  }
  async function removeAttachment(fileId: string) {
    if (!item || busy) throw new Error('当前知识正在更新，请稍后再移除');
    setBusy(true);
    try {
      await api('/knowledge-library', { action: 'removeAttachment', id: item.id, version: item.version, fileId });
      setLoadAttempt(value => value + 1);
    } finally { setBusy(false); }
  }

  return <div>
    <div className="heading-actions">
      <button type="button" disabled={busy} onClick={() => void askSource()}><Search size={16} aria-hidden="true" />查研发知识</button>
      {library?.canDraft && <button className="primary" type="button" disabled={busy} onClick={() => edit()}>
        <Plus size={16} aria-hidden="true" />起草知识
      </button>}
    </div>
    {error && <div className="button-row"><p className="error" role="alert">{error}</p>
      <button type="button" onClick={() => { setError(''); setLoadAttempt(value => value + 1); }}>重新读取</button></div>}
    {library && entryId && selected === entryId && !item && <p role="status">当前账号无法查看这份知识</p>}
    {notice && <p role="status">{notice}</p>}
    {editing ? <form className="panel" onSubmit={event => { event.preventDefault(); void act('save'); }}>
      <div className="panel-title"><h2>{item ? '修改草稿' : '起草知识'}</h2></div>
      <label className="field"><span>标题</span><input required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label className="field"><span>正文</span><textarea rows={10} required maxLength={48000} value={body} onChange={event => setBody(event.target.value)} /></label>
      {!item && <div className="button-row">
        <label className="field"><span>发布范围</span><select value={scope} onChange={event => setScope(event.target.value as Scope)}>
          {Boolean(library?.organizations.length) && <option value="department">部门内使用</option>}
          {library?.centerId && <option value="center">研发中心统一使用</option>}
        </select></label>
        {scope === 'department' && <label className="field"><span>所属部门</span><select required value={organizationId}
          onChange={event => setOrganizationId(event.target.value)}>
          {library?.organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
        </select></label>}
      </div>}
      <div className="button-row"><button className="primary" type="submit" disabled={busy}>保存草稿</button>
        <button type="button" disabled={busy} onClick={() => setEditing(false)}>取消</button></div>
    </form> : item ? <section className="panel">
      <div className="panel-title"><div><h2>{item.title}</h2>
        <p>{[item.revision && '第 ' + item.revision + ' 版', item.organizationName, entryStatus(item), item.managed && item.ownerName && '起草人 ' + item.ownerName]
          .filter(Boolean).join(' · ')}</p></div><button type="button" onClick={() => pick('')}>返回知识库列表</button></div>
      {item.status === 'published' && <p>{item.confirmedBy ? '发布人 ' + item.confirmedBy + ' · ' : ''}
        {dateText(item.confirmedAt)}</p>}
      {knowledgeBodyParts(item.body).map(part => {
        const match = part.location === sourceLocation && item.id === entryId;
        return <p key={part.location} ref={match ? passage : undefined} tabIndex={match ? -1 : undefined}
          style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{part.text}</p>;
      })}
      <div className="button-row">
        {item.canEdit && <button type="button" onClick={() => edit(item)} disabled={busy}>修改草稿</button>}
        {item.canEdit && <button className="primary" type="button" onClick={() => void act('submit')} disabled={busy}>提交发布确认</button>}
        {item.canPublish && <button className="primary" type="button" onClick={() => void act('publish')} disabled={busy}>确认发布</button>}
        {item.canPublish && <button type="button" onClick={() => void act('return')} disabled={busy}>退回草稿</button>}
        {item.canRevise && <button type="button" onClick={() => void act('revise')} disabled={busy}>起草修订</button>}
        {item.status === 'published' && <button type="button" disabled={busy} onClick={() => void askSource(item.id)}>查这份资料</button>}
        {!item.managed && <button type="button" onClick={() => open(item.id)}>打开原业务记录</button>}
      </div>
      {!!versions?.length && <div className="button-row"><span>其他已发布版本</span>{versions.map(version =>
        <button key={version.id} type="button" onClick={() => pick(version.id)}>第 {version.revision} 版</button>)}</div>}
      <RecordAttachments key={item.id} record={{ id: item.id, version: item.version, canEdit: item.canEdit, frozen: !item.canEdit }}
        removeFile={item.canEdit ? removeAttachment : undefined} />
    </section> : <section className="panel">
      <div className="panel-title"><h2>资料</h2><div className="button-row">
        <select aria-label="筛选版本" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="current">当前生效知识</option><option value="reference">业务参考资料</option>
          <option value="previous">历史发布版本</option><option value="drafts">草稿与待发布</option><option value="all">全部可见资料</option>
        </select>
        <input type="search" aria-label="搜索知识" placeholder="搜索标题或正文"
          value={query} onChange={event => setQuery(event.target.value)} />
      </div></div>
      {!library && !error ? <p role="status">正在读取知识库…</p> : !rows.length && <p>当前没有符合条件的资料</p>}
      <ul className="file-list" style={{ listStyle: 'none', padding: 0 }}>
        {rows.map(entry => <li key={entry.id} className="button-row">
          <button type="button" onClick={() => pick(entry.id)}><BookOpen size={15} aria-hidden="true" />{entry.title || '未命名知识'}</button>
          <small>{[entry.organizationName, entry.revision && '第 ' + entry.revision + ' 版', entryStatus(entry)].filter(Boolean).join(' · ')}</small>
        </li>)}
      </ul>
    </section>}
  </div>;
}
