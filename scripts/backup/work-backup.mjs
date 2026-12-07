import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, cp, link, lstat, mkdir, readFile, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

async function files(directory, path) {
  const stats = await lstat(resolve(directory, path));
  if (stats.isFile()) return [path];
  if (!stats.isDirectory()) throw new Error(`备份项必须是文件或目录：${path}`);
  const children = await readdir(resolve(directory, path));
  const entries = [];
  for (const child of children.sort()) entries.push(...await files(directory, `${path}/${child}`));
  return entries;
}

async function checksums(directory, sqliteName = 'work.sqlite') {
  if (!(await lstat(resolve(directory, sqliteName))).isFile()) throw new Error('工作库文件无效');
  if (!(await lstat(resolve(directory, 'coremind'))).isDirectory()) throw new Error('智能体数据目录无效');
  const result = {};
  for (const path of ['work.sqlite', ...await files(directory, 'coremind')]) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(resolve(directory, path === 'work.sqlite' ? sqliteName : path))) hash.update(chunk);
    result[path] = hash.digest('hex');
  }
  return result;
}

async function newDestination(source, destination) {
  const absolute = resolve(destination);
  const target = resolve(await realpath(dirname(absolute)), basename(absolute));
  const inner = relative(source, target);
  if (!inner || (!isAbsolute(inner) && inner !== '..' && !inner.startsWith(`..${sep}`))) throw new Error('请选择源目录之外的新目标目录');
  try {
    await mkdir(target, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('目标目录已存在，请指定新目录');
    throw error;
  }
  return target;
}

function checkDatabase(path, snapshot = false) {
  const db = new DatabaseSync(path, { readOnly: !snapshot });
  try {
    // 将备份整理为可独立移动的单文件，恢复无需原服务的 WAL。
    if (snapshot) db.exec('PRAGMA journal_mode=DELETE');
    const result = db.prepare('PRAGMA integrity_check').all();
    if (result.length !== 1 || result[0].integrity_check !== 'ok') throw new Error('工作库完整性检查失败');
  } finally { db.close(); }
}

async function relocateSessions(target, hashes, runtimeDirectory) {
  // CoreMind 1.4 按 v4 会话头的 cwd 命名内部目录，并以硬链接发布公开会话路径。
  const directoryName = cwd => `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
  for (const entry of await readdir(resolve(target, 'coremind'), { withFileTypes: true })) {
    const id = entry.name;
    if (!entry.isDirectory() || !/^[a-f0-9]{32}$/.test(id)) continue;
    const alias = `coremind/${id}/sessions/${id}.jsonl`;
    if (!Object.hasOwn(hashes, alias)) continue;
    const aliasPath = resolve(target, alias);
    const original = await readFile(aliasPath);
    const newline = original.indexOf(10);
    const splitAt = newline > 0 && original[newline - 1] === 13 ? newline - 1 : newline;
    const header = JSON.parse(original.subarray(0, splitAt < 0 ? undefined : splitAt).toString('utf8'));
    if (header.kind !== 'header' || header.version !== 4) continue;
    if (header.id !== id || typeof header.cwd !== 'string' || !Number.isFinite(header.createdAt)) {
      throw new Error(`CoreMind 会话头无法恢复：${id}`);
    }
    const filename = `${new Date(header.createdAt).toISOString().replace(/[:.]/g, '-')}_${id}.jsonl`;
    const old = `coremind/${id}/sessions/${directoryName(header.cwd)}/${filename}`;
    if (hashes[old] !== hashes[alias]) throw new Error(`CoreMind 会话内部记录与公开记录不一致：${id}`);
    const cwd = resolve(runtimeDirectory, 'coremind', id);
    const storage = resolve(dirname(aliasPath), directoryName(cwd), filename);
    const oldStorage = resolve(target, old);
    const moved = relative(oldStorage, storage) !== '';
    const suffix = splitAt < 0 ? Buffer.alloc(0) : original.subarray(splitAt);
    if (moved || header.cwd !== cwd) {
      await mkdir(dirname(storage), { recursive: true });
      const updated = Buffer.concat([Buffer.from(JSON.stringify({ ...header, cwd }), 'utf8'), suffix]);
      await writeFile(storage, updated, { flag: moved ? 'wx' : 'w' });
    }
    await unlink(aliasPath);
    await link(storage, aliasPath);
    if (moved) {
      await unlink(oldStorage);
      const oldDirectory = dirname(oldStorage);
      if (!(await readdir(oldDirectory)).length) await rmdir(oldDirectory);
    }
  }
}

export async function backupWork(sourceDirectory, destination) {
  const source = await realpath(sourceDirectory);
  const work = resolve(source, 'work.sqlite');
  if (!(await lstat(work)).isFile()) throw new Error('工作库文件无效');
  const runtime = resolve(source, 'coremind');
  const runtimeStats = await lstat(runtime).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (runtimeStats) {
    if (!runtimeStats.isDirectory()) throw new Error('智能体数据目录无效');
    await files(source, 'coremind');
  }
  const target = await newDestination(source, destination);
  const workSnapshot = resolve(target, 'work.sqlite');
  const db = new DatabaseSync(work, { readOnly: true });
  try { await backup(db, workSnapshot); } finally { db.close(); }
  checkDatabase(workSnapshot, true);
  if (runtimeStats) await cp(runtime, resolve(target, 'coremind'), { recursive: true });
  else await mkdir(resolve(target, 'coremind'));
  const manifest = { version: 1, createdAt: new Date().toISOString(), files: await checksums(target) };
  await writeFile(resolve(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  return target;
}

export async function restoreWork(snapshotDirectory, destination, runtimeDirectory) {
  const source = await realpath(snapshotDirectory);
  const manifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8'));
  if (manifest?.version !== 1 || !isDeepStrictEqual(manifest.files, await checksums(source))) throw new Error('备份校验失败，请核对备份文件与清单');
  checkDatabase(resolve(source, 'work.sqlite'));
  const target = await newDestination(source, destination);
  const pending = 'work.sqlite.restoring';
  await cp(resolve(source, 'coremind'), resolve(target, 'coremind'), { recursive: true });
  await copyFile(resolve(source, 'work.sqlite'), resolve(target, pending), constants.COPYFILE_EXCL);
  if (!isDeepStrictEqual(manifest.files, await checksums(target, pending))) throw new Error('恢复校验失败，请改用新的恢复目录');
  await relocateSessions(target, manifest.files, runtimeDirectory ?? target);
  await rename(resolve(target, pending), resolve(target, 'work.sqlite'));
  return target;
}
