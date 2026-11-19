import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const directory = resolve(root, 'data/backups');
mkdirSync(directory, { recursive: true });
const target = resolve(directory, `workspace-${new Date().toISOString().replaceAll(':', '-')}.sqlite`);
const database = new DatabaseSync(resolve(root, 'data/workspace.sqlite'), { readOnly: true });
try {
  await backup(database, target);
  const check = new DatabaseSync(target, { readOnly: true });
  const result = check.prepare('PRAGMA integrity_check').get();
  if (result.integrity_check !== 'ok') throw new Error('备份完整性检查失败');
  console.log(`备份完成：${target}`);
  console.log(`包含 ${check.prepare('SELECT COUNT(*) AS count FROM records').get().count} 条业务记录及全部账户、附件和审计。`);
  check.close();
} finally { database.close(); }
