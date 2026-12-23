import { GripVertical } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

export default function AnalysisDivider({ userId }: { userId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const key = 'rd-nexus:analysis-split:' + userId;
  const [width, setWidth] = useState({ min: 0, max: 0, now: 0 });

  useLayoutEffect(() => {
    const handle = ref.current!;
    const workspace = handle.parentElement!;
    const chat = workspace.querySelector<HTMLElement>('.rna-conversation')!;
    try {
      const saved = Number(localStorage.getItem(key));
      if (saved > 0 && saved < 100) workspace.style.setProperty('--review-width', saved + '%');
    } catch { /* 无法使用本地存储时仅调整本页 */ }
    const observer = new ResizeObserver(() => {
      if (!handle.offsetWidth) return;
      const styles = getComputedStyle(workspace);
      const min = parseFloat(styles.getPropertyValue('--chat-min'));
      const rightMin = parseFloat(styles.getPropertyValue('--review-min'));
      const review = workspace.querySelector<HTMLElement>('.rna-assessment')!;
      setWidth({ min, max: chat.offsetWidth + review.offsetWidth - rightMin, now: chat.offsetWidth });
    });
    observer.observe(workspace);
    observer.observe(chat);
    observer.observe(handle);
    return () => observer.disconnect();
  }, [key]);

  function resize(x?: number) {
    const handle = ref.current!;
    const workspace = handle.parentElement!;
    const rect = workspace.getBoundingClientRect();
    if (x == null) {
      workspace.style.removeProperty('--review-width');
      return;
    }
    // 由网格统一限制两栏的最小宽度。保存实际宽度，避免越界拖动影响下次打开。
    const pixels = Math.max(0, rect.right - x - handle.offsetWidth / 2);
    workspace.style.setProperty('--review-width', (100 * pixels / rect.width) + '%');
  }

  function save() {
    const workspace = ref.current!.parentElement!;
    const review = workspace.querySelector<HTMLElement>('.rna-assessment')!;
    try {
      if (workspace.style.getPropertyValue('--review-width') && ref.current!.offsetWidth) {
        const percent = 100 * review.getBoundingClientRect().width / workspace.getBoundingClientRect().width;
        workspace.style.setProperty('--review-width', percent + '%');
        localStorage.setItem(key, String(percent));
      } else localStorage.removeItem(key);
    } catch { /* 调整在当前页面仍然生效 */ }
  }

  return <div ref={ref} role="separator" tabIndex={0} className="rna-divider"
    aria-label="调整对话与评估宽度" aria-orientation="vertical" aria-controls="rna-chat"
    aria-valuemin={width.min} aria-valuemax={width.max} aria-valuenow={width.now} aria-valuetext={'对话宽度 ' + width.now + ' 像素'}
    title="左右拖动或按方向键调整宽度，双击恢复默认"
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      const handle = event.currentTarget;
      drag.current = event.clientX - handle.getBoundingClientRect().left - handle.offsetWidth / 2;
      handle.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      if (drag.current !== null && event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientX - drag.current);
    }}
    onLostPointerCapture={() => { drag.current = null; save(); }}
    onDoubleClick={() => { resize(); save(); }}
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const step = event.shiftKey ? 64 : 16;
      if (event.key === 'Enter') resize();
      else if (event.key === 'Home' || event.key === 'End') resize(event.key === 'Home' ? 0 : window.innerWidth);
      else resize(center + (event.key === 'ArrowLeft' ? -step : step));
      save();
    }}>
    <GripVertical size={16} aria-hidden="true" />
  </div>;
}
