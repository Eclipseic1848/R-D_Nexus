import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { TourClose } from './progress.ts';
import type { TourStep } from './types.ts';
import './tour-overlay.css';

export function getTourTarget(selector: string): HTMLElement | undefined {
  const activeDialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog:modal:not(.tour-overlay)')).at(-1);
  const scope = activeDialog ?? document;
  const targets = Array.from(scope.querySelectorAll<HTMLElement>(selector));
  if (activeDialog?.matches(selector)) targets.unshift(activeDialog);
  return targets.find(element => !element.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], .tour-overlay')
    && !element.matches(':disabled') && (element.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) ?? getComputedStyle(element).visibility === 'visible')
    && element.offsetWidth > 0 && element.offsetHeight > 0);
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

function positionGuide(dialog: HTMLDialogElement, ring: HTMLElement, card: HTMLElement, target: HTMLElement) {
  const width = dialog.clientWidth, height = dialog.clientHeight;
  const rect = target.getBoundingClientRect();
  let { top, left, bottom, right } = rect;
  // 横向表格和独立滚动栏会裁切子元素，高亮只覆盖实际可见部分。
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    const css = getComputedStyle(parent);
    if (css.overflowX === 'visible' && css.overflowY === 'visible') continue;
    const bounds = parent.getBoundingClientRect();
    if (css.overflowX !== 'visible') { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
    if (css.overflowY !== 'visible') { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
  }
  left = clamp(left - 4, 0, width);
  top = clamp(top - 4, 0, height);
  right = clamp(right + 4, left, width);
  bottom = clamp(bottom + 4, top, height);
  Object.assign(ring.style, { left: left + 'px', top: top + 'px', width: right - left + 'px', height: bottom - top + 'px' });

  const gap = 12, w = card.offsetWidth, h = card.offsetHeight;
  let x = left, y = bottom + gap;
  if (y + h + gap > height) {
    if (top >= h + 2 * gap) y = top - h - gap;
    else if (width - right >= w + 2 * gap) { x = right + gap; y = top; }
    else if (left >= w + 2 * gap) { x = left - w - gap; y = top; }
    else y = bottom < height / 2 ? bottom + gap : height - h - gap;
  }
  card.style.left = clamp(x, gap, width - w - gap) + 'px';
  card.style.top = clamp(y, gap, height - h - gap) + 'px';
}

export default function TourOverlay({ steps, onClose }: {
  steps: TourStep[];
  onClose: (reason: TourClose) => void;
}) {
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const titleId = useId(), bodyId = useId();
  const step = steps[index];
  const last = index === steps.length - 1;

  useLayoutEffect(() => {
    const layer = dialog.current!;
    const previousFocus = document.activeElement;
    layer.showModal();
    next.current?.focus({ preventScroll: true });
    return () => {
      layer.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    const target = step && getTourTarget(step.target);
    if (!target) {
      if (index + 1 < steps.length) setIndex(index + 1);
      else onClose('dismiss');
      return;
    }
    const layer = dialog.current!, focusRing = ring.current!, panel = card.current!;
    if (!layer.contains(document.activeElement) || document.activeElement?.matches(':disabled')) {
      next.current?.focus({ preventScroll: true });
    }
    target.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
    let frame = 0;
    const measure = () => {
      if (!target.isConnected || getTourTarget(step.target) !== target) { onClose('dismiss'); return; }
      positionGuide(layer, focusRing, panel, target);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const size = new ResizeObserver(schedule);
    [target, panel, layer].forEach(element => size.observe(element));
    const tree = new MutationObserver(changes => {
      if (changes.some(change => !layer.contains(change.target))) schedule();
    });
    tree.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['hidden', 'disabled', 'class', 'open', 'inert', 'aria-hidden', 'aria-disabled'] });
    document.addEventListener('scroll', schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      tree.disconnect();
      document.removeEventListener('scroll', schedule, true);
    };
  }, [step, steps.length, index, onClose]);

  function keyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      setIndex(clamp(index + (event.key === 'ArrowLeft' ? -1 : 1), 0, steps.length - 1));
    } else if (event.key === 'Tab') {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const edge = event.shiftKey ? buttons[0] : buttons.at(-1);
      if (document.activeElement === edge) {
        event.preventDefault();
        (event.shiftKey ? buttons.at(-1) : buttons[0])?.focus();
      }
    }
  }

  return <dialog ref={dialog} className="tour-overlay" data-onboarding-overlay="" aria-labelledby={titleId} aria-describedby={bodyId}
    onKeyDown={keyDown} onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose('dismiss'); }}>
    <div className="tour-highlight" ref={ring} aria-hidden="true" />
    <div className="tour-note" ref={card}>
      <div className="tour-page-number">新手教程 · {index + 1} / {steps.length}</div>
      <div aria-live="polite" aria-atomic="true">
        <h2 id={titleId}>{step?.title}</h2>
        <p id={bodyId}>{step?.body}</p>
      </div>
      <div className="tour-controls">
        <button type="button" className="text-button" onClick={() => onClose('skip')}>跳过</button>
        <button type="button" className="button" disabled={index === 0} onClick={() => setIndex(index - 1)}>上一步</button>
        <button type="button" className="primary" ref={next}
          onClick={() => last ? onClose('complete') : setIndex(index + 1)}>{last ? '完成' : '下一步'}</button>
      </div>
      <button type="button" className="tour-skip-all" onClick={() => onClose('skip-all')}>跳过全部引导</button>
    </div>
  </dialog>;
}
