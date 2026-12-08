import { ChevronRight } from 'lucide-react';
import { memo } from 'react';
import { dateText } from '../api/api.js';
import type { ReplyMeta } from './AssistantReplyActions.tsx';
import './assistant-stream.css';

type Props = { trace?: ReplyMeta['trace']; status?: string; running?: boolean };
const detailLabels = { source: '查阅资料', action: '处理方式', path: '关联路径', result: '处理结果' } as const;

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
      {trace.map(({ message, at, completedAt, details }, index) => {
        const time = at && dateText(at);
        return <li key={index}>
          {time && <time dateTime={at} title={time}>{time.slice(11, 19)}</time>}
          <div className="assistant-step-content"><span>{message}</span>
            {details && <dl>{(Object.keys(detailLabels) as (keyof typeof detailLabels)[]).map(key => details[key] &&
              <div key={key}><dt>{detailLabels[key]}</dt><dd>{details[key]}</dd></div>)}</dl>}
            {completedAt && at && dateText(completedAt) !== time && <small>完成于 <time dateTime={completedAt}>{dateText(completedAt).slice(11, 19)}</time></small>}
          </div>
        </li>;
      })}
    </ol>
  </details>;
});
