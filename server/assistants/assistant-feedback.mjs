import { currentAssistantUsage } from './assistant-stream.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const feedbackAdmin = (actor, administrator) => actor?.role === 'admin' && actor.id === administrator;
const labels = { workbench: '工作助手', wence: '问策Agent', 'indicator-inquiry': '经营问数', 'analysis-learning': '知识与办理方法提炼',
  'requirement-analysis': '需求分析', 'project-planning': '项目计划助手', 'product-version-planning': '产品版本规划助手',
  'quote.note': '报价助手', 'governance.note': '治理说明助手', 'governance.review': '治理核对助手',
  'application.note': '申报待办助手', 'project-weekly-review': '项目周报助手', 'work-report.organize': '工作填报助手',
  'procurement.prepare': '采购申请助手', 'value.measure': '研发价值测算助手' };

function entries(thread) {
  if (thread.kind === 'assistant-run') return [{ target: thread.result, key: 'run', time: thread.updatedAt, question: thread.input?.text }];
  if (thread.kind === 'indicator-inquiry') return (thread.response.turns || [thread.response]).map((turn, i) =>
    ({ target: turn, key: 'turn-' + i, time: turn.askedAt, question: turn.question }));
  if (thread.knowledge && thread.skill && thread.owner) return [
    { target: thread, key: 'draft', time: thread.createdAt, question: thread.requirementTitle },
    ...(thread.reviewTurns || []).map(turn => ({ target: turn, key: turn.id, time: turn.createdAt, question: turn.instruction })),
  ];
  return (thread.messages || []).flatMap((message, i, messages) => {
    if (message.role !== 'assistant' || message.personalCommand || !(message.content || message.message)) return [];
    return [{ target: message, key: message.id || 'turn-' + i, time: message.createdAt, question: messages[i-1]?.content || messages[i-1]?.message }];
  });
}

export function replyMetadata(thread, generating = false) {
  if (!thread?.id) return thread;
  const replies = entries(thread), meter = generating && currentAssistantUsage();
  const last = thread.messages?.at(-1);
  const personalReply = last?.role === 'assistant' && last.personalCommand;
  if (personalReply && meter?.trace?.length) last.trace ??= [...meter.trace];
  for (const [i, { target, time, key, question }] of replies.entries()) {
    const fresh = meter && !personalReply && i === replies.length - 1;
    target.replyMeta ??= { id: thread.id + ':' + key, completedAt: time || (fresh ? new Date().toISOString() : null),
      usage: fresh ? meter.measuredUsage() : null, ...(fresh && meter.prediction && { prediction: meter.prediction }),
      ...(fresh && meter.trace.length && { trace: [...meter.trace] }) };
    if (target.replyMeta.prediction && !supportedPrediction(target.replyMeta.prediction, question, target)) delete target.replyMeta.prediction;
  }
  return thread;
}

function measures(value) {
  const text = value.normalize('NFKC').toLowerCase().replaceAll('两', '二')
    .replace(/([¥$])\s*(\d[\d.,]*)/gu, (_, currency, n) => n + (currency === '¥' ? '元' : '美元'));
  const matches = text.match(/(?<![\d.零一二三四五六七八九十百千万亿点])[-负]?(?:\d[\d,]*(?:\.\d+)?|[零一二三四五六七八九十百千万亿点]+?|半)\s*个?\s*(?:小时|分钟|人时|人天|工时|工日|(?:千|万|亿)?(?:美元|港元|欧元|元|块钱)|(?:hours?|hrs?|h)\b)/gu) || [];
  return matches.map(item => item.replace(/[\s,个]/gu, '').replace(/[零一二三四五六七八九]/gu, digit => '零一二三四五六七八九'.indexOf(digit))
    .replace(/^(\d?)十(\d?)/u, (_, tens, ones) => 10 * Number(tens || 1) + Number(ones))
    .replace(/\.\d+/u, fraction => fraction.replace(/0+$/u, '').replace(/^\.$/u, ''))
    .replace(/(?:hours?|hrs?|h)$/u, '小时').replace('负', '-').replace('半', '0.5').replace('块钱', '元'));
}

function supportedPrediction(prediction, question, target) {
  if (typeof prediction !== 'string') return false;
  const asked = typeof question === 'string' ? question : '';
  const claims = prediction.split(/[，。；,;]/u).filter(text =>
    /^(?:今天|昨天|上午|下午|另外|大概|实际)*\s*(?:我(?:们)?(?:今天|刚刚|实际)?(?:已经|在|花了|用了|完成了|支付了)|花了|用了|整理了|支付了|完成了)/u.test(text));
  if (claims.some(claim => !/[?？]/u.test(claim) && !asked.includes(claim.trim()))) return false;
  const values = measures(prediction);
  if (!values.length) return true;
  if (/^(?:请|帮我)?(?:筛|过滤|只看|列出|找出|如果|假设|假如)/u.test(prediction)
    && /超过|高于|低于|不少于|以上|以内|如果|假设|假如/u.test(prediction)) return true;
  const prose = [answerText(target), target.reportSupplement].filter(Boolean).join('\n')
    .split(/[。！？；\n]/u).filter(line => !/例如|比如|举例|示例|假设/u.test(line)).join('\n');
  const grounded = new Set([...measures(asked), ...measures(prose)]);
  return values.every(value => grounded.has(value));
}

function answerText(target) {
  return [target.content || target.message || target.answer, target.note, target.title, target.description,
    target.knowledge?.title, target.knowledge?.body, target.skill?.name, target.skill?.body,
    ...(target.rows || []).map(row => row.description || row.text)].filter(text => typeof text === 'string' && text).join('\n');
}

export function createFeedback(store, canReadSource, capabilityLabel) {
  const { db } = store;
  const votes = db.prepare('SELECT id,rating,reason FROM assistant_feedback WHERE username=? AND id IN (SELECT value FROM json_each(?))');
  const one = db.prepare('SELECT * FROM assistant_feedback WHERE id=?');
  const entryFor = (username, id, actor) => {
    if (typeof id !== 'string' || !/^[\w-]{1,120}:[\w-]{1,120}$/u.test(id)) return null;
    const [source, key] = id.split(':');
    const row = store.thread(username, source) || JSON.parse(db.prepare('SELECT json FROM analysis_learning WHERE owner=? AND id=?').get(username, source)?.json || 'null');
    if (!row) return null;
    const entry = entries(row).find(entry => entry.key === key);
    if (!entry || !canReadSource(actor, row, entry.target, username)) return null;
    const kind = row.capabilityId || row.kind || 'analysis-learning';
    return { ...entry, assistant: labels[kind] || capabilityLabel(kind) || '业务助手' };
  };
  return {
    ratings(username, data) {
      const metas = new Map();
      function visit(node) {
        if (!node || typeof node !== 'object') return;
        if (node.replyMeta?.id) {
          const bucket = metas.get(node.replyMeta.id) || [];
          bucket.push(node.replyMeta);
          metas.set(node.replyMeta.id, bucket);
        }
        for (const key of ['thread', 'threads', 'messages', 'response', 'turns', 'result', 'draft', 'revision', 'reviewTurns', 'turn', 'history']) {
          if (Array.isArray(node[key])) node[key].forEach(visit);
          else if (node[key]) visit(node[key]);
        }
      }
      visit(data);
      if (!metas.size) return;
      const selected = new Map(votes.all(username, JSON.stringify([...metas.keys()])).map(row => [row.id, row]));
      for (const [id, bucket] of metas) for (const meta of bucket) Object.assign(meta, {
        rating: selected.get(id)?.rating || null, reason: selected.get(id)?.reason || '',
      });
    },
    rate(actor, input) {
      const { id, rating, reason = '' } = input;
      if (![null, 'up', 'down'].includes(rating) || typeof reason !== 'string' || reason.length > 2000) fail(400, '请选择评价，说明限 2000 字');
      const source = entryFor(actor.id, id, actor);
      if (!source) fail(404, '这条回复已无法评价');
      if (rating === null) db.prepare('DELETE FROM assistant_feedback WHERE id=? AND username=?').run(id, actor.id);
      else db.prepare(`INSERT INTO assistant_feedback VALUES(?,?,?,?,?,'pending',?) ON CONFLICT(id) DO UPDATE
        SET rating=excluded.rating,reason=excluded.reason,status='pending',
          updatedAt=max(excluded.updatedAt,strftime('%Y-%m-%dT%H:%M:%fZ',assistant_feedback.updatedAt,'+0.001 seconds'))
        WHERE assistant_feedback.username=excluded.username AND (assistant_feedback.rating<>excluded.rating OR assistant_feedback.reason<>excluded.reason)`)
        .run(id, actor.id, source.assistant, rating, reason.trim(), new Date().toISOString());
      return { rating, reason: rating ? reason.trim() : '' };
    },
    list(params) {
      const rating = params.get('rating') || '', status = params.get('status') || '', page = Number(params.get('page') || 1);
      if (!['', 'up', 'down'].includes(rating) || !['', 'resolved', 'pending'].includes(status) || !Number.isSafeInteger(page) || page < 1) fail(400, '请选择有效的反馈筛选条件');
      const where = ' FROM assistant_feedback f JOIN users u ON u.username=f.username WHERE (?=\'\' OR f.rating=?) AND (?=\'\' OR f.status=?)';
      const args = [rating, rating, status, status], total = db.prepare('SELECT count(*) AS n' + where).get(...args).n;
      const current = Math.min(page, Math.max(1, Math.ceil(total / 20)));
      const items = db.prepare('SELECT f.id,f.username,u.name,f.assistant,f.rating,(f.reason<>\'\') AS hasReason,f.status,f.updatedAt' + where
        + ' ORDER BY f.updatedAt DESC,f.id LIMIT 20 OFFSET ?').all(...args, (current - 1) * 20).map(item => ({ ...item, hasReason: Boolean(item.hasReason) }));
      return { items, total, page: current, pageSize: 20 };
    },
    detail(actor, id) {
      const row = one.get(id);
      if (!row) fail(404, '反馈已撤回');
      const entry = entryFor(row.username, id, actor);
      store.audit(actor.id, 'assistant.feedback.view', id, '成功', '查看单条助手反馈');
      return { updatedAt: row.updatedAt, rating: row.rating, status: row.status,
        reason: entry || row.assistant !== labels.wence ? row.reason : '', question: entry?.question || '', answer: entry ? answerText(entry.target) : '' };
    },
    resolve(actor, id, input) {
      if (input.status !== 'resolved') fail(400, '请选择有效的处理状态');
      return store.transaction(() => {
        const row = one.get(id);
        if (!row) fail(404, '反馈已撤回');
        if (row.status !== 'pending' || row.updatedAt !== input.updatedAt) fail(409, '反馈内容或处理状态已变化，请核对最新反馈。');
        db.prepare("UPDATE assistant_feedback SET status='resolved' WHERE id=?").run(id);
        store.audit(actor.id, 'assistant.feedback.resolve', id, '成功', '已处理助手反馈');
        return { status: 'resolved' };
      });
    },
  };
}
