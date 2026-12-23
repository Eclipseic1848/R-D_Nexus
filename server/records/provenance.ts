import { randomUUID } from 'node:crypto';

type RecordIdentity = { id: string; type: string; frozen: boolean; data: Record<string, unknown> };
type RecordEntry = RecordIdentity & {
  version: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
};
type SourceContext = {
  user: { id: string; name: string };
  action: string;
  requestId?: string;
  importFile?: string;
};

const channels = {
  entry: { name: '页面登记', activity: '在业务页面登记' },
  import: { name: '文件导入', activity: '导入业务记录' },
  assistant: { name: '智能体结果确认', activity: '确认并保存智能体结果' },
  workflow: { name: '业务办理', activity: '办理业务时生成' },
  setup: { name: '工作库初始化', activity: '初始化工作库时登记' },
} as const;
type Channel = keyof typeof channels;
const sourceId = (channel: string) => `RD-SOURCE-${channel.toUpperCase()}`;
const sourceIds = new Set(Object.keys(channels).map(sourceId));
const auditTypes = new Set(['ActionDefinition', 'ActionExecution', 'AuditRecord', 'Approval', 'Decision', 'StateRecord']);
const assistantActions = new Set(['assistant.confirm', 'requirement.analysis.confirm', 'project.plan.confirm', 'product.version.plan.confirm', 'procurement.prepare', 'application.follow-up.save', 'quote.prepare', 'governance.review.save']);

export function isRegisteredRecordSource(record?: RecordIdentity) {
  return !!record && record.type === 'SourceRecord' && record.frozen && record.id.startsWith('RD-ORIGIN-')
    && typeof record.data.sourceKey === 'string' && record.data.isSynthetic === false
    && typeof record.data.sourceOfRecord === 'string' && sourceIds.has(record.data.sourceOfRecord);
}

const traceSubject = new Map([
  ['ActionExecution', 'aboutEntity'], ['AuditRecord', 'auditFor'], ['StateRecord', 'stateOf'],
  ['Approval', 'reviews'], ['Decision', 'decisionAbout'],
]);

// 仅在本次读取中沿办理对象传播批次封存。共享办理、负责人、附件和外部来源不跟随封存。
export function applyBatchArchives(records: RecordEntry[], batch: Set<string>) {
  if (!batch.size) return;
  const traces = records.filter(row => traceSubject.has(row.type) || isRegisteredRecordSource(row));
  let previousSize;
  do {
    previousSize = batch.size;
    for (const row of traces) {
      if (batch.has(row.id)) continue;
      const subject = row.data[traceSubject.get(row.type) ?? 'sourceKey'];
      const ids = Array.isArray(subject) ? subject : [subject];
      if (ids.length && ids.every(id => batch.has(id))) batch.add(row.id);
    }
  } while (batch.size !== previousSize);
  for (const row of records) if (batch.has(row.id)) row.archived = true;
}

export function isBuiltInSourceChannel(record: RecordIdentity) {
  return record.type === 'DataSource' && record.frozen
    && Object.keys(channels).some(channel => record.id === sourceId(channel) && record.data.sourceNamespace === `rd-nexus/${channel}`);
}

export function isRegisteredSourceCatalog(record: RecordIdentity) {
  return isRegisteredRecordSource(record) || isBuiltInSourceChannel(record);
}

export function recordDataForImportComparison(data: Record<string, unknown>, byId: ReadonlyMap<string, RecordIdentity>) {
  const { isSynthetic, sourcedFrom, ...business } = data;
  const sources = Array.isArray(sourcedFrom)
    ? sourcedFrom.filter(id => !isRegisteredRecordSource(byId.get(id)))
    : sourcedFrom;
  return sources == null || (Array.isArray(sources) && sources.length === 0) ? business : { ...business, sourcedFrom: sources };
}

function channelFor(type: string, action: string): Channel {
  if (action === 'workspace.initialize') return 'setup';
  if (auditTypes.has(type)) return 'workflow';
  if (action === 'record.create') return 'entry';
  if (action === 'import') return 'import';
  return assistantActions.has(action) ? 'assistant' : 'workflow';
}

function sourceEntry(type: string, id: string, data: Record<string, unknown>, at: string): RecordEntry {
  return { id, type, data: { entityId: id, isSynthetic: false, ...data }, version: 1, archived: false, frozen: true, createdAt: at, updatedAt: at };
}

function withSources(record: RecordEntry, sources: string[]) {
  const existing = record.data.sourcedFrom;
  const sourcedFrom = existing == null || Array.isArray(existing) ? [...new Set([...(existing || []), ...sources])] : existing;
  return { ...record, data: { ...record.data, isSynthetic: false, sourcedFrom } };
}

export function registerRecordSources(before: RecordEntry[], after: RecordEntry[], { user, action, importFile }: SourceContext) {
  const old = new Map(before.map(record => [record.id, record]));
  const byId = new Map(after.map(record => [record.id, record]));
  const added: RecordEntry[] = [];
  const registered = after.map(record => {
    const previous = old.get(record.id);
    if (previous === record) return record;
    if (previous) {
      const previousSources = previous.data.sourcedFrom;
      const sources = Array.isArray(previousSources) ? previousSources.filter(id => isRegisteredRecordSource(old.get(id))) : [];
      return sources.length ? withSources(record, sources) : record;
    }
    if (isRegisteredSourceCatalog(record)) return record;
    if (sourceIds.has(record.id) || record.id.startsWith('RD-ORIGIN-')) {
      throw Object.assign(new Error('此编号由工作库分配，请更换记录编号'), { status: 409 });
    }
    const channel = channelFor(record.type, action);
    const source = channels[channel];
    const systemId = sourceId(channel);
    const existingSystem = byId.get(systemId);
    if (!existingSystem) {
      const system = sourceEntry('DataSource', systemId, { nameZh: source.name, sourceNamespace: `rd-nexus/${channel}` }, record.createdAt);
      added.push(system);
      byId.set(systemId, system);
    } else if (!isBuiltInSourceChannel(existingSystem)) {
      throw Object.assign(new Error(`来源登记编号 ${systemId} 已占用，请先核对来源档案`), { status: 409 });
    }
    const id = `RD-ORIGIN-${randomUUID()}`;
    added.push(sourceEntry('SourceRecord', id, {
      nameZh: source.name,
      sourceOfRecord: systemId,
      sourceKey: record.id,
      recordedAt: record.createdAt,
      description: `${user.name}（${user.id}）${source.activity}`,
      ...(channel === 'import' && importFile && { sourceFile: importFile }),
    }, record.createdAt));
    return withSources(record, [id]);
  });
  return [...registered, ...added];
}
