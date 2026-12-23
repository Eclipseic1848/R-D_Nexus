import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import './detail-dialog.css';

type Props = { title: string; label?: string; children: ReactNode };

export function DetailDialog({ title, label, children, onDismiss, busy }: Props & {
  onDismiss: () => void; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    // 仅在原页面已有滚动条时保留槽位，避免改变卡片的可用宽度。
    dialog.toggleAttribute('data-scrollbar', window.innerWidth > document.documentElement.clientWidth);
    dialog.showModal();
    // 在触发按钮还在页面上时关闭，交由浏览器恢复焦点。
    return () => dialog.close();
  }, []);

  return createPortal(<dialog ref={ref} className="dialog detail-dialog" aria-label={label || title}
    onCancel={event => {
      // 从助手选技窗口打开详情时，Esc 只关闭当前这一层。
      event.stopPropagation();
      event.preventDefault();
      if (!busy) onDismiss();
    }}>
    <header>
      <div>{label && <span className="detail-caption">{label}</span>}<h2>{title}</h2></div>
      <div data-tour-replay-slot="" />
      <button type="button" className="icon-button" aria-label={'关闭' + (label || '详情')} disabled={busy} onClick={onDismiss}>
        <X size={20} aria-hidden="true" />
      </button>
    </header>
    <div className="dialog-content detail-content">{children}</div>
  </dialog>, document.querySelector('.app-shell') ?? document.body);
}

export function DetailButton({ title, label, trigger, children, className = 'text-button' }: Props & {
  trigger: ReactNode; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>{trigger}</button>
    {open && <DetailDialog title={title} label={label} onDismiss={() => setOpen(false)}>{children}</DetailDialog>}
  </>;
}
