export type HistoryThread = {
  id: string;
  title?: string;
  updatedAt?: string;
  messages?: { role: string; content?: string; message?: string }[];
};

export function conversationTitle(thread: HistoryThread) {
  // 旧会话可能只存了首行的前 45 字，摘要沿用完整会话时的显示标题。
  const first = thread.messages?.find(item => item.role === 'user');
  const firstLine = (first?.content || first?.message || '').split(/\r?\n/u, 1)[0];
  return (thread.title === firstLine.slice(0, 45) ? firstLine : thread.title) || firstLine || '对话';
}

export function conversationSummary(thread: HistoryThread) {
  return { id: thread.id, title: conversationTitle(thread), updatedAt: thread.updatedAt };
}
