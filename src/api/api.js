import { knowledgePublicationStatus } from '../../shared/knowledge/knowledge-status.ts';
import { readAssistantStream } from '../assistants/assistant-stream.mjs';
export { formatIndicatorValue } from '../../shared/operations/indicator-format.mjs';

export async function api(path, body, method = 'POST') {
  return requestApi(path, body, method);
}

export function getApi(path, signal) {
  return requestApi(path, undefined, 'GET', undefined, true, signal);
}

export function streamApi(path, body, callbacks) {
  return requestApi(path, body, 'POST', callbacks);
}

export function exportRecordList(ids, fields, scope) {
  return requestApi('/export', { ids, fields, scope }, 'POST', undefined, true);
}

async function requestApi(path, body, method, stream, readOnly = false, signal = stream?.signal) {
  const hasBody = body !== undefined;
  const unavailable = hasBody && !readOnly ? '暂未收到办理结果，请检查网络后重试。' : '暂时无法读取，请检查网络后重试。';
  let response;
  try {
    response = await fetch(`/api${path}`, hasBody ? {
      method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(stream && { Accept: 'text/event-stream' }) },
      body: JSON.stringify(body), signal,
    } : { credentials: 'same-origin', signal });
  } catch {
    signal?.throwIfAborted();
    throw new Error(unavailable);
  }
  if (stream && response.ok) {
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream' || !response.body) {
      throw new Error('未收到助手的实时答复，请刷新页面后重试。');
    }
    stream.onOpen?.(response.headers.get('X-Request-Id'));
    return readAssistantStream(response.body, stream);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data == null) {
    const message = data?.error?.message || data?.error || data?.message
      || (response.status === 401 ? '登录已失效，请重新登录。' : unavailable);
    throw Object.assign(new Error(message), { status: response.status, details: data?.details });
  }
  return data;
}

export function newRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function previousCalendarDate(value) {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

const testOutcomes = new Map([['pass', '通过'], ['fail', '未通过'], ['blocked', '受阻'], ['notrun', '未执行']]);

export function formatTestOutcome(value) {
  return testOutcomes.get(String(value).toLowerCase()) ?? value;
}

export function download(name, content, type = 'application/json;charset=utf-8') {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type })); link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function csv(rows) {
  return '\ufeff' + rows.map(row => row.map(value => {
    let text = String(value ?? '');
    if (/^[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n');
}

export function isA(catalog, type, expected) {
  const seen = new Set();
  while (type && !seen.has(type)) { if (type === expected) return true; seen.add(type); type = catalog.classes[type]?.parent; }
  return false;
}

// 基础档案与内部系统记录没有流转状态，不显示默认“草稿”。
const baseTypes = new Set(['Person', 'Organization', 'OrganizationalUnit', 'Team', 'Position', 'RoleDefinition',
  'TimePeriod', 'ControlledConcept', 'Environment', 'Entity', 'SourceSystem', 'DataSource', 'SourceNamespace',
  'SourceRecord', 'EntityReference', 'PermissionPolicy', 'AccessGrant', 'ActionDefinition', 'ActionExecution',
  'StateRecord', 'AuditRecord']);
export const showsWorkflowStatus = type => !baseTypes.has(type);
export const titleOf = record => record?.data?.nameZh || record?.id || '未填写';
export function workflowStatus(record, statusRecord) {
  if (!record || !showsWorkflowStatus(record.type)) return '';
  if (record.knowledgeLibrary) return knowledgePublicationStatus(record.knowledgeLibrary);
  if (statusRecord && !statusRecord.deleted) return titleOf(statusRecord);
  return record.frozen ? '已冻结' : '草稿';
}
const shanghaiClock = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

export function shanghaiDateTime(value) {
  if (value == null || value === '') return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = Object.fromEntries(shanghaiClock.formatToParts(date).map(part => [part.type, part.value]));
  const milliseconds = date.getUTCMilliseconds();
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${milliseconds ? `.${String(milliseconds).padStart(3, '0')}` : ''}`;
}

export function shanghaiDate(value = new Date()) {
  return typeof value === 'string' && dateOnly.test(value) ? value : shanghaiDateTime(value).slice(0, 10);
}

export function shanghaiInstant(value) {
  const wallTime = Date.parse(`${value}Z`);
  const offsetAt = instant => Date.parse(`${shanghaiDateTime(instant)}Z`) - instant;
  const estimate = wallTime - offsetAt(wallTime);
  return new Date(wallTime - offsetAt(estimate)).toISOString();
}

export function dateText(value) {
  if (typeof value === 'string' && dateOnly.test(value)) return value;
  return shanghaiDateTime(value).slice(0, 19).replace('T', ' ') || '未填写';
}

export function formatMappingStatus(value) {
  return ({ Proposed: '待核对', Confirmed: '已确认', Rejected: '未采用' })[value] || value;
}

export function edgesOf(records, catalog) {
  const visible = new Set(records.map(r => r.id));
  return records.flatMap(record => Object.entries(record.data).flatMap(([key, value]) => {
    if (!catalog.relations[key] || key === 'currentStatus' && !showsWorkflowStatus(record.type)) return [];
    return (Array.isArray(value) ? value : value ? [value] : []).filter(id => visible.has(id)).map(target => ({ source: record.id, target, key, label: catalog.relations[key].name }));
  }));
}
