import { useId, useImperativeHandle, useRef, useState } from 'react';
import type { ComponentPropsWithRef } from 'react';
import './follow-up-input.css';

type Props = ComponentPropsWithRef<'textarea'> & {
  followUp?: { id: string; prediction?: string } | null;
  onAccept: (question: string) => void;
};

export function FollowUpInput({ followUp, onAccept, onKeyDown, ref, ...props }: Props) {
  const editor = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => editor.current!, []);
  const hintId = useId();
  const [dismissed, setDismissed] = useState('');
  const prediction = !props.value && !props.disabled && !props.readOnly && followUp?.id !== dismissed
    ? followUp?.prediction : undefined;

  return <div className="follow-up-input" data-prediction={prediction ? '' : undefined}>
    <textarea {...props} ref={editor} placeholder={prediction || props.placeholder}
      aria-describedby={[props['aria-describedby'], prediction && hintId].filter(Boolean).join(' ') || undefined}
      onKeyDown={event => {
        if (prediction && !event.nativeEvent.isComposing && event.keyCode !== 229 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (event.key === 'Tab') { event.preventDefault(); onAccept(prediction); return; }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDismissed(followUp!.id); return; }
        }
        onKeyDown?.(event);
      }} />
    {prediction && <>
      <span id={hintId} className="follow-up-hint">按 Tab 填入「{prediction}」，按 Esc 跳过。</span>
      <button type="button" className="follow-up-accept" aria-label="采用追问建议" onClick={() => {
        onAccept(prediction);
        editor.current?.focus({ preventScroll: true });
      }}><kbd>Tab</kbd><span>采用</span></button>
    </>}
  </div>;
}
