import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { assistantPurposes } from './assistant-purpose.js';
import './assistant-purpose.css';

const triggerOf = element => element instanceof Element ? element.closest('[data-assistant-purpose]') : null;

export function AssistantPurposeLayer() {
  const [anchor, setAnchor] = useState(null);
  const bubble = useRef(null);
  const purpose = anchor?.dataset.assistantPurpose;

  useEffect(() => {
    let hovered = null;
    let focused = null;
    let timer;
    function show(target, delay = 0) {
      clearTimeout(timer);
      if (delay) timer = setTimeout(() => setAnchor(target), delay);
      else setAnchor(target);
    }
    function dismiss() {
      hovered = focused = null;
      show(null);
    }
    function over(event) {
      if (event.pointerType === 'touch') return;
      if (bubble.current?.contains(event.target)) {
        clearTimeout(timer);
        return;
      }
      const target = triggerOf(event.target);
      if (target && target !== triggerOf(event.relatedTarget)) {
        hovered = target;
        show(target, 160);
      }
    }
    function out(event) {
      if (event.pointerType === 'touch' || (event.relatedTarget instanceof Node && bubble.current?.contains(event.relatedTarget))) return;
      if ((triggerOf(event.target) || bubble.current?.contains(event.target)) && !triggerOf(event.relatedTarget)) {
        hovered = null;
        show(focused, 150);
      }
    }
    function focus(event) {
      focused = triggerOf(event.target);
      if (focused?.matches(':focus-visible')) show(focused);
      else focused = null;
    }
    function blur() {
      if (focused) {
        focused = null;
        show(hovered);
      }
    }
    function dismissOnEscape(event) {
      if (event.key === 'Escape' && bubble.current) {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    }
    const events = { pointerover: over, pointerout: out, focusin: focus, focusout: blur, keydown: dismissOnEscape, click: dismiss };
    for (const [name, handler] of Object.entries(events)) document.addEventListener(name, handler, true);
    window.addEventListener('hashchange', dismiss);
    return () => {
      clearTimeout(timer);
      for (const [name, handler] of Object.entries(events)) document.removeEventListener(name, handler, true);
      window.removeEventListener('hashchange', dismiss);
    };
  }, []);

  useLayoutEffect(() => {
    const tip = bubble.current;
    if (!tip || !anchor) return;
    function position() {
      const rect = anchor.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      if (!anchor.isConnected || rect.bottom <= 0 || rect.top >= height || rect.right <= 0 || rect.left >= width) {
        setAnchor(null);
        return;
      }
      const gap = 6, margin = 8;
      const left = rect.left + (rect.width - tip.offsetWidth) / 2;
      const above = rect.top - tip.offsetHeight - gap;
      const top = rect.bottom + gap + tip.offsetHeight > height - margin ? above : rect.bottom + gap;
      tip.style.left = Math.max(margin, Math.min(left, width - tip.offsetWidth - margin)) + 'px';
      tip.style.top = Math.max(margin, Math.min(top, height - tip.offsetHeight - margin)) + 'px';
    }
    position();
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
    };
  }, [anchor]);

  return <>
    <div hidden>{Object.entries(assistantPurposes).map(([key, description]) =>
      key !== purpose && <span key={key} id={'assistant-purpose-' + key}>{description}</span>)}</div>
    {purpose && createPortal(<div ref={bubble} id={'assistant-purpose-' + purpose} role="tooltip" className="assistant-purpose-tip">
      {assistantPurposes[purpose]}
    </div>, anchor.closest('dialog[open]') || document.body)}
  </>;
}
