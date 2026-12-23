import { createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, History, PanelLeftClose, PanelLeftOpen, Plus } from 'lucide-react';
import { conversationTitle, type HistoryThread } from '../../shared/conversations/conversation-summary.ts';
import { dateText } from '../api/api.js';
import ConversationDelete from './ConversationDelete.tsx';
import './conversation-history.css';

export function ConversationTitle({ title }: { title: string }) {
  return title.length > 32
    ? <span className="conversation-long-title"><span>{title.slice(0, -9)}</span><span>{title.slice(-9)}</span></span>
    : <span>{title}</span>;
}

export function HistoryHeading({ label, side }: { label: string; side?: 'left' }) {
  const Close = side === 'left' ? PanelLeftClose : ChevronUp;
  const Open = side === 'left' ? PanelLeftOpen : ChevronDown;
  return <>
    <span className="history-title"><History size={16} aria-hidden="true" />{label}</span>
    <span className="history-fold"><Close size={16} aria-hidden="true" />收起</span>
    <span className="history-unfold"><Open size={16} aria-hidden="true" />展开</span>
  </>;
}

// 历史列表由各业务表单维护，共用页面左栏。多条采购明细仍各自绑定原来的标的和草稿。
const HistoryHost = createContext<{ target: HTMLDivElement | null; open: boolean } | null>(null);

export function usePageHistoryOpen() {
  return useContext(HistoryHost)?.open ?? true;
}

export function HistoryWorkspace({ label = '助手办理历史', children }: { label?: string; children: React.ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(true);
  return <ConversationLayout history={
    <details className="conversation-history history-panel" open onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="history-heading"><HistoryHeading label={label} side="left" /></summary>
      <div className="history-groups" ref={setTarget} />
    </details>
  }>
    <HistoryHost.Provider value={{ target, open }}>
      <div className="history-business">{children}</div>
    </HistoryHost.Provider>
  </ConversationLayout>;
}

export function ConversationLayout({ history, children }: { history: React.ReactNode; children: React.ReactNode }) {
  return <div className="conversation-region">
    <div className="history-split">
      {history && <aside className="panel history-rail">{history}</aside>}
      <div className="conversation-content">{children}</div>
    </div>
  </div>;
}

export default function ConversationHistory({ id, threads, activeId, disabled, onChoose, onDeleted, label = '历史对话', groupTitle, emptyState, children, layout = 'left' }: {
  id?: string; threads: HistoryThread[]; activeId?: string | null; disabled?: boolean; label?: string; children?: React.ReactNode;
  layout?: 'left' | 'record';
  onChoose: (threadId: string) => void; onDeleted: (threadId: string) => void;
  groupTitle?: string;
  emptyState?: React.ReactNode;
}) {
  const host = useContext(HistoryHost);
  const start = (activeId || layout === 'left') && <button type="button" className="history-new" disabled={disabled}
    onClick={() => onChoose('')}><Plus size={16} aria-hidden="true" />新对话</button>;
  const content = <>
    {start}
    {threads.length ? <ul aria-label={label} tabIndex={id ? -1 : undefined}>
      {threads.map(thread => {
        const title = conversationTitle(thread);
        return <li className="conversation-history-row" key={thread.id}>
          <button type="button" className="conversation-history-open" title={title} disabled={disabled}
            aria-current={activeId === thread.id ? 'true' : undefined} onClick={() => onChoose(thread.id)}>
            <ConversationTitle title={title} />
            {thread.updatedAt && <time dateTime={thread.updatedAt}>{dateText(thread.updatedAt).slice(0, 16)}</time>}
          </button>
          <ConversationDelete threadId={thread.id} title={title} icon disabled={disabled} onDeleted={onDeleted} />
        </li>;
      })}
    </ul> : emptyState ?? <p>暂无历史对话</p>}
    {children}
  </>;
  if (host) return host.target && createPortal(<div className="history-group">
    {groupTitle && <h3>{groupTitle}</h3>}
    {content}
  </div>, host.target);
  return <div className="conversation-actions history-panel">
    <details id={id} className="conversation-history" open>
      <summary className="history-heading"><HistoryHeading label={label} side="left" /></summary>
      {content}
    </details>
  </div>;
}
