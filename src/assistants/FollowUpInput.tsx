import { useId, useImperativeHandle, useRef, useState } from 'react';
import type { ComponentPropsWithRef } from 'react';
import { ArrowUp, ListEnd, Undo2 } from 'lucide-react';
import { useRunningDraft, type ComposerStream } from './useRunningDraft.ts';
import './follow-up-input.css';

type Props = ComponentPropsWithRef<'textarea'> & {
  stream: ComposerStream;
  followUp?: { id: string; prediction?: string } | null;
  onAccept: (question: string) => void;
};

export function FollowUpInput({ stream, followUp, onAccept, onKeyDown, ref, ...props }: Props) {
  const editor = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => editor.current!, []);
  const hintId = useId();
  const [dismissed, setDismissed] = useState('');
  const running = stream.running;
  const next = useRunningDraft(stream, props['aria-label'] || props.id || '', String(props.value ?? ''), !!(props.disabled || props.readOnly), onAccept);
  const prediction = !running && !props.value && !props.disabled && !props.readOnly && followUp?.id !== dismissed
    ? followUp?.prediction : undefined;

  return <div className="follow-up-input" data-prediction={prediction ? '' : undefined}>
    {running && next.queue.length > 0 && <ol className="follow-up-queue" aria-label="排队消息">
      {next.queue.map((text, index) => <li key={index}>
        <ListEnd size={15} aria-hidden="true" /><span title={text}>{text}</span>
        <button type="button" aria-label={`撤回第 ${index + 1} 条排队消息`} title="撤回到输入框"
          onClick={() => { next.withdraw(index); editor.current?.focus(); }}><Undo2 size={15} /></button>
      </li>)}
    </ol>}
    <textarea {...props} ref={editor} placeholder={running ? next.canGuide ? '补充要求，调整当前任务…' : '继续输入下一条消息…' : prediction || props.placeholder}
      {...(running && { disabled: false, readOnly: false, required: false, value: next.draft,
        onChange: event => next.edit(event.target.value), onInput: undefined })}
      aria-describedby={[props['aria-describedby'], (prediction || running) && hintId].filter(Boolean).join(' ') || undefined}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey) return;
          const send = stream.action.current;
          if (running || send) {
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat || (!running && (props.disabled || props.readOnly))) return;
            if (running) next.submit(event.ctrlKey || event.metaKey);
            // 对话框可能嵌在报价、申请等表单中。只触发对应的对话按钮，保留其校验和提交意图。
            else send?.click();
            return;
          }
          if (event.repeat) return;
        }
        if (running) return;
        if (prediction && !event.nativeEvent.isComposing && event.keyCode !== 229 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (event.key === 'Tab') { event.preventDefault(); onAccept(prediction); return; }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDismissed(followUp!.id); return; }
        }
        onKeyDown?.(event);
      }} />
    {running && <div className="follow-up-tools">
      <span id={hintId} className="follow-up-hint">{next.canGuide ? '回车引导当前任务，Ctrl 加回车排队。' : '回车发送下一条消息。'}Shift 加回车换行。</span>
      <button type="button" disabled={!next.draft.trim()} title="本轮结束后发送 (Ctrl+Enter)" aria-keyshortcuts="Control+Enter Meta+Enter"
        onClick={() => { next.submit(true); editor.current?.focus(); }}><ListEnd size={15} />排队</button>
      {next.canGuide && <button type="button" disabled={!next.draft.trim()} title="调整当前任务 (Enter)" aria-keyshortcuts="Enter"
        onClick={() => { next.submit(false); editor.current?.focus(); }}><ArrowUp size={15} />引导</button>}
    </div>}
    {prediction && <>
      <span id={hintId} className="follow-up-hint">按 Tab 填入「{prediction}」，按 Esc 跳过。</span>
      <button type="button" className="follow-up-accept" aria-label="采用追问建议" onClick={() => {
        onAccept(prediction);
        editor.current?.focus({ preventScroll: true });
      }}><kbd>Tab</kbd><span>采用</span></button>
    </>}
  </div>;
}
