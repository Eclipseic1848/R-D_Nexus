import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, lstat, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { planDirectories, removeDirectories } from './release-directory-retention.mjs';

const backupName = /^\d{8}-\d{6}$/u;
const commitHash = /^[0-9a-f]{40}$/u;
const markerName = 'release-backup.json';
const restoreInputs = [['manifest.json', false], ['work.sqlite', false], ['coremind', true], ['hindsight.dump', false]];

async function optionalStat(path) {
  try { return await lstat(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function backupRoot(path) {
  if (!isAbsolute(path) || basename(path) !== 'backups' || await realpath(path) !== path || !(await lstat(path)).isDirectory()) {
    throw new Error('请选择正式备份根目录');
  }
  return path;
}

async function backupDirectory(root, path) {
  if (dirname(path) !== root || !backupName.test(basename(path)) || await realpath(path) !== path || !(await lstat(path)).isDirectory()) {
    throw new Error('正式发布备份目录无效');
  }
  return path;
}

function releaseRecord(release, previous) {
  if (typeof release !== 'string' || typeof previous !== 'string' ||
      !commitHash.test(release) || !commitHash.test(previous) || release === previous) {
    throw new Error('发布和回滚版本需分别提供完整提交号');
  }
  return { version: 1, release, previous };
}

async function readMarker(path) {
  const marker = join(path, markerName);
  const info = await optionalStat(marker);
  if (!info) return null;
  if (!info.isFile()) throw new Error('正式发布备份登记文件无效：' + basename(path));
  const entry = JSON.parse(await readFile(marker, 'utf8'));
  if (entry?.version !== 1) throw new Error('正式发布备份登记版本无效：' + basename(path));
  return releaseRecord(entry.release, entry.previous);
}

async function restoreInputState(path) {
  const state = [];
  for (const [name, directory] of restoreInputs) {
    const info = await optionalStat(join(path, name));
    if (!info || (directory ? !info.isDirectory() : !info.isFile() || info.size === 0)) {
      throw new Error('正式回滚备份缺少可用的 ' + name + '：' + basename(path));
    }
    state.push([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
  }
  return state;
}

export async function recordReleaseBackup(backups, snapshot, release, previous) {
  const root = await backupRoot(backups);
  const path = await backupDirectory(root, snapshot);
  const entry = releaseRecord(release, previous);
  await restoreInputState(path);
  const existing = await readMarker(path);
  if (existing) {
    if (!isDeepStrictEqual(existing, entry)) throw new Error('已登记的正式发布与本次提交不一致：' + basename(path));
    return;
  }
  const staging = join(path, '.' + markerName + '.' + randomUUID());
  await writeFile(staging, JSON.stringify(entry) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  try {
    await link(staging, join(path, markerName));
  } catch (error) {
    if (error.code !== 'EEXIST' || !isDeepStrictEqual(await readMarker(path), entry)) throw error;
  } finally {
    await unlink(staging);
  }
}

async function requireActiveRelease(root, expected, hold) {
  if (await optionalStat(hold) || await realpath(join(root, '..', 'current')) !== expected) {
    throw new Error('正式站正在维护或运行版本已变更，保留回滚备份。');
  }
}

async function requireNoMounts(snapshots) {
  if (process.platform !== 'linux') return;
  const info = await readFile('/proc/self/mountinfo', 'utf8');
  for (const line of info.trimEnd().split('\n')) {
    const mount = line.split(' ')[4].replace(/\\([0-7]{3})/gu, (_, value) => String.fromCharCode(Number.parseInt(value, 8)));
    if (snapshots.some(path => mount === path || mount.startsWith(path + sep))) {
      throw new Error('旧备份目录中存在挂载点，保留回滚备份。');
    }
  }
}

function verifyBackups(paths) {
  const script = fileURLToPath(new URL('./backup/verify-release-backups.sh', import.meta.url));
  execFileSync('bash', [script, ...paths], { stdio: 'inherit' });
}

async function listBackups(backups, expected, hold) {
  const root = await backupRoot(backups);
  if (!isAbsolute(expected) || !isAbsolute(hold) || !commitHash.test(basename(expected)) ||
      expected !== join(root, '..', 'releases', basename(expected)) || await realpath(expected) !== expected) {
    throw new Error('请选择本次正式发布目录和维护标记');
  }
  await requireActiveRelease(root, expected, hold);
  const found = [];
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (!item.isDirectory() || !backupName.test(item.name)) continue;
    const path = await backupDirectory(root, join(root, item.name));
    const marker = await readMarker(path);
    if (marker) found.push({ path, marker });
  }
  found.sort((a, b) => a.path.localeCompare(b.path));
  return { root, found };
}

export async function pruneReleaseBackups(backups, expected, hold, verify = verifyBackups) {
  const { root, found } = await listBackups(backups, expected, hold);
  const retained = found.slice(-3);
  if (retained.length < 3) return { retained: retained.map(({ path }) => basename(path)), removed: [], verified: false };
  if (retained.at(-1).marker.release !== basename(expected)) throw new Error('当前正式发布尚未登记回滚备份');
  const paths = retained.map(({ path }) => path);
  const inputs = await Promise.all(paths.map(restoreInputState));
  try { await verify(paths); }
  catch (error) { throw new Error('最近三份正式发布备份恢复验证失败，已保留全部备份。', { cause: error }); }
  await requireActiveRelease(root, expected, hold);
  for (const [index, { path, marker }] of retained.entries()) {
    await backupDirectory(root, path);
    if (!isDeepStrictEqual(await readMarker(path), marker) || !isDeepStrictEqual(await restoreInputState(path), inputs[index])) {
      throw new Error('恢复验证后保留快照已变更，保留回滚备份。');
    }
  }
  const older = found.slice(0, -3);
  await requireNoMounts(older.map(({ path }) => path));
  for (const { path, marker } of older) {
    await requireActiveRelease(root, expected, hold);
    await backupDirectory(root, path);
    if (!isDeepStrictEqual(await readMarker(path), marker)) throw new Error('正式发布备份登记已变更：' + basename(path));
    await rm(path, { recursive: true });
  }
  return { retained: paths.map(path => basename(path)), removed: older.map(({ path }) => basename(path)), verified: true };
}

async function maintainDirectories([backups, expected, hold], verified) {
  const { root, found } = await listBackups(backups, expected, hold);
  const recent = found.slice(-3);
  if (verified && !isDeepStrictEqual(verified, recent.map(({ path }) => basename(path)))) {
    throw new Error('回滚备份已变化，保留发布目录。');
  }
  const plan = await planDirectories(expected, recent.map(item => item.marker));
  console.log('发布目录清单 ' + JSON.stringify({ keep: plan.keep, remove: plan.remove.map(item => basename(item.path)) }));
  if (!verified) return;
  await requireNoMounts(plan.remove.map(item => item.path));
  const removed = await removeDirectories(plan, async () => {
    await requireActiveRelease(root, expected, hold);
    for (const { path, marker } of recent) {
      if (!isDeepStrictEqual(marker, await readMarker(path))) throw new Error('回滚登记已变更，停止清理。');
    }
  });
  console.log('已清理旧发布目录 ' + removed + ' 个。');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'record' && args.length === 4) {
      await recordReleaseBackup(...args);
    } else if (command === 'plan' && args.length === 3) {
      await maintainDirectories(args, null);
    } else if (command === 'prune' && args.length === 3) {
      const result = await pruneReleaseBackups(...args);
      console.log(result.verified
        ? '已通过隔离恢复验证并保留正式回滚备份 ' + result.retained.join('、') + '。已清理旧正式备份 ' + result.removed.length + ' 份。'
        : '已登记的正式回滚备份不足三份，保留现有备份。');
      if (result.verified) await maintainDirectories(args, result.retained);
    } else {
      throw new Error('请使用 record 指定备份根目录、快照、新旧提交，或使用 prune 指定备份根目录、正式发布目录和维护标记。');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
