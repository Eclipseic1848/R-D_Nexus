import AssistantReplyBody from './AssistantReplyBody.tsx';
import { useEffect, useState } from 'react';
import { DetailDialog } from '../components/DetailDialog.js';
import { ChevronRight } from 'lucide-react';
import { api, dateText } from '../api/api.js';
import './assistant-feedback.css';

type Entry = {
  id: string; username: string; name: string; assistant: string; rating: 'up' | 'down';
  hasReason: boolean; status: 'pending' | 'resolved'; updatedAt: string;
};
type Page = { items: Entry[]; page: number; total: number; pageSize: number };
type Detail = Pick<Entry, 'rating' | 'updatedAt' | 'status'> & { question: string; answer: string; reason: string };

function FeedbackDetail({ item, notice, onDismiss, onRefresh }: {
  item: Entry; notice: string; onDismiss: () => void; onRefresh: (message: string, reopen?: boolean) => void;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const url = '/assistant/feedback-admin/' + encodeURIComponent(item.id);
  useEffect(() => {
    let active = true;
    setError('');
    api(url).then(value => { if (active) setDetail(value); },
      (cause: Error) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [url, retry]);

  async function resolve() {
    if (!detail || saving) return;
    setSaving(true);
    setError('');
    try {
      await api(url, { status: 'resolved', updatedAt: detail.updatedAt }, 'PUT');
      onRefresh('反馈已标为已处理。');
    } catch (cause) {
      const failure = cause as Error & { status?: number };
      if (failure.status === 409 || failure.status === 404) onRefresh(failure.message, failure.status === 409);
      else setError(failure.message);
    }
    finally { setSaving(false); }
  }
  return <DetailDialog title={item.assistant} label="反馈详情" busy={saving} onDismiss={onDismiss}>
    {notice && <p role="status">{notice}</p>}
    <div className="feedback-context" data-tour-page={detail ? 'feedback-admin/detail' : undefined}>
      {!detail && !error && <p role="status">正在读取这条对话…</p>}
      {detail && <>
        <dl>
          <div><dt>本次评价</dt><dd>{detail.rating === 'up' ? '点赞' : '点踩'}</dd></div>
          <div><dt>用户提问</dt><dd>{detail.question || '未记录'}</dd></div>
          <div><dt>助手回复</dt><dd>{detail.answer ? <AssistantReplyBody text={detail.answer} /> : '未记录'}</dd></div>
          {detail.reason && <div><dt>评价原因</dt><dd>{detail.reason}</dd></div>}
        </dl>
        {detail.status === 'pending' && <button type="button" disabled={saving} onClick={() => void resolve()}>
          {saving ? '正在保存…' : '标为已处理'}</button>}
      </>}
      {error && <div role="alert" className="error"><p>{error}</p>{!detail && <button type="button" onClick={() => setRetry(n => n + 1)}>重试</button>}</div>}
    </div>
  </DetailDialog>;
}

export default function AssistantFeedbackAdmin() {
  const [rating, setRating] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page>();
  const [expanded, setExpanded] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page) });
    if (rating) query.set('rating', rating);
    if (status) query.set('status', status);
    setData(undefined);
    setError('');
    api('/assistant/feedback-admin?' + query).then((value: Page) => {
      if (!active) return;
      const lastPage = Math.max(1, Math.ceil(value.total / value.pageSize));
      if (page > lastPage) setPage(lastPage);
      else {
        setData(value);
        setExpanded(id => value.items.some(item => item.id === id) ? id : '');
      }
    }, (cause: Error) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [rating, status, page, revision]);

  function changeFilter(change: (value: string) => void, value: string) {
    setExpanded('');
    setNotice('');
    setPage(1);
    change(value);
  }
  function turnPage(target: number) {
    setExpanded('');
    setNotice('');
    setPage(target);
  }
  return <section className="panel content-panel assistant-feedback-admin" aria-label="助手回复反馈" data-tour-page={data && !expanded ? 'feedback-admin' : undefined}>
    <div className="feedback-filters">
      <label>评价<select value={rating} onChange={e => changeFilter(setRating, e.target.value)}>
        <option value="">全部评价</option><option value="up">点赞</option><option value="down">点踩</option>
      </select></label>
      <label>处理状态<select value={status} onChange={e => changeFilter(setStatus, e.target.value)}>
        <option value="">全部状态</option><option value="pending">待处理</option><option value="resolved">已处理</option>
      </select></label>
      {data && <span className="muted">共 {data.total} 条</span>}
    </div>
    {notice && !expanded && <p role="status">{notice}</p>}
    {error && <div role="alert" className="error"><p>{error}</p><button type="button" onClick={() => setRevision(n => n + 1)}>重试</button></div>}
    {!data && !error && <p role="status">正在读取反馈…</p>}
    {data && (data.items.length ? <>
      <ul className="feedback-entries" aria-label="反馈记录">{data.items.map(item =>
        <li key={item.id}>
          <button type="button" className="feedback-entry" aria-haspopup="dialog"
            onClick={() => { setNotice(''); setExpanded(item.id); }}>
            <span className="feedback-who"><strong>{item.name || item.username}</strong>
              <span>{item.assistant}</span></span>
            <span className="feedback-assessment">{item.rating === 'up' ? '点赞' : '点踩'}{item.hasReason ? ' · 有原因' : ''}</span>
            <span className="feedback-state">{item.status === 'pending' ? '待处理' : '已处理'}</span>
            <time dateTime={item.updatedAt}>{dateText(item.updatedAt).slice(0, 16)}</time>
            <ChevronRight aria-hidden="true" size={16} />
          </button>
          {expanded === item.id && <FeedbackDetail item={item} notice={notice} onDismiss={() => { setNotice(''); setExpanded(''); }}
            onRefresh={(message, reopen) => {
              if (!reopen) setExpanded('');
              setNotice(message);
              setRevision(n => n + 1);
            }} />}
        </li>)}</ul>
      {data.total > data.pageSize && <nav className="feedback-pagination" aria-label="反馈分页">
        <button type="button" disabled={page <= 1} onClick={() => turnPage(page - 1)}>上一页</button>
        <span>第 {page} / {Math.ceil(data.total / data.pageSize)} 页</span>
        <button type="button" disabled={page * data.pageSize >= data.total} onClick={() => turnPage(page + 1)}>下一页</button>
      </nav>}
    </> : <p>{rating || status ? '没有符合条件的反馈。' : '暂无助手反馈。'}</p>)}
  </section>;
}
