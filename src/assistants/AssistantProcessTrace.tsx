import { ChevronRight } from 'lucide-react';
import { memo } from 'react';
import { dateText } from '../api/api.js';
import type { ReplyMeta } from './AssistantReplyActions.tsx';
import './assistant-stream.css';

type Props = { trace?: ReplyMeta['trace']; status?: string; running?: boolean };

export default memo(function AssistantProcessTrace({ trace, status, running = false }: Props) {
  const liveStatus = status && <span role="status" aria-atomic="true" className="assistant-process-status">
    <span className={'assistant-stream-dot' + (running ? ' is-active' : '')} aria-hidden="true" />
    <span>{status}</span>
  </span>;
  if (!trace?.length) return liveStatus || null;
  return <details className="assistant-process-trace" key={trace[0].at}>
    <summary>
      <ChevronRight size={14} aria-hidden="true" />
      {liveStatus || <span>处理记录</span>}
      <small>{trace.length} 步</small>
    </summary>
    <ol aria-label="本轮处理步骤">
      {trace.map(({ message, at }, index) => {
        const time = at && dateText(at);
        return <li key={index}>
          {time && <time dateTime={at} title={time}>{time.slice(11, 19)}</time>}
          <span>{message}</span>
        </li>;
      })}
    </ol>
  </details>;
});
