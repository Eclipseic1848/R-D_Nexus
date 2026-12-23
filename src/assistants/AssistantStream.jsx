import ComposerAction from './ComposerAction.tsx';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { streamApi } from '../api/api.js';
import AssistantReplyBody from './AssistantReplyBody.tsx';
import AssistantProcessTrace from './AssistantProcessTrace.tsx';
export { AssistantProcessTrace };

const idle = { running: false, status: '', text: '', trace: [] };
export const isAssistantStreamAbort = error => error?.name === 'AbortError';

export function useAssistantStream(scopeKey = '', finishOnLeave = false) {
  const [feedback, setView] = useState(idle);
  const current = useRef(null);

  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setView(idle);
  }, []);

  useLayoutEffect(() => {
    setView(idle);
    return () => {
      if (!finishOnLeave) current.current?.abort();
      current.current = null;
    };
  }, [scopeKey, finishOnLeave]);

  const stop = useCallback(() => {
    if (!current.current) return;
    current.current.abort();
    current.current = null;
    setView(view => ({ ...view, running: false, status: '已停止接收' }));
  }, []);

  const request = useCallback(async (path, body) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const update = next => { if (current.current === controller) setView(next); };
    setView({ ...idle, running: true, status: '正在处理…' });
    try {
      const result = await streamApi(path, body, {
        signal: controller.signal,
        onStatus: (message, at, stepId) => update(view => ({ ...view, status: message, trace: [...view.trace, { message, at, stepId }] })),
        onStep: step => update(view => {
          const index = view.trace.findIndex(item => item.stepId === step.stepId);
          const trace = index < 0 ? [...view.trace, step] : view.trace.map((item, i) => i === index ? step : item);
          return { ...view, status: step.message, trace };
        }),
        onDelta: delta => update(view => ({ ...view, status: view.trace.length ? view.status : '正在接收答复', text: view.text + delta })),
        onReset: withdrawDetails => update(view => {
          if (!withdrawDetails) return { ...view, text: '' };
          const trace = view.trace.filter(step => !step.details);
          return { ...view, text: '', trace, status: trace.at(-1)?.message || '正在复核资料的查看范围' };
        }),
      });
      controller.signal.throwIfAborted();
      update(idle);
      return result;
    } catch (error) {
      controller.signal.throwIfAborted();
      update(view => view.trace.length || view.text ? {
        ...view, running: false, status: error.code === 'assistant-stream-interrupted' ? '答复未接收完整' : '本次处理未完成',
      } : idle);
      throw error;
    } finally {
      if (current.current === controller) current.current = null;
    }
  }, []);
  return { ...feedback, request, stop, cancel };
}

export function AssistantStreamFeedback({ stream, inComposer = false }) {
  const panel = useRef(null);
  useLayoutEffect(() => {
    if (!stream.running) return;
    const log = panel.current?.closest('[role="log"], .aw-messages');
    if (!log) return;
    const nearEnd = () => log.scrollHeight - log.clientHeight - log.scrollTop <= 56;
    let follow = nearEnd();
    const onScroll = () => { follow = nearEnd(); };
    const observer = new ResizeObserver(() => {
      if (follow && !panel.current?.querySelector('details[open]')) log.scrollTop = log.scrollHeight;
    });
    observer.observe(panel.current);
    log.addEventListener('scroll', onScroll, { passive: true });
    return () => { observer.disconnect(); log.removeEventListener('scroll', onScroll); };
  }, [stream.running]);
  if (!stream.status) return null;
  return <div ref={panel} className="assistant-stream-feedback">
    <div className="assistant-stream-line">
      <AssistantProcessTrace trace={stream.trace} status={stream.status} running={stream.running} />
      {stream.running && !inComposer && <ComposerAction stream={stream} />}
    </div>
    {stream.text && <div className="assistant-stream-text" aria-live="off"><AssistantReplyBody text={stream.text} /></div>}
  </div>;
}
