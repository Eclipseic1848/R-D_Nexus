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

// 业务页内的对话按可用宽度布局，避免在窄表单中强行并排。
export function ConversationLayout({ history, children }: { history: React.ReactNode; children: React.ReactNode }) {
  return <div className="conversation-region">
    <div className="history-split">
      {history && <div className="panel history-rail">{history}</div>}
      <div className="conversation-content">{children}</div>
    </div>
  </div>;
}

export default function ConversationHistory({ id, threads, activeId, disabled, onChoose, onDeleted, label = '历史对话', onOpenChange, emptyState, children, layout = 'left' }: {
  id?: string; threads: HistoryThread[]; activeId?: string | null; disabled?: boolean; label?: string; children?: React.ReactNode;
  layout?: 'left' | 'record';
  onChoose: (threadId: string) => void; onDeleted: (threadId: string) => void;
  onOpenChange?: (open: boolean) => void;
  emptyState?: React.ReactNode;
}) {
  const record = layout === 'record';
  const start = (activeId || layout === 'left') && <button type="button" className="history-new" disabled={disabled}
    onClick={() => onChoose('')}><Plus size={16} aria-hidden="true" />新对话</button>;
  return <div className={record ? 'conversation-actions history-panel record-history' : 'conversation-actions history-panel'}>
    <details id={id} className="conversation-history" open onToggle={event => onOpenChange?.(event.currentTarget.open)}>
      <summary className="history-heading"><HistoryHeading label={label} side={layout === 'left' ? layout : undefined} /></summary>
      {!record && start}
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
    </details>
    {record && start}
  </div>;
}
