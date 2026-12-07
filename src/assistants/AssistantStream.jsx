import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { streamApi } from '../api/api.js';
import AssistantReplyBody from './AssistantReplyBody.tsx';
import './assistant-stream.css';

const idle = { running: false, status: '', text: '' };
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
    setView({ running: true, status: '正在发送…', text: '' });
    try {
      const result = await streamApi(path, body, {
        signal: controller.signal,
        onStatus: status => update(view => ({ ...view, status })),
        onDelta: delta => update(view => ({ ...view, status: view.text ? view.status : '正在生成答复', text: view.text + delta })),
        onReset: () => update(view => ({ ...view, text: '' })),
      });
      controller.signal.throwIfAborted();
      update(idle);
      return result;
    } catch (error) {
      controller.signal.throwIfAborted();
      update(view => error.code === 'assistant-stream-interrupted' && view.text
        ? { ...view, running: false, status: '答复未接收完整' } : idle);
      throw error;
    } finally {
      if (current.current === controller) current.current = null;
    }
  }, []);
  return { ...feedback, request, stop, cancel };
}

export function AssistantStreamFeedback({ stream }) {
  const panel = useRef(null);
  useLayoutEffect(() => {
    if (!stream.running) return;
    const log = panel.current?.closest('[role="log"], .aw-messages');
    if (!log) return;
    const nearEnd = () => log.scrollHeight - log.clientHeight - log.scrollTop <= 56;
    let follow = nearEnd();
    const onScroll = () => { follow = nearEnd(); };
    const observer = new ResizeObserver(() => { if (follow) log.scrollTop = log.scrollHeight; });
    observer.observe(panel.current);
    log.addEventListener('scroll', onScroll, { passive: true });
    return () => { observer.disconnect(); log.removeEventListener('scroll', onScroll); };
  }, [stream.running]);
  if (!stream.status) return null;
  return <div ref={panel} className="assistant-stream-feedback">
    <div className="assistant-stream-line">
      <span role="status" aria-atomic="true">
        <span className={stream.running ? 'assistant-stream-dot is-active' : 'assistant-stream-dot'} aria-hidden="true" />
        {stream.status}
      </span>
      {stream.running && <button type="button" onClick={stream.stop}>停止接收</button>}
    </div>
    {stream.text && <div className="assistant-stream-text" aria-live="off"><AssistantReplyBody text={stream.text} /></div>}
  </div>;
}
