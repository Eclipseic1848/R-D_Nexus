import { AsyncLocalStorage } from 'node:async_hooks';

const requests = new AsyncLocalStorage();
export const currentAssistantUsage = () => requests.getStore();
export const currentAssistantStream = () => {
  const context = currentAssistantUsage();
  return context?.signal ? context : undefined;
};

const entrances = new Set([
  '/api/workbench/chat', '/api/wence/chat', '/api/assistant/chat', '/api/indicator-inquiry',
  '/api/requirement-analysis/chat', '/api/requirement-analysis/learning/draft', '/api/requirement-analysis/learning/revise',
  '/api/work-reports/organize', '/api/quote-preparation/suggest', '/api/governance-review/suggest', '/api/governance-review/chat',
]);
const recordEntrance = /^\/api\/(?:(?:project-planning|product-version-planning)\/[^/]+\/chat|weekly-review\/project\/[^/]+\/(?:organize|revise)|records\/[^/]+\/application-preparation\/suggest)$/u;

export function isAssistantInteraction(req, route) {
  return req.method === 'POST' && (entrances.has(route) || recordEntrance.test(route));
}

export function wantsAssistantStream(req, route) {
  return isAssistantInteraction(req, route) && req.headers.accept?.split(',').some(type => type.trim() === 'text/event-stream');
}

export function previewVersionReader(db) {
  // 业务资料变更时暂停预览。其他人登录、保存聊天或写审计不应打断正在生成的正文。
  db.exec('CREATE TEMP TABLE assistant_preview_version (revision INTEGER NOT NULL); INSERT INTO assistant_preview_version VALUES (0)');
  for (const table of ['records', 'files', 'users', 'analysis_learning', 'analysis_material_files', 'personal_memories']) {
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`CREATE TEMP TRIGGER preview_${table}_${action} AFTER ${action} ON main.${table}
        BEGIN UPDATE assistant_preview_version SET revision = revision + 1; END`);
    }
  }
  return db.prepare('SELECT revision AS local, data_version AS external FROM assistant_preview_version, pragma_data_version');
}

function createMeter() {
  const usage = [];
  return {
    prediction: '',
    usage: entry => usage.push(entry),
    measuredUsage() {
      if (!usage.length) return null;
      const sum = key => usage.every(entry => Number.isSafeInteger(entry[key]) && entry[key] >= 0)
        ? usage.reduce((count, entry) => count + entry[key], 0) : null;
      const inputTokens = sum('inputTokens'), outputTokens = sum('outputTokens');
      return { inputTokens, outputTokens, totalTokens: inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null,
        calls: usage.length, model: [...new Set(usage.map(entry => entry.model).filter(Boolean))].join('、') };
    },
  };
}

export function withAssistantUsage(handle) {
  return requests.run(createMeter(), handle);
}

export function serveAssistantStream(res, route, canPreview, handle) {
  const controller = new AbortController();
  res.once('close', () => { if (!res.writableEnded) controller.abort(); });
  let preview = false, lastStatus = '';
  function emit(event, data) {
    if (res.destroyed || res.writableEnded) return;
    if (!res.headersSent) res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
    });
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  function reset() {
    if (preview) emit('reset', {});
    preview = false;
  }
  const stream = {
    route, signal: controller.signal, canPreview, reset, ...createMeter(),
    status(message) {
      if (message && message !== lastStatus) emit('status', { message });
      lastStatus = message;
    },
    delta(text) {
      if (!text || controller.signal.aborted) return;
      if (!canPreview()) return reset();
      emit('delta', { text });
      preview = true;
    },
    finish(status, data) {
      if (!res.headersSent && status >= 400) return false;
      if (status >= 400) {
        reset();
        emit('error', { status, message: data.error, ...(data.details && { details: data.details }) });
      }
      else emit('result', { value: data });
      res.end();
      return true;
    },
  };
  return requests.run(stream, () => handle(stream));
}
