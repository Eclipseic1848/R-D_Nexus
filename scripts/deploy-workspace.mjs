import { randomUUID } from 'node:crypto';
import { access, chmod, chown, readdir, realpath, rename, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { deploymentHoldPath } from '../server/deployment/deployment-hold.mjs';
import { restoreWork } from './backup/work-backup.mjs';

function databaseVersion(directory) {
  const db = new DatabaseSync(resolve(directory, 'work.sqlite'), { readOnly: true });
  try {
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('工作库完整性检查失败');
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally { db.close(); }
}

async function setOwner(directory, uid, gid) {
  await chown(directory, uid, gid);
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, item.name);
    if (item.isDirectory()) await setOwner(path, uid, gid);
    else await chown(path, uid, gid);
  }
}

export async function restoreCompatibleWorkspace(workDirectory, snapshotDirectory) {
  const live = await realpath(workDirectory);
  const expected = databaseVersion(snapshotDirectory);
  let current;
  try { current = databaseVersion(live); } catch { /* 不可读取的库需要保留并从已校验的快照恢复。 */ }
  if (current === expected) return null;

  const id = randomUUID();
  const restored = resolve(dirname(live), 'work-restoring-' + id);
  const preserved = resolve(dirname(live), 'work-preserved-' + id);
  const owner = await stat(live);
  // 恢复目录先通过校验，CoreMind 会话按最终的工作路径写入。
  await restoreWork(snapshotDirectory, restored, workDirectory);
  if (databaseVersion(restored) !== expected) throw new Error('恢复库结构版本与快照不一致');
  if (process.platform !== 'win32') await setOwner(restored, owner.uid, owner.gid);
  await chmod(restored, owner.mode & 0o777);
  await rename(live, preserved);
  try { await rename(restored, live); }
  catch (error) {
    await rename(preserved, live);
    throw error;
  }
  return preserved;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [work, snapshot] = process.argv.slice(2);
  if (!work || !snapshot) throw new Error('请指定当前工作库目录和发布前快照。');
  await access(deploymentHoldPath(work));
  const preserved = await restoreCompatibleWorkspace(work, snapshot);
  console.log(preserved ? '回退快照已恢复。已迁移的工作库保留在 ' + preserved : '旧版兼容当前工作库，保留现有数据。');
}
