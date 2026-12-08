import { catalog } from '../ontology/catalog.mjs';
import { isSensitivePersonnelRecord } from '../organization/organization-access.ts';
import { validCalendarDate } from '../../shared/time/time.mjs';
import { redactSensitiveText } from 'coremind-ai/internal';

export function businessPeriod(from, through) {
  if (!validCalendarDate(from) || !validCalendarDate(through)) return '';
  return from === through ? from : from + ' 至 ' + through;
}

export function queryOutcome(title, data) {
  if (data == null) return '本次查询未完成';
  if (data.error) return '查询条件需要核对';
  if (data.found === false) return '没有找到可核对的资料';
  return title.replace(/^正在/u, '已');
}

// 归属可能在办理期间变更。实时显示筛选动作和页内统计，具体名称随复核后的答复送达。
export function scopedQueryPreview(tool, data, details) {
  if (!data || data.error || data.found === false) return;
  const action = {
    find_center_records: '按当前岗位和本轮条件查找业务档案。',
    search_business_records: '按当前岗位和本轮条件查找业务档案。',
    read_my_inbox: '按本轮条件筛选自己的待办和提醒。',
    read_center_record: '查看选定记录的业务字段和前后关联。',
    read_business_record: '查看选定记录的业务字段和前后关联。',
    search_center_knowledge: '按本轮问题匹配有权查看的知识段落。',
    read_managed_project_cost: '按查询期间核对本人负责项目的成本和预算。',
    read_application_followup: '核对本岗位在办申报的回执和待答复通知。',
    read_test_request_progress: '从当前可以查看的提测单查用例和执行结果。',
  }[tool];
  if (!action) return;
  const count = data.records?.length ?? data.items?.length;
  const result = count !== undefined ? '本页查到 ' + count + ' 条记录。'
    : tool === 'read_managed_project_cost' ? '得到 ' + data.totals.length + ' 组币种汇总。'
      : tool === 'search_center_knowledge' ? undefined : details.result;
  return { source: details.source, action, ...(result && { result }) };
}

export function groupedPaths(paths) {
  const groups = new Map();
  for (const { kind, id, text } of paths.filter(Boolean)) {
    const group = groups.get(kind) ?? { text, ids: new Set() };
    group.ids.add(id);
    groups.set(kind, group);
  }
  return [...groups.values()].map(({ text, ids }) => text + (ids.size > 1 ? '（这一类共 ' + ids.size + ' 条）' : '')).join('。') || undefined;
}

export function resourcePaths(data, bookings, calibrations, link) {
  return groupedPaths([
    ...bookings.flatMap(row => [link(data.resource.id, '查到预约', row.id), row.beneficiary && link(row.id, '查到使用方', row.beneficiary.id)]),
    ...calibrations.flatMap(row => [link(data.resource.id, '查到校准记录', row.id), ...row.evidence.map(ref => link(row.id, '查到校准依据', ref.id))]),
    ...(data.resource.related ?? []).map(row => link(data.resource.id, '查到关联资源', row.id)),
  ]);
}

export function queryEvidence(visible, depend) {
  function name(id) {
    const row = visible.get(id);
    if (!row || isSensitivePersonnelRecord(row.type)) return '';
    const value = row.data?.nameZh;
    if (typeof value !== 'string' || value === id || !value.trim() || value.length > 70
      || /[\r\n<>{}`=\\]|\b(?:bearer|sk-)|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu.test(value)) return '';
    if (/\S+@\S+\.\S+|(?:密码|口令|令牌|密钥|私钥|薪酬|薪资|工资)[^。]*[：:\d]/u.test(value) || redactSensitiveText(value) !== value) return '';
    depend(id);
    return '「' + value.trim() + '」';
  }
  function relationPath(id, related) {
    const source = visible.get(id);
    if (!source || isSensitivePersonnelRecord(source.type)) return;
    const start = name(id) || '这条记录';
    const paths = [];
    for (const { id: otherId, relations } of related) {
      const other = visible.get(otherId);
      if (!other || isSensitivePersonnelRecord(other.type)) continue;
      for (const [from, to, reverse] of [[source, other, false], [other, source, true]]) {
        for (const [key, value] of Object.entries(from.data)) {
          const relation = catalog.relations[key]?.name;
          if (!relation || !relations.includes(relation) || ![value].flat().includes(to.id)) continue;
          const end = name(otherId) || (catalog.classes[other.type]?.name ?? '关联记录');
          depend(otherId);
          paths.push({ kind: key + reverse, id: otherId, text: '从' + start + (reverse ? '反查“' : '沿“') + relation + '”找到' + end });
        }
      }
    }
    if (paths.length) depend(id);
    return groupedPaths(paths);
  }
  function link(from, verb, to) {
    const a = visible.get(from), b = visible.get(to);
    if (!a || !b || isSensitivePersonnelRecord(a.type) || isSensitivePersonnelRecord(b.type)) return;
    const start = name(from) || catalog.classes[a.type]?.name;
    const end = name(to) || catalog.classes[b.type]?.name;
    if (!start || !end) return;
    depend(from);
    depend(to);
    return { kind: verb, id: from + '/' + to, text: '从' + start + verb + end };
  }
  return { name, relationPath, link };
}
