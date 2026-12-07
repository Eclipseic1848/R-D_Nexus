const statusNames = new Map([['draft', '草稿'], ['submitted', '待发布'], ['published', '已发布'], ['withdrawn', '已撤回']]);

export function knowledgePublicationStatus(entry: { status?: string; archive?: unknown; active?: boolean }) {
  if (entry.archive) return '已归档';
  if (entry.status === 'published' && entry.active !== undefined) {
    return entry.active ? '已发布 · 当前生效' : '已发布 · 历史版本';
  }
  return statusNames.get(entry.status ?? '') ?? '';
}
