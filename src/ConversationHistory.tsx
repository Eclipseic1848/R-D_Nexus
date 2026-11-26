import { dateText } from './api.js';
import ConversationDelete from './ConversationDelete.tsx';
import './conversation-history.css';

type Thread = {
  id: string;
  title?: string;
  updatedAt?: string;
  messages?: { role: string; content?: string; message?: string }[];
};

export default function ConversationHistory({ threads, activeId, disabled, onChoose, onDeleted }: {
  threads: Thread[]; activeId?: string; disabled?: boolean;
  onChoose: (threadId: string) => void; onDeleted: (threadId: string) => void;
}) {
  return <div className="conversation-actions">
    <select aria-label="历史对话" value={activeId || ''} disabled={disabled} onChange={event => onChoose(event.target.value)}>
      <option value="">新对话</option>
      {threads.map(thread => {
        const first = thread.messages?.find(item => item.role === 'user');
        const label = thread.title || (first?.content || first?.message || '对话').slice(0, 42);
        return <option key={thread.id} value={thread.id}>{label}{thread.updatedAt ? ' · ' + dateText(thread.updatedAt).slice(0, 16) : ''}</option>;
      })}
    </select>
    {activeId && <button type="button" className="text-button" disabled={disabled} onClick={() => onChoose('')}>新对话</button>}
    {activeId && <ConversationDelete key={activeId} threadId={activeId} disabled={disabled} onDeleted={onDeleted} />}
  </div>;
}
