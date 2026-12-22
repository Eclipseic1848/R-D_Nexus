function operationFor(path: string) {
  if (path === '/api/state') return 'state';
  if (path === '/api/skill-center') return 'skill-center';
  if (path === '/api/requirement-analysis') return 'requirement-analysis';
  if (/^\/api\/requirement-analysis\/(?!(?:learning|chat|confirm)$)[\w-]+$/u.test(path)) return 'requirement-analysis.detail';
}

const ms = (value: number) => Math.round(value * 10) / 10;
const serverStages = new Set([
  'auth', 'records', 'scope', 'workspace', 'projection', 'history', 'detail',
  'skills', 'recent', 'feedback', 'json', 'gzip', 'encode',
]);

export function slowRequest(entry: PerformanceResourceTiming, origin: string, timeOrigin: number) {
  if (entry.duration < 1000 || !entry.name.startsWith(origin + '/api/')) return;
  const operation = operationFor(new URL(entry.name).pathname);
  if (!operation) return;

  // 只有服务端标记的读取请求才参与统计，同地址并发时用资源自身的编号关联。
  const requestId = entry.serverTiming?.find(metric => metric.name === 'rid')?.description;
  if (!requestId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(requestId)) return;
  const appMs = entry.serverTiming.find(metric => metric.name === 'app')?.duration;
  if (appMs === undefined || !Number.isFinite(appMs)) return;
  const phasesMs: Record<string, number> = {};
  for (const { name, duration } of entry.serverTiming) {
    if (serverStages.has(name) && Number.isFinite(duration)) phasesMs[name] = duration;
  }

  // DNS 和连接属于请求发出前的时间，首字节等待中还包括服务端处理。
  return {
    event: 'http.resource.slow', operation, requestId, startedAt: new Date(timeOrigin + entry.startTime).toISOString(),
    durationMs: ms(entry.duration), beforeRequestMs: ms(entry.requestStart - entry.startTime),
    dnsMs: ms(entry.domainLookupEnd - entry.domainLookupStart), connectMs: ms(entry.connectEnd - entry.connectStart),
    waitMs: ms(entry.responseStart - entry.requestStart), receiveMs: ms(entry.responseEnd - entry.responseStart),
    appMs, phasesMs, encodedBytes: entry.encodedBodySize, decodedBytes: entry.decodedBodySize,
  };
}

export function observeSlowRequests() {
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('resource')) return;
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      const event = slowRequest(entry, location.origin, performance.timeOrigin);
      if (event) console.warn(JSON.stringify(event));
    }
  });
  try {
    // 首页预加载可能在应用脚本执行前就已完成。
    observer.observe({ type: 'resource', buffered: true });
  } catch {
    // 浏览器不接受 buffered 参数时跳过监测，继续挂载页面。
  }
}
