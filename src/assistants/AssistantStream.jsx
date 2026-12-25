import ComposerAction from './ComposerAction.tsx';
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { streamApi } from '../api/api.js';
import { createReplyPacer } from './reply-pacing.ts';
import AssistantReplyBody from './AssistantReplyBody.tsx';
import AssistantProcessTrace from './AssistantProcessTrace.tsx';
export { AssistantProcessTrace };

const idle = { running: false, status: '', output: null, trace: [] };
export const isAssistantStreamAbort = error => error?.name === 'AbortError';

// 规则答复和部分助手只在终态返回正文。只取本轮可见答复，不遍历历史或业务卡片。
function finalText(result) {
  const reply = result?.thread?.messages?.at(-1);
  const text = reply?.role === 'assistant' ? reply.content ?? reply.message
    : result?.turns?.at(-1)?.answer ?? result?.revision?.answer ?? result?.answer ?? result?.description ?? result?.note;
  return typeof text === 'string' ? text : undefined;
}

export function useAssistantStream(scopeKey = '', finishOnLeave = false) {
  const [feedback, setView] = useState(idle);
  const current = useRef(null);

  const cancel = useCallback(() => {
    current.current?.controller.abort();
    current.current = null;
    setView(idle);
  }, []);

  useLayoutEffect(() => {
    setView(idle);
    return () => {
      if (finishOnLeave) current.current?.output.dispose();
      else current.current?.controller.abort();
      current.current = null;
    };
  }, [scopeKey, finishOnLeave]);

  // 立即追问时跳过收尾动效。正在接收的答复仍只由用户点停止中断。
  const finishPreview = useCallback(() => {
    const output = current.current?.output;
    if (!output?.finishing) return false;
    output.flush();
    return true;
  }, []);

  const stop = useCallback(() => {
    if (!current.current || finishPreview()) return;
    current.current.controller.abort();
    current.current = null;
    setView(view => ({ ...view, running: false, status: '已停止接收' }));
  }, [finishPreview]);

  const request = useCallback(async (path, body) => {
    current.current?.controller.abort();
    const controller = new AbortController();
    const output = createReplyPacer();
    controller.signal.addEventListener('abort', output.dispose, { once: true });
    const turn = { controller, output };
    current.current = turn;
    const update = next => { if (current.current === turn) setView(next); };
    setView({ ...idle, output, running: true, status: '正在处理…' });
    try {
      const result = await streamApi(path, body, {
        signal: controller.signal,
        onStatus: (message, at, stepId) => update(view => ({ ...view, status: message, trace: [...view.trace, { message, at, stepId }] })),
        onStep: step => update(view => {
          const index = view.trace.findIndex(item => item.stepId === step.stepId);
          const trace = index < 0 ? [...view.trace, step] : view.trace.map((item, i) => i === index ? step : item);
          return { ...view, status: step.message, trace };
        }),
        onDelta: delta => {
          if (current.current !== turn) return;
          output.push(delta);
          update(view => view.trace.length || view.status === '正在接收答复' ? view : { ...view, status: '正在接收答复' });
        },
        onReset: withdrawDetails => {
          output.reset();
          if (withdrawDetails) update(view => {
            const trace = view.trace.filter(step => !step.details);
            return { ...view, trace, status: trace.at(-1)?.message || '正在复核资料的查看范围' };
          });
        },
      });
      if (current.current === turn) await output.complete(finalText(result));
      controller.signal.throwIfAborted();
      update(idle);
      return result;
    } catch (error) {
      controller.signal.throwIfAborted();
      if (error.code === 'assistant-stream-interrupted') output.flush();
      update(view => view.trace.length || output.read() ? {
        ...view, running: false, status: error.code === 'assistant-stream-interrupted' ? '答复未接收完整' : '本次处理未完成',
      } : idle);
      throw error;
    } finally {
      output.dispose();
      if (current.current === turn) current.current = null;
    }
  }, []);
  return { ...feedback, request, stop, cancel, finishPreview };
}

function StreamingBody({ output, running }) {
  // 正文单独刷新，避免逐字更新时连带重绘整个业务页面和处理记录。
  const text = useSyncExternalStore(output.subscribe, output.read);
  return text ? <div className="assistant-stream-text" aria-live="off" data-writing={running}>
    <AssistantReplyBody text={text} streaming={running} />
  </div> : null;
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
    {stream.output && <StreamingBody output={stream.output} running={stream.running} />}
  </div>;
}
