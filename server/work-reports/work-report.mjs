import { randomUUID } from 'node:crypto';
import { catalog, isA } from '../ontology/catalog.mjs';
import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { dailyTaskIds } from '../assistants/assistant.mjs';
import { runCoreMindJson } from '../assistants/coremind-runtime.mjs';
import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const live = item => item && !item.deleted && !item.archived;
const rowId = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(value);
const workId = value => value === null || (typeof value === 'string' && value.length > 0 && value.length <= 160);
const validHours = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 24;
const maximumRows = 30;
const maximumText = 6000;
const asList = value => Array.isArray(value) ? value : value == null ? [] : [value];

function reportDate(value) {
  const date = value ?? shanghaiDate();
  if (!validCalendarDate(date)) fail(400, '请选择有效的工作日期');
  return date;
}

function checkVersion(draft, version) {
  if (!Number.isInteger(version) || version < 0) fail(400, '请重新打开工作日报后办理');
  if (draft.version !== version) fail(409, '此日的填报草稿已更新，请重新载入');
}

function draftInput({ sourceText, rows }) {
  if (typeof sourceText !== 'string' || sourceText.length > maximumText) fail(400, '原始工作记录须在6000字以内');
  if (!Array.isArray(rows) || rows.length > maximumRows) fail(400, '每份暂存最多包含30项工作');
  const ids = new Set();
  return { sourceText, rows: rows.map(row => {
    // 个人草稿保留待修改的人时，提交为日报时再校验业务范围。
    if (!row || !rowId(row.id) || ids.has(row.id) || !workId(row.workId)
      || typeof row.description !== 'string' || row.description.length > maximumText
      || (row.hours !== null && !Number.isFinite(row.hours))) fail(400, '请核对工作条目和实际投入人时');
    ids.add(row.id);
    return { id: row.id, workId: row.workId, description: row.description, hours: row.hours };
  }) };
}

const digits = '零一二三四五六七八九';
function numeral(text) {
  if (/^\d+(?:\.\d+)?$/u.test(text)) return Number(text);
  const chinese = text.replaceAll('两', '二').replaceAll('〇', '零');
  if (chinese === '半') return 0.5;
  const [whole, decimal] = chinese.split('点');
  const digitValue = value => value.length === 1 ? digits.indexOf(value) : -1;
  const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/u.exec(whole);
  const value = tens ? (tens[1] ? digitValue(tens[1]) : 1) * 10 + (tens[2] ? digitValue(tens[2]) : 0) : digitValue(whole);
  if (value < 0 || (decimal !== undefined && !/^[零一二三四五六七八九]+$/u.test(decimal))) return NaN;
  return value + (decimal ? Number(`0.${[...decimal].map(digitValue).join('')}`) : 0);
}

function sourcedHours(source, quote, duration, used) {
  if (typeof quote !== 'string' || typeof duration !== 'string' || !quote.includes(duration) || !duration.trim()) return null;
  const match = /^([\d.零〇一二两三四五六七八九十点半]+)\s*(?:个\s*)?(小时|人时|分钟|h)(半)?$/iu.exec(duration.trim());
  if (!match) return null;
  const amount = numeral(match[1]) + (match[3] ? 0.5 : 0);
  const hours = match[2] === '分钟' ? Number((amount / 60).toFixed(4)) : amount;
  if (!validHours(hours)) return null;
  const offset = quote.indexOf(duration);
  if (quote.indexOf(duration, offset + duration.length) !== -1) return null;
  for (let start = source.indexOf(quote); start >= 0; start = source.indexOf(quote, start + quote.length)) {
    const position = start + offset;
    const prefix = source.slice(Math.max(0, position - 8), position);
    const suffix = source.slice(position + duration.length, position + duration.length + 4);
    if (/(?:[\d.零〇一二两三四五六七八九十点\-—~～至到]|预计(?:投入|用时)?|计划(?:投入|用时)?|还需|至少|最多|大约|约)\s*$/u.test(prefix)
      || /^(?:\s*(?:到|至|[-—~～]|左右|以上|以内|半))/u.test(suffix)) continue;
    if (!used.has(position)) { used.add(position); return hours; }
  }
  return null;
}

export function createWorkReportWorkspace({ store, canRead, canWrite, submitWorkLog, runtimeOptions }) {
  const { run = runCoreMindJson, ...options } = runtimeOptions ?? {};
  store.db.exec(`CREATE TABLE IF NOT EXISTS work_report_drafts (
    username TEXT NOT NULL REFERENCES users(username), workday TEXT NOT NULL, json TEXT NOT NULL,
    PRIMARY KEY (username, workday)
  )`);
  const findDraft = store.db.prepare('SELECT json FROM work_report_drafts WHERE username=? AND workday=?');
  const saveDraft = store.db.prepare(`INSERT INTO work_report_drafts(username,workday,json) VALUES(?,?,?)
    ON CONFLICT(username,workday) DO UPDATE SET json=excluded.json`);
  const load = (user, date) => {
    const stored = findDraft.get(user.id, date);
    return stored ? JSON.parse(stored.json) : { version: 0, sourceText: '', rows: [], updatedAt: null, receipts: [] };
  };
  const save = (user, date, draft) => saveDraft.run(user.id, date, JSON.stringify({ ...draft, version: draft.version + 1, updatedAt: new Date().toISOString() }));

  const reportingPerson = (user, records) => records.find(item => item.id === user.personId && live(item) && isA(item.type, 'Person'));

  function scope(user, date, records, person = reportingPerson(user, records)) {
    if (user.role === 'viewer' || !person) fail(403, '请使用本人填报账号办理');
    const byId = new Map(records.map(item => [item.id, item]));
    const taskIds = new Set(dailyTaskIds(user, records, canWrite));
    const statusOf = item => byId.get(item.data.currentStatus)?.data.nameZh;
    const assigned = new Set(records.filter(item => item.type === 'WorkAllocation' && live(item) && item.data.workAssignee === person.id
      && statusOf(item) === '已生效' && item.data.effectiveFrom <= date && date < item.data.effectiveTo
      && canRead(user, item, records)).map(item => item.data.workFor));
    const candidates = records.filter(item => live(item) && item.type !== 'ActionExecution' && isA(item.type, 'Activity') && canRead(user, item, records)
      && (assigned.has(item.id) || (isA(item.type, 'Task') ? taskIds.has(item.id)
        : !['Approval', 'Review'].includes(item.type) && (item.data.ownedBy === person.id || asList(item.data.participatedBy).includes(person.id))))
      && canWrite(user, { id: '', type: 'WorkLog', data: { workFor: item.id, workAssignee: person.id, ownedBy: person.id } }, records));
    return { person, candidates, statusOf };
  }

  function view(user, date, records = store.records()) {
    const { person, candidates, statusOf } = scope(user, date, records);
    const { receipts, ...draft } = load(user, date);
    return { date, person: { id: person.id, name: person.data.nameZh || user.name },
      candidates: candidates.map(item => ({ id: item.id, type: item.type, name: item.data.nameZh || catalog.classes[item.type].name })),
      draft, submittedRowIds: receipts.map(receipt => receipt.rowId),
      submitted: records.filter(item => item.type === 'WorkLog' && live(item) && item.data.workAssignee === person.id
        && item.data.reportedDate === date && canRead(user, item, records)).map(item => ({ id: item.id,
        name: item.data.nameZh || item.id, workId: item.data.workFor, status: statusOf(item) || '草稿',
        description: item.data.description || '', hours: item.data.effortValue ?? null })) };
  }

  function update(user, input) {
    const date = reportDate(input.date);
    store.transaction(() => {
      scope(user, date, store.records());
      const previous = load(user, date);
      checkVersion(previous, input.version);
      const next = draftInput(input);
      if (next.rows.some(row => previous.receipts.some(receipt => receipt.rowId === row.id))) fail(409, '有工作条目已提交，请重新打开此日报');
      save(user, date, { ...previous, ...next });
    });
    return view(user, date);
  }

  async function organize(user, input, execute = run, currentUser = () => user) {
    const date = reportDate(input.date);
    const { candidates, draft } = view(user, date);
    checkVersion(draft, input.version);
    const source = input.sourceText;
    if (typeof source !== 'string' || !source.trim() || source.length > maximumText) fail(400, '请填写1至6000字的原始工作记录');
    const preferred = candidates.find(item => item.id === input.preferredWorkId);
    const review = () => {
      const actor = currentUser();
      if (actor?.id !== user.id || actor.personId !== user.personId) fail(401, '请重新登录后填报');
      const latest = view(actor, date);
      checkVersion(latest.draft, input.version);
      return latest.candidates;
    };
    currentAssistantStream()?.setPreviewCheck(() => JSON.stringify(review()) === JSON.stringify(candidates));
    currentAssistantUsage()?.recordStep('已查找当天可以填报的工作', { source: `${date} 的本人工作和本次填写的原文`,
      path: candidates.length ? '本人 → 当天可填报的活动' : undefined,
      action: '按本人在这一天可填报的范围筛选归属', result: candidates.length ? `有 ${candidates.length} 项工作可供匹配。` : '没有可匹配的工作归属。' });
    const { value } = await execute({ assistantId: 'employee-work-report', sessionId: randomUUID(),
      systemPrompt: '把员工的原始工作记录按不同工作整理成可核对的中文条目，保留原文里的进度、待办和阻塞。只返回 JSON 对象 {"rows":[{"workId":可选归属ID或null,"description":"正文","sourceQuote":"包含该项实际工作的连续原文","duration":"原文的实际时长表达或空字符串"}]}。归属仅从已给候选选，不能确定或名称重合时给 null。没有注明单项实际工时、只说上午下午、预计或合计时，duration 为空。不要拆分或推算工时，原文片段须逐字引用。每条只包含该项内容，最多30条。',
      input: { sourceText: source, candidates, preferredWorkId: preferred?.id ?? null },
    }, options);
    const latest = review();
    if (!Array.isArray(value?.rows) || !value.rows.length || value.rows.length > maximumRows
      || value.rows.some(item => typeof item?.description !== 'string' || !item.description.trim() || item.description.length > maximumText
        || typeof item.sourceQuote !== 'string' || !item.sourceQuote.trim() || !source.includes(item.sourceQuote))) {
      fail(502, '本次未整理出可核对的工作条目，请保留原文后重试');
    }
    const used = new Set();
    const rows = value.rows.map(item => {
      const candidate = latest.find(row => row.id === item.workId);
      const unique = candidate && (candidate.id === preferred?.id || latest.filter(row => row.name === candidate.name).length === 1);
      return { id: randomUUID(), workId: unique ? candidate.id : null, description: item.description.trim(),
        hours: sourcedHours(source, item.sourceQuote, item.duration, used) };
    });
    currentAssistantUsage()?.recordStep('已逐条核对工作归属和工时', {
      source: '本人工作原文和当天可填报的工作', path: rows.some(row => row.workId) ? '工作条目 → 当天可填报的工作' : undefined,
      action: '核对每条描述引用的原句；按已选或唯一匹配的工作确定归属，仅从原句换算明确时长',
      result: `整理出 ${rows.length} 条，${rows.filter(row => !row.workId).length} 条待选归属，${rows.filter(row => row.hours === null).length} 条待填工时。`,
    });
    return { rows };
  }

  function submit(user, input) {
    const date = reportDate(input.date);
    const { rowIds } = input;
    if (!Array.isArray(rowIds) || !rowIds.length || rowIds.length > maximumRows || rowIds.some(id => !rowId(id))
      || new Set(rowIds).size !== rowIds.length) fail(400, '请选择要提交的工作条目');
    scope(user, date, store.records());
    const initial = load(user, date);
    if (!rowIds.every(id => initial.receipts.some(receipt => receipt.rowId === id))) checkVersion(initial, input.version);
    const results = rowIds.map(id => {
      const expected = initial.rows.find(item => item.id === id);
      try {
        return store.transaction(() => {
          const draft = load(user, date);
          const saved = draft.receipts.find(receipt => receipt.rowId === id);
          if (saved) return saved;
          const row = draft.rows.find(item => item.id === id);
          if (!row) fail(400, '该条目不在此日的填报草稿中');
          if (!expected || row.workId !== expected.workId || row.description !== expected.description || row.hours !== expected.hours) {
            fail(409, '此条工作已更新，请重新载入日报后提交');
          }
          const records = store.records();
          const { candidates } = scope(user, date, records);
          const work = candidates.find(item => item.id === row.workId);
          if (!work) fail(422, '请选择此日可填报的工作');
          if (!row.description.trim() || !validHours(row.hours)) fail(422, '请填写工作内容和大于0且不超过24的实际投入人时');
          const recordId = submitWorkLog(records, user, { nameZh: `${date} · ${work.data.nameZh || work.id}`,
            description: row.description.trim(), workFor: work.id, workAssignee: user.personId,
            effortValue: row.hours, effortUnit: 'person-hour', reportedDate: date });
          const receipt = { rowId: id, recordId };
          save(user, date, { ...draft, rows: draft.rows.filter(item => item.id !== id), receipts: [...draft.receipts, receipt] });
          return receipt;
        });
      } catch (error) {
        if (error.status === 401 || !((error.status >= 400 && error.status < 500) || error.name === 'ValidationError')) throw error;
        return { rowId: id, error: error.message };
      }
    });
    return { ...view(user, date), results };
  }

  function taskIds(user, records) {
    const person = reportingPerson(user, records);
    if (user.role === 'viewer' || !person) return [];
    return scope(user, shanghaiDate(), records, person).candidates.filter(item => isA(item.type, 'Task')).map(item => item.id);
  }

  return { view: (user, date) => view(user, reportDate(date)), taskIds, update, organize, submit };
}
