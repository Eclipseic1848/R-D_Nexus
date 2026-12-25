// 只调节已收到的正文。处理步骤、引用和最终业务数据始终由原请求负责。
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

export function createReplyPacer() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let received = '', shown = '';
  let frame = 0, last = 0, deadline = 0;
  let finish: (() => void) | undefined;
  let listener: (() => void) | undefined;

  function display(text: string) {
    if (shown === text) return;
    shown = text;
    listener?.();
  }

  function clearFrame() {
    cancelAnimationFrame(frame);
    frame = last = deadline = 0;
    document.removeEventListener('visibilitychange', checkMotion);
    reduced.removeEventListener('change', checkMotion);
    finish?.();
    finish = undefined;
  }

  function flush() {
    clearFrame();
    display(received);
  }

  function checkMotion() {
    if (document.hidden || reduced.matches) flush();
  }

  function paint(now: number) {
    // 按时间推进，短句约每 24ms 一字。积压时加快，终稿到达后最多用 450ms 收尾。
    const elapsed = last ? now - last : 24;
    if (elapsed >= 20 || now >= deadline) {
      const pending = received.slice(shown.length);
      const count = Math.ceil(pending.length * elapsed / Math.max(elapsed, deadline - now + elapsed));
      // 分界处保留完整的组合字和表情符号。
      const end = graphemes.segment(pending).containing(count - 1);
      if (end) display(received.slice(0, shown.length + end.index + end.segment.length));
      last = now;
    }
    if (shown === received) clearFrame();
    else frame = requestAnimationFrame(paint);
  }

  function push(delta: string) {
    if (!delta) return;
    received += delta;
    if (document.hidden || reduced.matches) return flush();
    const now = performance.now();
    deadline = Math.min(now + 950, Math.max(now, deadline) + delta.length * 24);
    if (frame) return;
    document.addEventListener('visibilitychange', checkMotion);
    reduced.addEventListener('change', checkMotion);
    frame = requestAnimationFrame(paint);
  }

  return {
    read: () => shown,
    subscribe(notify: () => void) {
      listener = notify;
      return () => { listener = undefined; };
    },
    push,
    flush,
    get finishing() { return !!finish; },
    reset() {
      clearFrame();
      received = '';
      display('');
    },
    dispose: clearFrame,
    complete(text?: string) {
      // 最终核准的内容可能删改预览。此时直接交给正式消息，不能继续输出旧片段。
      if (text && !text.startsWith(shown)) return;
      if (text && !text.startsWith(received)) received = shown;
      if (text) push(text.slice(received.length));
      if (!frame) return;
      deadline = Math.min(deadline, performance.now() + 450);
      return new Promise<void>(resolve => { finish = resolve; });
    },
  };
}
