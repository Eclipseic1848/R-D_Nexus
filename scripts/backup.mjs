import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupWork } from './backup/work-backup.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [mode, destination] = process.argv.slice(2);
if (mode) {
  if (mode !== '--work' || !destination) throw new Error('请使用 --work 指定新的正式工作库备份目录');
  const target = await backupWork(resolve(root, process.env.RD_NEXUS_DATA_DIR || 'data'), destination);
  console.log(`正式工作库备份完成：${target}`);
} else {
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
}
