export const conversationPageSize = 30;

export function conversationCursor({ beforeAt, beforeId }) {
  if (!beforeAt && !beforeId) return undefined;
  if (typeof beforeId !== 'string' || !beforeId || typeof beforeAt !== 'string' || !Number.isFinite(Date.parse(beforeAt))) {
    throw Object.assign(new Error('请重新读取历史对话'), { status: 400 });
  }
  return { updatedAt: beforeAt, id: beforeId };
}

export function conversationPage(rows, project) {
  const page = rows.slice(0, conversationPageSize);
  const last = page.at(-1);
  return {
    threads: page.map(project).filter(Boolean),
    nextCursor: rows.length > conversationPageSize ? { id: last.id, updatedAt: last.updatedAt } : null,
  };
}

export function includeConversation(threads, id, load) {
  if (!id || threads.some(thread => thread.id === id)) return threads;
  const thread = load(id);
  return thread ? [thread, ...threads] : threads;
}
