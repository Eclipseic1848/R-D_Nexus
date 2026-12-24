import { readingPage } from '../../shared/http/reading.ts';
function operationFor(path: string) {
  if (path === '/api/state') return 'state';
  if (path === '/api/skill-center') return 'skill-center';
  if (/^\/api\/product-version-planning\/[^/]+$/u.test(path)) return 'product-version-planning';
  if (/^\/api\/project-planning\/[^/]+$/u.test(path)) return 'project-planning';
  if (path === '/api/requirement-analysis') return 'requirement-analysis';
  if (/^\/api\/requirement-analysis\/(?!(?:learning|chat|confirm)$)[\w-]+$/u.test(path)) return 'requirement-analysis.detail';
  return readingPage(path);
}

const ms = (value: number) => Math.round(value * 10) / 10;
const serverStages = new Set([
  'auth', 'records', 'scope', 'workspace', 'projection', 'history', 'detail',
  'skills', 'recent', 'feedback', 'json', 'gzip', 'encode',
]);

type Clock = { sample?: { at: number; lower: number; upper: number } };

function waitRanges(entry: PerformanceResourceTiming, timeOrigin: number, appMs: number, clock: Clock) {
  const entered = Number(entry.serverTiming.find(metric => metric.name === 'entered')?.description);
  const extra = entry.responseStart - entry.requestStart - appMs;
  if (!Number.isSafeInteger(entered) || entered <= 0 || extra < 0) return;
  // 两段等待均非负，钟差介于「服务端生成响应头 - 浏览器收头」和「服务端入口 - 浏览器发出」之间。
  const upper = entered - timeOrigin - entry.requestStart;
  if (entry.duration < 1000) {
    if (extra <= 100) clock.sample = { at: entry.responseStart, lower: upper - extra, upper };
    return;
  }
  const ref = clock.sample;
  if (!ref || Math.abs(entry.responseStart - ref.at) > 30_000) return;
  // 为两次时间戳取整预留 2ms。钟差不相容时只报原始分段。
  const min = Math.max(0, upper - ref.upper - 2);
  const max = Math.min(extra, upper - ref.lower + 2);
  if (min > max) return;
  return { beforeAppMs: [ms(min), ms(max)], afterAppMs: [ms(extra - max), ms(extra - min)] };
}

export function slowRequest(entry: PerformanceResourceTiming, origin: string, timeOrigin: number, clock: Clock = {}) {
  if (!entry.name.startsWith(origin + '/api/')) return;
  const operation = operationFor(new URL(entry.name).pathname);
  if (!operation) return;

  // 只有服务端标记的读取请求才参与统计，同地址并发时用资源自身的编号关联。
  const requestId = entry.serverTiming?.find(metric => metric.name === 'rid')?.description;
  if (!requestId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(requestId)) return;
  const appMs = entry.serverTiming.find(metric => metric.name === 'app')?.duration;
  if (appMs === undefined || !Number.isFinite(appMs)) return;
  const ranges = waitRanges(entry, timeOrigin, appMs, clock);
  if (entry.duration < 1000) return;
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
    appMs, phasesMs, ...ranges, encodedBytes: entry.encodedBodySize, decodedBytes: entry.decodedBodySize,
  };
}

export function observeSlowRequests() {
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('resource')) return;
  const clock: Clock = {};
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      const event = slowRequest(entry, location.origin, performance.timeOrigin, clock);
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
