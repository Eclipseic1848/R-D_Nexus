import { randomUUID } from 'node:crypto';

// 原始记录来自 JSON，嵌套的关联数组等也不能被下一次请求改写。
function freezeJson(value) {
  if (!value || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) freezeJson(value[key]);
  return Object.freeze(value);
}

export function createWorkspaceSnapshotReader(db, previewVersion, indexedRecords) {
  const load = () => freezeJson({ id: randomUUID(), records: indexedRecords() });
  let version, snapshot;
  return () => {
    // 事务内必须看到未提交的变更，回滚后不能沿用这份数据。
    if (db.isTransaction) return load();
    // 复用当前连接的写入计数和 SQLite 的外部提交版本。权限和待办仍逐请求计算。
    const current = previewVersion.get('');
    if (!version || current.local !== version.local || current.external !== version.external) {
      snapshot = load();
      version = current;
    }
    return snapshot;
  };
}
