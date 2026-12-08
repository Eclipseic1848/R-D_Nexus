import { createContext, useContext, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, ChevronDown, Copy, ThumbsDown, ThumbsUp } from 'lucide-react';
import { api, dateText } from '../api/api.js';
import './assistant-feedback.css';

type Rating = 'up' | 'down' | null;
export type ReplyMeta = {
  id: string; completedAt: string | null;
  trace?: { message: string; at?: string; completedAt?: string; stepId?: number;
    details?: { source?: string; action?: string; path?: string; result?: string } }[];
  prediction?: string;
  usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; calls: number; model?: string } | null;
  rating: Rating; reason: string;
};
type Props = { meta?: ReplyMeta | null; text: string };
type Vote = Pick<ReplyMeta, 'rating' | 'reason'>;
const FeedbackScope = createContext<{ votes: Map<string, Vote>; record: (id: string, vote: Vote) => void } | null>(null);

export function AssistantReplyFeedbackScope({ children }: { children: ReactNode }) {
  const [votes, setVotes] = useState(() => new Map<string, Vote>());
  const record = (id: string, vote: Vote) => setVotes(current => new Map(current).set(id, vote));
  return <FeedbackScope.Provider value={{ votes, record }}>{children}</FeedbackScope.Provider>;
}

async function copyReply(text: string, button: HTMLButtonElement) {
  if (window.isSecureContext && navigator.clipboard) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch { /* 内网站点可能禁用了剪贴板 API，改用浏览器的复制命令。 */ }
  }
  const focused = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.className = 'reply-copy-field';
  (button.closest('dialog[open]') || document.body).append(field);
  try {
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

const count = (value: number | null) => value == null ? '未返回' : value.toLocaleString('zh-CN');

export default function AssistantReplyActions(props: Props) {
  return <ReplyControls key={props.meta?.id || props.text} {...props} />;
}

function ReplyControls({ meta, text }: Props) {
  const scope = useContext(FeedbackScope);
  const vote = (meta && scope?.votes.get(meta.id)) || meta || { rating: null, reason: '' };
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const reasonButton = useRef<HTMLButtonElement>(null);
  const usageId = useId();
  const reasonId = useId();

  async function save(next: Rating, reason: string) {
    if (!meta || pending) return;
    setPending(true);
    setError('');
    try {
      const saved: Pick<ReplyMeta, 'rating' | 'reason'> = await api('/assistant/reply-feedback', { id: meta.id, rating: next, reason }, 'PUT');
      scope?.record(meta.id, saved);
      setDraft(saved.reason || '');
      setEditing(false);
      if (editing && next) reasonButton.current?.focus();
    } catch (cause) {
      setError((cause as Error).message);
    } finally { setPending(false); }
  }

  const usage = meta?.usage;
  return <div className="assistant-reply-actions" role="group" aria-label="回复操作">
    <div className="reply-action-line">
      <button className="reply-icon" type="button" title={copied ? '已复制' : '复制回复'} aria-label="复制回复" disabled={!text}
        onClick={async event => {
          const success = await copyReply(text, event.currentTarget);
          setCopied(success);
          setError(success ? '' : '复制失败，请选中回复文字后复制。');
        }}>{copied ? <Check size={15} /> : <Copy size={15} />}</button>
      {copied && <span className="reply-copy-notice" role="status">已复制</span>}
      {meta && <>
        {(['up', 'down'] as const).map(value => {
          const Icon = value === 'up' ? ThumbsUp : ThumbsDown;
          const label = value === 'up' ? '点赞' : '点踩';
          const selected = vote.rating === value;
          return <button key={value} type="button" className="reply-icon" aria-label={label} title={selected ? '撤销' + label : label}
            aria-pressed={selected} disabled={pending} onClick={() => void save(selected ? null : value, '')}>
            <Icon size={15} aria-hidden="true" />
          </button>;
        })}
        {vote.rating && <button type="button" className="reply-link" ref={reasonButton} aria-expanded={editing} aria-controls={reasonId} disabled={pending}
          onClick={() => { setDraft(vote.reason); setEditing(!editing); }}>{vote.reason ? '评价原因' : '补充原因'}</button>}
        {meta.completedAt && <time dateTime={meta.completedAt} title={'完成于 ' + dateText(meta.completedAt)}>{dateText(meta.completedAt).slice(0, 16)}</time>}
        <button type="button" className="reply-usage" title="本次用量" aria-label="本次用量" aria-expanded={usageOpen} aria-controls={usageId}
          onClick={() => setUsageOpen(!usageOpen)}>
          {usage?.totalTokens != null ? count(usage.totalTokens) + ' Token' : '本次用量'}<ChevronDown size={13} aria-hidden="true" />
        </button>
      </>}
    </div>
    {editing && <div id={reasonId} className="reply-reason-editor">
      <label className="field"><span>评价原因（选填）</span>
        <textarea rows={2} value={draft} maxLength={2000} disabled={pending} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { setEditing(false); reasonButton.current?.focus(); } }} /></label>
      <div><button type="button" disabled={pending} onClick={() => void save(vote.rating, draft.trim())}>保存原因</button>
        <button type="button" disabled={pending} onClick={() => { setEditing(false); reasonButton.current?.focus(); }}>取消</button></div>
    </div>}
    {usageOpen && <div id={usageId} className="reply-usage-detail" aria-label="本次用量">
      {usage ? <dl>{[['输入 Token', count(usage.inputTokens)], ['输出 Token', count(usage.outputTokens)], ['总 Token', count(usage.totalTokens)],
        ['模型调用', String(usage.calls) + ' 次'], ...(usage.model ? [['模型', usage.model]] : [])].map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : <p>这条回复没有用量记录。</p>}
    </div>}
    {error && <p className="error reply-feedback-error" role="alert">{error}</p>}
  </div>;
}
