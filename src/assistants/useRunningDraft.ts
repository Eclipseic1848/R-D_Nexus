import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { ConversationDraftContext } from '../conversations/conversation-drafts.ts';

type Turn = {
  applied: string[];
  pending: string[];
  canGuide: boolean;
  succeeded?: boolean;
  left?: boolean;
  keepDraft?: () => void;
  guide: (text: string) => boolean;
};

export type ComposerStream = {
  running: boolean;
  scopeKey: string;
  finishing?: boolean;
  turn?: Turn;
  action: { current: HTMLButtonElement | null };
  finishPreview: () => boolean;
};

// 本轮文本仍归原表单管理（含附件和失败重试）。运行中的补充稿单独保留到会话落定。
export function useRunningDraft(stream: ComposerStream, editor: string, value: string, blocked: boolean, accept: (text: string) => void) {
  const drafts = useContext(ConversationDraftContext);
  const key = JSON.stringify(['running', editor, stream.scopeKey]);
  const [draft, edit] = useState('');
  const [queue, setQueue] = useState<string[]>([]);
  const last = useRef<Turn | null>(null);
  const dispatch = useRef<string | null>(null);
  const turn = stream.running && !stream.turn?.left ? stream.turn : undefined;
  const canGuide = !!turn?.canGuide && !stream.finishing;

  function submit(enqueue: boolean) {
    const text = draft.trim();
    if (!text || !turn) return;
    if (enqueue || !canGuide || !turn.guide(text)) {
      setQueue(items => [...items, text]);
      if (!enqueue) stream.finishPreview();
    }
    edit('');
  }

  useLayoutEffect(() => {
    if (turn) {
      last.current = turn;
      dispatch.current = null;
      // 离开页面时把待发内容还原为草稿，在原会话重新打开后由用户决定是否发送。
      turn.keepDraft = () => {
        const text = [...turn.applied, ...turn.pending, ...queue, draft].filter(Boolean).join('\n\n');
        if (text) drafts?.write(key, text);
      };
      return;
    }
    const previous = last.current;
    if (previous?.left) {
      last.current = null;
      setQueue([]);
      edit('');
      return;
    }
    if (blocked) return;
    if (previous) {
      last.current = null;
      // 结果先于引导抵达时，补充要求接在已保存的这轮后面，不重交原始资料。
      const messages = [...previous.pending, ...queue];
      if (previous.succeeded && messages.length) {
        const [first, ...rest] = messages;
        dispatch.current = first;
        setQueue(rest);
        accept(first);
      } else {
        const remaining = previous.succeeded ? draft
          : [value, ...previous.applied, ...messages, draft].filter(Boolean).join('\n\n');
        if (remaining && remaining !== value) accept(remaining);
        setQueue([]);
        edit('');
      }
      return;
    }
    const saved = drafts?.read(key);
    if (drafts && saved && dispatch.current === null) {
      drafts.write(key, '');
      accept([value, saved].filter(Boolean).join('\n\n'));
    } else if (dispatch.current !== null && value === dispatch.current) {
      dispatch.current = null;
      // 仅走对话按钮，复用原来的校验和会话参数，绝不触发表单里的保存/审批。
      const button = stream.action.current;
      if (button && !button.matches(':disabled')) button.click();
      else {
        accept([value, ...queue, draft].filter(Boolean).join('\n\n'));
        setQueue([]);
        edit('');
      }
    }
  }, [turn, blocked, value, queue, accept, draft, stream.action, drafts, key]);

  function withdraw(index: number) {
    edit([queue[index], draft].filter(Boolean).join('\n'));
    setQueue(items => items.filter((_, i) => i !== index));
  }
  return { draft, edit, queue, canGuide, submit, withdraw };
}
