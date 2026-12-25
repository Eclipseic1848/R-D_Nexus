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
  db.exec(`CREATE TEMP TABLE assistant_preview_version (revision INTEGER NOT NULL);
    INSERT INTO assistant_preview_version VALUES (0);
    CREATE TEMP TABLE assistant_preview_memory (username TEXT PRIMARY KEY, revision INTEGER NOT NULL)`);
  for (const table of ['records', 'files', 'users', 'analysis_learning', 'analysis_material_files']) {
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`CREATE TEMP TRIGGER preview_${table}_${action} AFTER ${action} ON main.${table}
        BEGIN UPDATE assistant_preview_version SET revision = revision + 1; END`);
    }
  }
  for (const [action, owners] of [['INSERT', ['NEW']], ['UPDATE', ['OLD', 'NEW']], ['DELETE', ['OLD']]]) {
    const changes = owners.map(row => `INSERT INTO assistant_preview_memory VALUES (${row}.username, 1)
      ON CONFLICT (username) DO UPDATE SET revision = revision + 1;`).join('\n');
    db.exec(`CREATE TEMP TRIGGER preview_memory_${action} AFTER ${action} ON main.personal_memories BEGIN ${changes} END`);
  }
  return db.prepare(`SELECT revision AS local, data_version AS external,
    COALESCE((SELECT revision FROM assistant_preview_memory WHERE username=?), 0) AS memory
    FROM assistant_preview_version, pragma_data_version`);
}

function createMeter(onStatus, onRecord) {
  const usage = [];
  const trace = [];
  function publicDetails(details) {
    const picked = {};
    for (const key of ['source', 'action', 'path', 'result']) {
      if (typeof details?.[key] === 'string' && details[key].trim()) picked[key] = details[key].trim();
    }
    return picked;
  }
  return {
    prediction: '',
    trace,
    status(message, newAction = false) {
      if (!message || (!newAction && trace.at(-1)?.message === message)) return;
      const step = { message, at: new Date().toISOString(), ...(newAction && { stepId: trace.length + 1 }) };
      trace.push(step);
      onStatus?.(step);
      return step;
    },
    recordStep(message, details, started = undefined, previewDetails = undefined) {
      const picked = publicDetails(details);
      if (!message || !Object.keys(picked).length) return;
      const now = new Date().toISOString();
      const index = started ? trace.indexOf(started) : -1;
      const step = index < 0 ? { stepId: trace.length + 1, at: now, message, details: picked }
        : { ...started, message, completedAt: now, details: picked };
      if (index < 0) trace.push(step);
      else trace[index] = step;
      // 归属可能转交的业务记录，在终稿复核通过后才展示具体名称。
      onRecord?.(previewDetails ? { ...step, details: publicDetails(previewDetails) } : step);
    },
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
  // 只允许在模型执行阶段让出本轮。若已进入保存阶段，由客户端在原会话接着发送。
  let guideRequested = false, guided = false, modelCalls = 0;
  function checkGuide() {
    if (guideRequested && modelCalls && !controller.signal.aborted) {
      guided = true;
      controller.abort();
    }
  }
  let preview = false, detailsShown = false, generation = 0, queued, checkPreview;
  function emit(event, data) {
    if (res.destroyed || res.writableEnded) return;
    if (!res.headersSent) res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
    });
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  function reset(withdrawDetails = false) {
    generation += 1;
    if (preview || (withdrawDetails && detailsShown)) emit('reset', withdrawDetails && detailsShown ? { withdrawDetails: true } : {});
    if (withdrawDetails) detailsShown = false;
    preview = false;
  }
  function enqueue(action) {
    const next = queued ? queued.then(action) : action();
    if (!next) return;
    queued = next;
    void next.then(() => { if (queued === next) queued = undefined; });
  }
  function withPreviewPermission(send) {
    // 重查权限可能再次读取同一份资料，不计作用户新发起的查询。
    const allowed = canPreview(checkPreview && (() => requests.run(undefined, checkPreview)));
    return typeof allowed === 'boolean' ? send(allowed) : allowed.then(send);
  }
  const stream = {
    route, signal: controller.signal, canPreview, reset,
    get guided() { return guided; },
    guide() {
      guideRequested = true;
      checkGuide();
    },
    async runModel(invoke) {
      modelCalls++;
      try {
        checkGuide();
        controller.signal.throwIfAborted();
        const result = await invoke();
        // 部分模型适配器完成后才响应中止，旧结果不得进入业务保存逻辑。
        controller.signal.throwIfAborted();
        return result;
      } finally {
        modelCalls--;
      }
    },
    ...createMeter(step => enqueue(() => emit('status', step)), step => enqueue(() => {
      if (res.destroyed || res.writableEnded) return;
      return withPreviewPermission(allowed => {
        if (!allowed) return reset(true);
        emit('step', step);
        detailsShown = true;
      });
    })),
    setPreviewCheck(check) { checkPreview = check; },
    delta(text) {
      if (!text || controller.signal.aborted) return;
      const at = generation;
      enqueue(() => {
        if (at !== generation || res.destroyed || res.writableEnded) return;
        const send = allowed => {
          if (at !== generation || res.destroyed || res.writableEnded) return;
          if (!allowed) return reset(true);
          emit('delta', { text });
          preview = true;
        };
        return withPreviewPermission(send);
      });
    },
    finish(status, data) {
      if (!res.headersSent && status >= 400) return false;
      if (status >= 400) {
        reset([401, 403, 404, 409].includes(status));
        emit('error', { status, message: data.error, ...(data.details && { details: data.details }) });
      }
      else {
        // 终稿已复核，直接送达。仍在核验的预览片段不应推迟终稿。
        generation += 1;
        emit('result', { value: data });
      }
      res.end();
      return true;
    },
  };
  return requests.run(stream, () => handle(stream));
}
