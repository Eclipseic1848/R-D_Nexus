// 只调节已收到的正文。处理步骤、引用和最终业务数据始终由原请求负责。
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const maxPaintGap = 250;

export function createReplyPacer() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let received = '', shown = '';
  let frame = 0, last = 0, deadline = 0;
  let finishTimer: ReturnType<typeof setTimeout> | undefined;
  let finish: (() => void) | undefined;
  let listener: (() => void) | undefined;

  function display(text: string) {
    if (shown === text) return;
    shown = text;
    listener?.();
  }

  function clearFrame() {
    cancelAnimationFrame(frame);
    clearTimeout(finishTimer);
    finishTimer = undefined;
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

  // 窗口被遮挡时浏览器可能暂停绘制，却没有及时通知页面隐藏。
  // 只在收到终稿后检查进度，正常绘制仍按原节奏继续，停帧时直接交付全文。
  function finishPreview() {
    const ready = performance.now();
    function checkProgress() {
      const next = Math.min(deadline, Math.max(ready, last) + maxPaintGap);
      const wait = next - performance.now();
      if (wait <= 0 || document.hidden || reduced.matches) flush();
      else finishTimer = setTimeout(checkProgress, wait);
    }
    return new Promise<void>(resolve => {
      finish = resolve;
      checkProgress();
    });
  }

  function paint(now: number) {
    // 同包收到几百字和终稿时仍从单字起步。按剩余时间加速，避免长文拖尾。
    const elapsed = last ? now - last : 16;
    if (elapsed >= 14 || now >= deadline) {
      const pending = received.slice(shown.length);
      const count = shown.length < 12 && now < deadline ? 1
        : Math.max(1, Math.round(pending.length * elapsed / Math.max(elapsed, deadline - now + elapsed)));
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
    deadline = Math.min(now + 4800, Math.max(now, deadline) + delta.length * 18);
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
      // 核准正文可能重写预览。撤回有差异的部分，再从保留的完整字素继续。
      if (text !== undefined && !text.startsWith(received)) {
        let keep = 0;
        for (const { segment, index } of graphemes.segment(text)) {
          if (!shown.startsWith(segment, index)) break;
          keep += segment.length;
        }
        clearFrame();
        received = text.slice(0, keep);
        display(received);
      }
      if (text !== undefined) push(text.slice(received.length));
      if (frame) return finishPreview();
    },
  };
}
