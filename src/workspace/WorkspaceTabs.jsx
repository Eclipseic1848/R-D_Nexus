// @ts-check
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import './workspace-tabs.css';

/**
 * @param {{
 *   className?: string, label: string, tabs: { id: string, label: string, count?: number }[],
 *   active: string, select: (id: string) => void, children: import('react').ReactNode
 * }} props
 */
export function WorkspaceTabs({ className, label, tabs, active, select, children }) {
  const prefix = useId();
  const [focused, setFocused] = useState('');
  const strip = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [overflow, setOverflow] = useState(false);
  const [edges, setEdges] = useState({ start: true, end: false });

  useLayoutEffect(() => {
    const list = strip.current;
    const bar = list?.parentElement;
    if (!list || !bar) return;
    function updateEdges() {
      if (!list) return;
      const start = list.scrollLeft <= 1;
      const end = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
      setEdges(prev => prev.start === start && prev.end === end ? prev : { start, end });
    }
    const fit = () => {
      // 按整行可用宽度判断，避免箭头自身挤占空间后无法消失。
      setOverflow(list.scrollWidth > bar.clientWidth + 1);
      const tab = list.querySelector(':focus') || list.querySelector('[aria-selected="true"]');
      if (tab) {
        const outer = list.getBoundingClientRect(), inner = tab.getBoundingClientRect();
        if (inner.left < outer.left) list.scrollLeft += inner.left - outer.left;
        else if (inner.right > outer.right) list.scrollLeft += inner.right - outer.right;
      }
      updateEdges();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(list);
    for (const tab of list.children) observer.observe(tab);
    list.addEventListener('scroll', updateEdges);
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', updateEdges);
    };
  }, [active, overflow, tabs.length]);

  /** @param {number} direction */
  function scroll(direction) {
    const list = strip.current;
    if (list) list.scrollLeft += direction * Math.max(80, list.clientWidth - 80);
  }
  /** @param {string} part @param {string} id */
  const idFor = (part, id) => prefix + '-' + part + '-' + id;
  /** @param {import('react').KeyboardEvent<HTMLButtonElement>} event @param {number} index */
  function moveFocus(event, index) {
    let next;
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    document.getElementById(idFor('tab', tabs[next].id))?.focus();
  }
  return <>
    <div className="workspace-tab-bar">
      {overflow && <button type="button" className="tab-scroll" aria-label={`向左滚动${label}`}
        disabled={edges.start} onClick={() => scroll(-1)}><ChevronLeft size={16} aria-hidden /></button>}
      <div ref={strip} className={className} role="tablist" aria-label={label}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(''); }}>
        {tabs.map(({ id, label: text, count }, index) => <button type="button" role="tab" key={id}
          id={idFor('tab', id)} aria-selected={active === id} aria-controls={idFor('panel', id)}
          className={active === id ? 'selected' : ''} tabIndex={(focused || active) === id ? 0 : -1}
          onFocus={() => setFocused(id)} onKeyDown={event => moveFocus(event, index)} onClick={() => select(id)}>
          {text}{count !== undefined && <span>{count}</span>}
        </button>)}
      </div>
      {overflow && <button type="button" className="tab-scroll" aria-label={`向右滚动${label}`}
        disabled={edges.end} onClick={() => scroll(1)}><ChevronRight size={16} aria-hidden /></button>}
    </div>
    {tabs.map(({ id }) => <div className="tab-panel" key={id} role="tabpanel" id={idFor('panel', id)}
      aria-labelledby={idFor('tab', id)} tabIndex={active === id ? 0 : undefined} hidden={active !== id}>
      {active === id && children}
    </div>)}
  </>;
}
