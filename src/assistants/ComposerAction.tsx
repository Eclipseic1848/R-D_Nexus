import { useImperativeHandle, useRef, type ComponentPropsWithRef, type Ref } from 'react';
import { ArrowUp, FastForward, LoaderCircle, Square } from 'lucide-react';
import './composer-action.css';

type Props = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  stream: { running: boolean; finishing?: boolean; stop: () => void; action?: Ref<HTMLButtonElement> };
  label?: string;
  pending?: boolean;
};

// 停止接收只中止当前流，不能连带触发表单提交、保存或审批。
export default function ComposerAction({
  stream, pending, label = '发送', type = 'submit', className = '', disabled, onClick, ref, ...props
}: Props) {
  const stop = stream.running;
  const button = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => button.current!, []);
  useImperativeHandle(stream.action, () => button.current!, []);
  const name = stop ? stream.finishing ? '立即显示全文' : '停止接收' : pending ? '正在处理' : label;
  return <button {...(stop ? {} : props)} ref={button} type={stop ? 'button' : type}
    className={`composer-action ${className}`} aria-label={name} title={name}
    disabled={!stop && (pending || disabled)} onClick={stop ? event => {
      // 停止后同一按钮会立即恢复为提交键，须取消这次点击的表单默认动作。
      event.preventDefault();
      stream.stop();
    } : onClick}>
    {stop && stream.finishing ? <FastForward size={18} aria-hidden="true" />
      : stop ? <Square size={15} aria-hidden="true" fill="currentColor" />
      : pending ? <LoaderCircle size={20} aria-hidden="true" className="composer-spinner" />
        : <ArrowUp size={22} aria-hidden="true" strokeWidth={2.4} />}
  </button>;
}
