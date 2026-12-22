import { createHash, randomUUID } from 'node:crypto';
import { currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { workbenchHistoryLimit } from '../../shared/workbench/workbench.ts';
import { includeConversation } from './conversation-page.mjs';

const workbenchKind = 'workbench';
const runKind = 'assistant-run';
const pendingWorkbenchRequests = new WeakMap();

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function assistantRunFingerprint(input, scope, result) {
  const output = Array.isArray(result.rows) ? { ...result, rows: result.rows.map(({ id: _id, ...row }) => row) } : result;
  return createHash('sha256').update(JSON.stringify([input, scope, output])).digest('hex');
}

export function saveAssistantRun(store, user, capabilityId, contextId, title, input, result, sourceIds = []) {
  const scope = [...new Set(sourceIds.filter(Boolean))].sort();
  const fingerprint = assistantRunFingerprint(input, scope, result);
  const prior = store.threads(user.id, runKind, contextId, capabilityId).find(item => item.fingerprint === fingerprint);
  if (prior && !currentAssistantUsage()?.measuredUsage()) return prior;
  const thread = {
    id: randomUUID(), kind: runKind, capabilityId, contextId, title, input, result,
    sourceIds: scope, fingerprint, updatedAt: new Date().toISOString(),
  };
  store.saveThread(user.id, thread);
  return thread;
}

function publicWorkbenchThread(thread, canReadReference, includeCommands = true) {
  let restricted = false;
  const messages = thread.messages.filter(turn => includeCommands || !turn.personalCommand || turn.businessMessage)
    .map(({ sourceIds, request, personalCommand, businessMessage, savedPreferenceId: _savedPreferenceId, ...message }) => {
    if (sourceIds?.some(id => !canReadReference(id))) {
      restricted = true;
      return { role: message.role, message: '这条答复引用的资料已变更权限。' };
    }
    // 混合办理只把业务正文和业务入口传给下一轮，历史回看仍展示完整回执。
    if (!includeCommands && businessMessage) return { ...message, message: businessMessage,
      links: message.links?.filter(link => link.route !== 'personal-memory') };
    return message;
  });
  return { id: thread.id, title: restricted ? '访问范围已变更的对话' : thread.title, contextId: thread.contextId, updatedAt: thread.updatedAt, messages };
}

export async function handleConversationHistory({
  route, method, user, store, params, readBody, chatWorkbench, readWorkbenchContext, readCurrentUser, referenceReader, offerMemory, saveMemory, forgetMemory,
  canReadSkillHistory = () => true,
}) {
  const match = /^\/api\/assistant\/history\/([a-f0-9-]+)$/u.exec(route);
  if (method === 'DELETE' && match) {
    if (!store.deleteThread(user.id, match[1])) fail(404, '找不到这段对话');
    return { status: 200, body: { deleted: true } };
  }
  if (method === 'GET' && route === '/api/assistant/run-history') {
    const contextId = params.get('contextId'), capabilityId = params.get('capabilityId');
    if (!contextId || !capabilityId) fail(400, '请从对应业务页面查看记录');
    if (capabilityId === 'governance.note' && user.role !== 'admin') fail(403, '请由治理负责人打开记录');
    const beforeAt = params.get('beforeAt'), beforeId = params.get('beforeId');
    if ((beforeAt || beforeId) && (!beforeId || !Number.isFinite(Date.parse(beforeAt)))) fail(400, '请重新读取助手历史');
    const records = store.records();
    const canReadReference = referenceReader(records);
    const page = store.threads(user.id, runKind, contextId, capabilityId, {
      limit: 31, before: beforeAt ? { id: beforeId, updatedAt: beforeAt } : undefined,
    });
    const threads = includeConversation(page.slice(0, 30), params.get('includeId'), id => {
      const thread = store.thread(user.id, id);
      return thread?.kind === runKind && thread.contextId === contextId && thread.capabilityId === capabilityId ? thread : null;
    })
      .filter(thread => thread.sourceIds.every(canReadReference)
        && canReadSkillHistory(user, { reuse: { skills: thread.result.skillLoads } }, records))
      .map(({ id, title, updatedAt, result, input: { text, history } }) => ({
        id, title, updatedAt, result, input: text,
        ...(Array.isArray(history) && result.answer && { previousTurns: [...history, { question: text, answer: result.answer }] }),
      }));
    const last = page[29];
    return { status: 200, body: { threads, nextCursor: page.length > 30 ? { id: last.id, updatedAt: last.updatedAt } : null } };
  }
  if (method === 'GET' && route === '/api/workbench/history') {
    const contextId = params.get('contextId');
    const beforeAt = params.get('beforeAt'), beforeId = params.get('beforeId');
    if ((beforeAt || beforeId) && (!beforeId || !Number.isFinite(Date.parse(beforeAt)))) fail(400, '请重新读取历史对话');
    const records = store.records();
    if (contextId) readWorkbenchContext(contextId, user, records);
    const canReadReference = referenceReader(records);
    const page = store.threads(user.id, workbenchKind, contextId ?? '', null, {
      limit: 31, before: beforeAt ? { id: beforeId, updatedAt: beforeAt } : undefined,
    });
    const last = page[29];
    const visible = page.slice(0, 30);
    const includeId = params.get('includeId');
    if (includeId && !beforeAt && !visible.some(thread => thread.id === includeId)) {
      const thread = store.thread(user.id, includeId);
      if (thread?.kind === workbenchKind && (thread.contextId ?? '') === (contextId ?? '')) visible.push(thread);
    }
    return { status: 200, body: { threads: visible.map(thread => publicWorkbenchThread(thread, canReadReference)),
      nextCursor: page.length > 30 ? { id: last.id, updatedAt: last.updatedAt } : null } };
  }
  if (method !== 'POST' || route !== '/api/workbench/chat') return null;
  const input = await readBody();
  if (input.contextId != null && typeof input.contextId !== 'string') fail(400, '请重新选择业务记录');
  const contextId = input.contextId || null;
  if (input.threadId != null && typeof input.threadId !== 'string') fail(400, '请重新选择对话');
  if (input.requestId != null && (typeof input.requestId !== 'string' || input.requestId.length > 100)) fail(400, '请重新发送这条问题');
  const requestId = input.requestId || randomUUID();
  const submit = () => {
    const actor = readCurrentUser();
    if (!actor || actor.id !== user.id) fail(401, '请重新登录');
    if (contextId) readWorkbenchContext(contextId, actor);
    return saveWorkbenchAnswer({ input, contextId, requestId, user: actor, store, chatWorkbench, referenceReader, offerMemory, saveMemory, forgetMemory });
  };
  let pending = pendingWorkbenchRequests.get(store);
  if (!pending) pendingWorkbenchRequests.set(store, pending = new Map());
  const key = JSON.stringify([user.id, contextId, input.threadId || requestId]);
  const operation = (pending.get(key) ?? Promise.resolve()).then(submit, submit);
  pending.set(key, operation);
  try {
    return await operation;
  } finally {
    if (pending.get(key) === operation) pending.delete(key);
  }
}

async function saveWorkbenchAnswer({ input, contextId, requestId, user, store, chatWorkbench, referenceReader, offerMemory, saveMemory, forgetMemory }) {
  const previous = input.threadId ? store.thread(user.id, input.threadId) : null;
  if (input.threadId && (previous?.kind !== workbenchKind || previous.contextId !== contextId)) fail(404, '找不到这段工作台对话');
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  let canReadReference = referenceReader();
  function replay(known) {
    if (!known) return null;
    const at = known.messages.findIndex(turn => turn.request === requestId);
    if (at < 0) return null;
    if (known.messages[at - 1].message !== message) fail(409, '问题已修改，请重新发送');
    const thread = publicWorkbenchThread(known, canReadReference);
    return { status: 200, body: { ...thread.messages[at], thread } };
  }
  const newConversationAttempt = () => store.workbenchThreadByRequest(user.id, contextId ?? '', requestId);
  const priorResponse = replay(previous || newConversationAttempt());
  if (priorResponse) return priorResponse;
  const previousSources = previous?.messages.filter(turn => !turn.personalCommand || turn.businessMessage).slice(-workbenchHistoryLimit)
    .flatMap(turn => turn.sourceIds?.every(canReadReference) ? turn.sourceIds : []) || [];
  const history = previous
    ? publicWorkbenchThread(previous, canReadReference, false).messages.slice(-workbenchHistoryLimit)
      .map(({ role, message: prior, reportSupplement, items, links }) => ({
        role, message: prior, reportSupplement, itemIds: items?.map(item => item.id), linkIds: links?.map(link => link.id),
      }))
    : input.history;
  const last = previous?.messages.at(-1);
  const lastVisible = last?.sourceIds?.every(canReadReference);
  const offered = lastVisible ? last.memorySuggestion : undefined;
  const savedId = lastVisible ? last.savedPreferenceId : undefined;
  let { historySourceIds = [], personalCommand, memoryDecision, ...answer } = await chatWorkbench({ ...input, history, requestId }, offered, previousSources, savedId);
  canReadReference = referenceReader();
  if (previousSources.some(id => !canReadReference(id))) fail(409, '对话依据的访问权限已更新，请重新提问');
  if (memoryDecision && previous && !store.thread(user.id, previous.id)) fail(404, '找不到这段工作台对话');
  let savedPreferenceId, businessMessage;
  if (memoryDecision?.action === 'save' || memoryDecision?.action === 'forget') {
    businessMessage = answer.message?.trim() || undefined;
    const receipt = memoryDecision.action === 'save' ? await saveMemory(memoryDecision.preference)
      : await forgetMemory(memoryDecision.id, memoryDecision.preference);
    savedPreferenceId = receipt.savedPreferenceId;
    answer = { ...answer, message: [answer.message, receipt.message].filter(Boolean).join('\n\n'), links: [...answer.links, ...receipt.links] };
    personalCommand = true;
  }
  const sourceIds = [...new Set([...historySourceIds, ...previousSources, ...(answer.itemIds || [])])];
  const updatedAt = new Date().toISOString();
  return store.transaction(() => {
    const current = previous ? store.thread(user.id, previous.id) : newConversationAttempt();
    const duplicate = replay(current);
    if (duplicate) return duplicate;
    if (previous && current?.messages.length !== previous.messages.length) fail(409, '这段对话有更新，请重新打开后再发送');
    const memorySuggestion = memoryDecision?.action === 'offer' ? offerMemory(memoryDecision.preference) : undefined;
    const thread = {
      id: previous?.id || randomUUID(), kind: workbenchKind, contextId, updatedAt,
      title: previous?.title || message.split(/\r?\n/u)[0].slice(0, 45),
      messages: [...(previous?.messages || []), { role: 'user', message, personalCommand },
        { ...answer, role: 'assistant', request: requestId, sourceIds, personalCommand, memorySuggestion, savedPreferenceId, businessMessage }],
    };
    store.saveThread(user.id, thread);
    return { status: 200, body: { ...answer, thread: publicWorkbenchThread(thread, canReadReference) } };
  });
}
