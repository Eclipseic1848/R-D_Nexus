import { createContext, useSyncExternalStore } from 'react';

export function workbenchDraftKey(contextId = '', threadId = '') {
  return JSON.stringify(['workbench', contextId, threadId]);
}

export function createConversationDrafts() {
  const values = new Map<string, string>();
  const listeners = new Set<() => void>();
  return {
    read: (key: string) => values.get(key) ?? '',
    write(key: string, text: string) {
      if ((values.get(key) ?? '') === text) return;
      if (text) values.set(key, text);
      else values.delete(key);
      listeners.forEach(notify => notify());
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

export type ConversationDrafts = ReturnType<typeof createConversationDrafts>;
export const ConversationDraftContext = createContext<ConversationDrafts | null>(null);

export function useConversationDraft(drafts: ConversationDrafts, key: string) {
  const value = useSyncExternalStore(drafts.subscribe, () => drafts.read(key));
  return [value, (text: string) => drafts.write(key, text)] as const;
}
