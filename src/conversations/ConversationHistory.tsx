import { ChevronDown, History, Plus } from 'lucide-react';
import { dateText } from '../api/api.js';
import ConversationDelete from './ConversationDelete.tsx';
import './conversation-history.css';

type Thread = {
  id: string;
  title?: string;
  updatedAt?: string;
  messages?: { role: string; content?: string; message?: string }[];
};

export function ConversationTitle({ title }: { title: string }) {
  return title.length > 32
    ? <span className="conversation-long-title"><span>{title.slice(0, -9)}</span><span>{title.slice(-9)}</span></span>
    : <span>{title}</span>;
}

export default function ConversationHistory({ id, threads, activeId, disabled, onChoose, onDeleted, label = '历史对话', onOpenChange, emptyState, children }: {
  id?: string; threads: Thread[]; activeId?: string | null; disabled?: boolean; label?: string; children?: React.ReactNode;
  onChoose: (threadId: string) => void; onDeleted: (threadId: string) => void;
  onOpenChange?: (open: boolean) => void;
  emptyState?: React.ReactNode;
}) {
  return <div className="conversation-actions">
    <details id={id} className="conversation-history" open onToggle={event => onOpenChange?.(event.currentTarget.open)}>
      <summary><History size={16} aria-hidden="true" /><span>{label}</span><ChevronDown className="conversation-chevron" size={15} aria-hidden="true" /></summary>
      {threads.length ? <ul aria-label={label} tabIndex={id ? -1 : undefined}>
        {threads.map(thread => {
          const first = thread.messages?.find(item => item.role === 'user');
          const firstLine = (first?.content || first?.message || '').split(/\r?\n/u, 1)[0];
          const title = (thread.title === firstLine.slice(0, 45) ? firstLine : thread.title) || firstLine || '对话';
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
    {activeId && <button type="button" className="text-button" disabled={disabled} onClick={() => onChoose('')}><Plus size={16} aria-hidden="true" />新对话</button>}
  </div>;
}
