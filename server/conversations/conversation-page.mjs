const conversationPageSize = 30;

export function conversationCursor({ beforeAt, beforeId }) {
  if (!beforeAt && !beforeId) return undefined;
  if (typeof beforeId !== 'string' || !beforeId || typeof beforeAt !== 'string' || !Number.isFinite(Date.parse(beforeAt))) {
    throw Object.assign(new Error('请重新读取历史对话'), { status: 400 });
  }
  return { updatedAt: beforeAt, id: beforeId };
}

function hasText(value) {
  return typeof value === 'string' && /\S/u.test(value.replace(/[\u200b\ufeff]/gu, ''));
}

function hasAnswer(turn) {
  return hasText(turn?.question) || hasText(turn?.answer);
}

// 只判断历史是否有可展示的内容。附件、评估、确认结果等可独立于文字存在。
export function hasConversationBody(thread) {
  if (thread.kind === 'assistant-run') {
    return hasText(thread.input?.text) || thread.input?.history?.some(hasAnswer)
      || Object.entries(thread.result ?? {}).some(([key, value]) =>
        !['replyMeta', 'skillLoads', 'steps'].includes(key) && (typeof value === 'string' ? hasText(value)
          : Array.isArray(value) ? value.length : value != null));
  }
  if (thread.kind === 'indicator-inquiry') return hasAnswer(thread.response) || thread.response?.turns?.some(hasAnswer);
  return thread.messages?.some(turn => hasText(turn.content) || hasText(turn.message) || turn.proposal || turn.materialIds?.length)
    || thread.materials?.length || thread.items?.length || thread.analysis || thread.previousAssessments?.length || thread.plan || thread.receipt
    || Object.keys(thread.savedItems ?? {}).length > 0;
}

/**
 * 有些助手只在答复上保存引用。按轮检查，避免仅留下失效答复对应的问题或标题。
 * @template T
 * @param {T[]} messages
 * @param {(turn: T) => boolean} allowed
 */
export function visibleTurns(messages, allowed) {
  const result = [];
  for (let i = 0; i < messages.length; i++) {
    const first = messages[i];
    const reply = first.role === 'user' && messages[i + 1]?.role === 'assistant' ? messages[++i] : null;
    if (!allowed(first) || (reply && !allowed(reply))) continue;
    result.push(first);
    if (reply) result.push(reply);
  }
  return result;
}

export function visibleTitle(thread, messages, fallback = '历史对话') {
  if (messages.length && messages[0] === thread.messages[0]) return thread.title;
  const question = messages.find(turn => turn.role === 'user');
  return (question?.message || question?.content)?.trim().split(/\r?\n/u)[0].slice(0, 45) || fallback;
}

/**
 * 按可见条数分页。多找到一条可见记录才返回游标，游标只引用本页最后一条可见记录。
 * @typedef {{ id: string, updatedAt: string }} Cursor
 * @template {Cursor} Row
 * @template Item
 * @param {Cursor | undefined} before
 * @param {(options: { limit: number, before?: Cursor }) => Row[]} read
 * @param {(row: Row) => Item | null} project
 */
export function conversationPage(before, read, project) {
  const threads = [];
  const limit = conversationPageSize + 1;
  let last;
  for (;;) {
    const rows = read({ before, limit });
    for (const row of rows) {
      if (!hasConversationBody(row)) continue;
      const item = project(row);
      if (!item) continue;
      if (threads.length === conversationPageSize) return { threads, nextCursor: last };
      threads.push(item);
      last = { id: row.id, updatedAt: row.updatedAt };
    }
    if (rows.length < limit) return { threads, nextCursor: null };
    const { id, updatedAt } = rows.at(-1);
    before = { id, updatedAt };
  }
}

export function includeConversation(threads, id, load) {
  if (!id || threads.some(thread => thread.id === id)) return threads;
  const thread = load(id);
  return thread && hasConversationBody(thread) ? [thread, ...threads] : threads;
}
