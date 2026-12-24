import type { Reading } from '../../shared/http/reading.ts';
import type { Server, ServerResponse } from 'node:http';

type Operation = Reading | 'state' | 'requirement-analysis' | 'requirement-analysis.detail' | 'skill-center'
  | 'project-planning' | 'product-version-planning';
type Stage = 'auth' | 'records' | 'scope' | 'workspace' | 'projection' | 'history' | 'detail'
  | 'skills' | 'recent' | 'feedback' | 'json' | 'gzip' | 'encode';

// 仅接收固定操作名和服务端生成的编号，不记录查询、账号、档案编号或正文。
export function requestTiming(res: ServerResponse, operation: Operation, requestId: string, elapsed: () => number) {
  const phasesMs: Partial<Record<Stage, number>> = {};
  let last = 0;
  function mark(stage: Stage) {
    const now = elapsed();
    phasesMs[stage] = Number((now - last).toFixed(1));
    last = now;
  }
  // 起点沿用 handle 入口，首段含路由和会话校验，不含进入 Node 前的排队。
  mark('auth');
  const enteredAt = Math.round(performance.timeOrigin + performance.now() - last);
  function header(stage: Stage) {
    mark(stage);
    const parts = Object.entries(phasesMs).map(([name, ms]) => `${name};dur=${ms}`);
    return [`app;dur=${last}`, ...parts, `entered;desc="${enteredAt}"`, `rid;desc="${requestId}"`].join(', ');
  }
  function finish() {
    res.off('close', close);
    report(false);
  }
  function close() {
    res.off('finish', finish);
    report(true);
  }
  function report(aborted: boolean) {
    const durationMs = elapsed();
    if (!aborted && durationMs < 1000) return;
    // finish 仅表示已交给操作系统，不能从这里得知浏览器收包时间。
    const tail = aborted ? 'interrupted' : res.statusCode === 200 ? 'flush' : 'error';
    console.warn(JSON.stringify({
      event: aborted ? 'http.request.aborted' : 'http.request.slow', operation, requestId,
      status: res.headersSent ? res.statusCode : null, endedAt: Date.now(), durationMs,
      phasesMs: { ...phasesMs, [tail]: Number((durationMs - last).toFixed(1)) },
    }));
  }
  res.once('finish', finish);
  res.once('close', close);
  return { mark, header };
}

// 在请求处理之外观察定时器延迟，便于对照其他请求占用事件循环的时间段。
export function watchEventLoop(server: Server) {
  const interval = 100;
  let expected = performance.now() + interval;
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = now - expected;
    expected = now + interval;
    if (lag < 500) return;
    console.warn(JSON.stringify({ event: 'http.event_loop.lag', endedAt: Date.now(), lagMs: Number(lag.toFixed(1)) }));
  }, interval);
  timer.unref();
  server.once('close', () => clearInterval(timer));
}
