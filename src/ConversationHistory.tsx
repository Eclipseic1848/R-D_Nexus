import { useRef } from 'react';
import { History, Plus } from 'lucide-react';
import { dateText } from './api.js';
import ConversationDelete from './ConversationDelete.tsx';
import './conversation-history.css';

type Thread = {
  id: string;
  title?: string;
  updatedAt?: string;
  messages?: { role: string; content?: string; message?: string }[];
};

export default function ConversationHistory({ threads, activeId, disabled, onChoose, onDeleted, label = '历史对话', onOpenChange, children }: {
  threads: Thread[]; activeId?: string | null; disabled?: boolean; label?: string; children?: React.ReactNode;
  onChoose: (threadId: string) => void; onDeleted: (threadId: string) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  return <div className="conversation-actions">
    <details className="conversation-history" ref={details} onToggle={event => onOpenChange?.(event.currentTarget.open)}>
      <summary><History size={16} aria-hidden="true" />{label}</summary>
      {threads.length ? <ul aria-label={label}>
        {threads.map(thread => {
          const first = thread.messages?.find(item => item.role === 'user');
          const title = thread.title || (first?.content || first?.message || '对话').slice(0, 42);
          return <li className="conversation-history-row" key={thread.id}>
            <button type="button" className="conversation-history-open" title={title} disabled={disabled}
              aria-current={activeId === thread.id ? 'true' : undefined} onClick={() => {
                if (details.current) {
                  details.current.open = false;
                  details.current.querySelector('summary')?.focus();
                }
                onChoose(thread.id);
              }}>
              <span>{title}</span>{thread.updatedAt && <time dateTime={thread.updatedAt}>{dateText(thread.updatedAt).slice(0, 16)}</time>}
            </button>
            <ConversationDelete threadId={thread.id} title={title} icon disabled={disabled} onDeleted={onDeleted} />
          </li>;
        })}
      </ul> : <p>暂无历史对话</p>}
      {children}
    </details>
    {activeId && <button type="button" className="text-button" disabled={disabled} onClick={() => onChoose('')}><Plus size={16} aria-hidden="true" />新对话</button>}
  </div>;
}
