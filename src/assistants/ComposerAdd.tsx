import { useEffect, useId, useRef, useState } from 'react';
import { Ban, Paperclip, Plus, Search, Sparkles } from 'lucide-react';
import './composer-add.css';

type Props = {
  disabled: boolean; upload?: () => void; browse?: () => void;
  choice: string; setChoice: (value: string) => void;
};

export function ComposerAdd({ disabled, upload, browse, choice, setChoice }: Props) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const menu = panel.current;
    if (!menu) return;
    const position = () => {
      if (!menu.matches(':popover-open') || !anchor.current) return;
      const box = anchor.current.getBoundingClientRect();
      const top = box.top - 6 - menu.offsetHeight;
      menu.style.left = Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = Math.max(8, top >= 8 ? top : Math.min(box.bottom + 6, window.innerHeight - menu.offsetHeight - 8)) + 'px';
    };
    const toggle = () => {
      const visible = menu.matches(':popover-open');
      setOpen(visible);
      if (visible) {
        position();
        menu.querySelector('button')?.focus({ preventScroll:true });
      }
    };
    if (disabled) menu.hidePopover();
    menu.addEventListener('toggle', toggle);
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      menu.removeEventListener('toggle', toggle);
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
    };
  }, [disabled, !!browse]);
  function choose(run: () => void) {
    panel.current?.hidePopover();
    anchor.current?.focus({ preventScroll:true });
    run();
  }
  const label = browse ? (upload ? '添加资料或选择办理方法' : '选择办理方法') : '上传资料';
  return <>
    <button type="button" className="composer-attach" aria-label={label} title={label} disabled={disabled}
      ref={anchor} aria-expanded={browse ? open : undefined} aria-controls={browse ? id : undefined}
      popoverTarget={browse ? id : undefined} onClick={browse ? undefined : upload}>
      <Plus size={21} aria-hidden="true" />
    </button>
    {browse && <div className="composer-options" id={id} popover="auto" role="group" aria-label="添加" ref={panel}
      onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget!==anchor.current) panel.current?.hidePopover(); }}
      onKeyDown={e => {
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
        if (e.key==='ArrowDown' || e.key==='ArrowUp') {
          e.preventDefault();
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(index + (e.key==='ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
        }
      }}>
      {upload && <button type="button" onClick={()=>choose(upload)}><Paperclip size={17} />上传资料</button>}
      <button type="button" onClick={()=>choose(browse)}><Search size={17} />找适用技能</button>
      {choice && <button type="button" onClick={()=>choose(()=>setChoice(''))}><Sparkles size={17} />恢复自动选用</button>}
      {choice!=='none' && <button type="button" onClick={()=>choose(()=>setChoice('none'))}><Ban size={17} />本轮不用技能</button>}
    </div>}
  </>;
}
