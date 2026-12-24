import assert from 'node:assert/strict';
import test from 'node:test';
import { observeSlowRequests, slowRequest } from '../../src/http/slow-requests.ts';

const origin = 'http://localhost:8080';
const timeOrigin = Date.parse('2026-12-22T02:36:35.000Z');
const id = '7cfee937-d91d-4634-9f8a-289b62bc2827';
// 合成时间线，用于核对分段计算。
const sample = {
  name: origin + '/api/state?known=private', initiatorType: 'link',
  startTime: 125, duration: 8902, domainLookupStart: 130, domainLookupEnd: 132,
  connectStart: 132, connectEnd: 140, requestStart: 150, responseStart: 9020, responseEnd: 9027,
  encodedBodySize: 9972, decodedBodySize: 44875,
  serverTiming: [{ name: 'app', duration: 92.7 }, { name: 'rid', description: id }],
};

test('工作区预加载按本次请求编号分段，同地址的并发读取不串号', () => {
  assert.deepEqual(slowRequest(sample, origin, timeOrigin), {
    event: 'http.resource.slow', operation: 'state', requestId: id, startedAt: '2026-12-22T02:36:35.125Z',
    durationMs: 8902, beforeRequestMs: 25, dnsMs: 2, connectMs: 8, waitMs: 8870, receiveMs: 7,
    appMs: 92.7, phasesMs: {}, encodedBytes: 9972, decodedBytes: 44875,
  });
  const other = 'abed46e3-c378-4687-8c3e-acf476afa719';
  assert.equal(slowRequest({ ...sample, initiatorType: 'fetch',
    serverTiming: [{ name: 'rid', description: other }, sample.serverTiming[0]] }, origin, timeOrigin).requestId, other);
});

test('资源慢而服务端快时只保留已知分段的数值，剔除描述和其他指标', () => {
  const phasesMs = { auth: 0, records: 21.1, scope: 19, workspace: 38.1, projection: 11.5, json: 1, gzip: 2 };
  const serverTiming = [
    ...sample.serverTiming,
    ...Object.entries(phasesMs).map(([name, duration]) => ({ name, duration, description: 'private-account' })),
    { name: 'private-stage', duration: 1 },
    { name: 'constructor', duration: 3 },
    { name: 'detail', duration: 'private-material' },
  ];
  const event = slowRequest({ ...sample, serverTiming }, origin, timeOrigin);
  assert.equal(event.appMs, 92.7);
  assert.deepEqual(event.phasesMs, phasesMs);
  assert.ok(!JSON.stringify(event).includes('private'));
});

test('只监测同源目标读取，包含一秒边界，省去会话、查询、附件和非目标请求', () => {
  const read = (url, extra) => slowRequest({ ...sample, name: url, initiatorType: 'fetch',
    duration: 1000, responseStart: 300, responseEnd: 1125, ...extra }, origin, timeOrigin);
  const routes = [
    ['/api/requirement-analysis?view=summary', 'requirement-analysis'],
    ['/api/requirement-analysis/private-session', 'requirement-analysis.detail'],
    ['/api/skill-center?q=private', 'skill-center'],
    ...['annual', 'assistant', 'workbench', 'wence', 'work-reports', 'governance-review', 'indicator-inquiry', 'weekly-review/department']
      .map(page => ['/api/' + page + '?id=private', page]),
    ['/api/product-version-planning/private-1?includeId=private', 'product-version-planning'],
    ['/api/project-planning/private-2', 'project-planning'],
  ];
  for (const [path, operation] of routes) {
    const entry = read(origin + path);
    assert.equal(entry.operation, operation);
    assert.ok(!JSON.stringify(entry).includes('private'));
  }
  for (const path of ['/api/requirement-analysis/private-session/materials/abc', '/api/requirement-analysis/chat',
    '/api/requirement-analysis/confirm', '/api/requirement-analysis/learning', '/api/skill-center/star', '/api/login',
    '/api/product-version-planning/private/chat', '/api/project-planning/private/confirm']) {
    assert.equal(read(origin + path), undefined);
  }
  assert.equal(read('http://localhost:8081/api/state'), undefined);
  assert.equal(read(sample.name, { duration: 999.99 }), undefined);
  assert.equal(read(sample.name, { serverTiming: [sample.serverTiming[0]] }), undefined);
  assert.equal(read(sample.name, { serverTiming: [sample.serverTiming[1]] }), undefined);
  assert.equal(read(sample.name, { serverTiming: [{ name: 'app', duration: 'private' }, sample.serverTiming[1]] }), undefined);
  assert.equal(read(sample.name, { serverTiming: [{ name: 'rid', description: 'private' }, sample.serverTiming[0]] }), undefined);
  assert.equal(read(sample.name, { serverTiming: undefined }), undefined);
});

test('用近期快请求限制两端钟差，区分应用入口之前和响应头生成之后的等待', () => {
  const clock = {};
  function read(requestStart, wait, app, serverStart) {
    return slowRequest({ ...sample, name: origin + '/api/product-version-planning/private',
      startTime: requestStart, requestStart, responseStart: requestStart + wait, responseEnd: requestStart + wait + 1,
      duration: wait + 1, serverTiming: [{ name: 'rid', description: id }, { name: 'app', duration: app },
        { name: 'entered', description: String(timeOrigin + serverStart) }],
    }, origin, timeOrigin, clock);
  }
  // 服务端时钟比浏览器快 5 秒，快请求的 20ms 额外等待分布未知。
  assert.equal(read(150, 4100, 100, 9145).beforeAppMs, undefined);
  assert.equal(read(10, 29, 9, 5016), undefined);
  const inbound = read(150, 4100, 100, 9145);
  assert.deepEqual(inbound.beforeAppMs, [3987, 4000]);
  assert.deepEqual(inbound.afterAppMs, [0, 13]);
  assert.ok(!JSON.stringify(inbound).includes('private'));
  const outbound = read(150, 4100, 100, 5155);
  assert.deepEqual(outbound.beforeAppMs, [0, 21]);
  assert.deepEqual(outbound.afterAppMs, [3979, 4000]);
  // 新样本与已知钟差矛盾，或样本已失效时，保留原始分段。
  assert.equal(read(150, 4100, 100, 12000).beforeAppMs, undefined);
  assert.equal(read(150, 4100, 100, 'private').afterAppMs, undefined);
  assert.equal(read(40150, 4100, 100, 49145).beforeAppMs, undefined);
});

test('浏览器拒绝资源预加载监测时，应用仍能启动', t => {
  const observe = t.mock.method(PerformanceObserver.prototype, 'observe', () => {
    throw new TypeError('unsupported');
  });
  assert.doesNotThrow(observeSlowRequests);
  assert.deepEqual(observe.mock.calls[0].arguments, [{ type: 'resource', buffered: true }]);
});
