// @ts-check
import { useId, useState } from 'react';

/**
 * @param {{
 *   className?: string, label: string, tabs: { id: string, label: string, count?: number }[],
 *   active: string, select: (id: string) => void, children: import('react').ReactNode
 * }} props
 */
export function WorkspaceTabs({ className, label, tabs, active, select, children }) {
  const prefix = useId();
  const [focused, setFocused] = useState('');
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
    <div className={className} role="tablist" aria-label={label}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(''); }}>
      {tabs.map(({ id, label: text, count }, index) => <button type="button" role="tab" key={id}
        id={idFor('tab', id)} aria-selected={active === id} aria-controls={idFor('panel', id)}
        className={active === id ? 'selected' : ''} tabIndex={(focused || active) === id ? 0 : -1}
        onFocus={() => setFocused(id)} onKeyDown={event => moveFocus(event, index)} onClick={() => select(id)}>
        {text}{count !== undefined && <span>{count}</span>}
      </button>)}
    </div>
    {tabs.map(({ id }) => <div className="tab-panel" key={id} role="tabpanel" id={idFor('panel', id)}
      aria-labelledby={idFor('tab', id)} tabIndex={active === id ? 0 : undefined} hidden={active !== id}>
      {active === id && children}
    </div>)}
  </>;
}
