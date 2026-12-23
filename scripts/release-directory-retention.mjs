import { execFileSync } from 'node:child_process';
import { lstat, readFile, readdir, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';

const commit = /^[0-9a-f]{40}$/u;

// 由部署账号检查检出目录并执行回收，避免以 root 身份加载旧目录的 Git 配置。
function asPublisher(command, args) {
  const options = { encoding: 'utf8', timeout: 120000 };
  return process.getuid() === 0
    ? execFileSync('runuser', ['-u', 'opsuser', '--', command, ...args], options)
    : execFileSync(command, args, options);
}

function git(path, ...args) {
  return asPublisher('git', ['--no-optional-locks', '-C', path, '-c', 'core.fsmonitor=false', ...args]).trim();
}

function cleanCheckout(path) {
  // Git 的 ignored=matching 会单独列出两个已排除的构建目录。部署时还会规范本体文件的换行。
  const changes = git(path, 'status', '--porcelain', '--untracked-files=normal', '--ignored=matching', '--', '.', ':!node_modules', ':!.venv', ':!dist');
  for (const line of changes.split('\n')) {
    if (!line || line === '!! dist/' || line === '!! node_modules/') continue;
    if (line.trim() === 'M server/data/schema.json' && !git(path, 'diff', '--ignore-cr-at-eol', 'HEAD', '--', 'server/data/schema.json')) continue;
    return false;
  }
  return true;
}

async function protectProcesses(protect) {
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/u.test(pid)) continue;
    try {
      const fds = await readdir('/proc/' + pid + '/fd');
      for (const file of ['cwd', 'exe', ...fds.map(fd => 'fd/' + fd)]) {
        try { protect(await readlink('/proc/' + pid + '/' + file)); }
        catch (error) { if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error; }
      }
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
    }
  }
}

export async function planDirectories(expected, markers, inUse = protectProcesses) {
  const root = dirname(expected);
  if (basename(root) !== 'releases' || await realpath(root) !== root || markers.length !== 3 ||
      markers.at(-1).release !== basename(expected) || new Set(markers.map(item => item.previous)).size !== 3 ||
      markers.some((item, i) => !commit.test(item.previous) || (i > 0 && item.previous !== markers[i - 1].release))) {
    throw new Error('无法确认连续三个回滚版本，保留发布目录。');
  }
  const keep = new Set([basename(expected), ...markers.map(item => item.previous)]);
  if (keep.size !== 4) throw new Error('回滚版本与当前版本重合，保留发布目录。');
  for (const name of keep) {
    const path = join(root, name);
    if (await realpath(path) !== path || git(path, 'rev-parse', 'HEAD') !== name ||
        !(await lstat(join(path, 'dist/client/index.html'))).isFile()) throw new Error('回滚版本缺少构建产物或提交不符：' + name);
    for (const file of ['.venv/bin/python', 'node_modules', 'server/index.mjs']) await realpath(join(path, file));
  }
  const entries = await readdir(root, { withFileTypes: true });
  const names = new Set(entries.map(entry => entry.name));
  const protect = path => {
    if (!path.startsWith(root + sep)) return;
    const name = path.slice(root.length + 1).split(sep)[0];
    if (names.has(name)) keep.add(name);
  };
  await inUse(protect);
  const ancestors = new Set(git(expected, 'rev-list', markers[0].previous).split('\n'));
  const candidates = [];
  for (const entry of entries) {
    if (keep.has(entry.name)) continue;
    const path = join(root, entry.name);
    if (!entry.isDirectory() || !commit.test(entry.name) || !ancestors.has(entry.name)) {
      keep.add(entry.name);
      continue;
    }
    const info = await lstat(path);
    try {
      if ((await readFile(join(path, '.git/HEAD'), 'utf8')).trim() === entry.name &&
          (await lstat(join(path, '.git'))).isDirectory() &&
          (await lstat(join(path, 'dist/client/index.html'))).isFile() &&
          cleanCheckout(path)) {
        candidates.push({ path, info });
        continue;
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    keep.add(entry.name);
  }
  // 保留集合在遍历中增长。逐跳保护共享环境，包括手工目录和中间软链接。
  for (const name of keep) {
    const links = execFileSync('find', [join(root, name), '-xdev', '-type', 'l', '-printf', '%p\\0%l\\0'],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\0');
    for (let i = 0; i + 1 < links.length; i += 2) {
      protect(resolve(dirname(links[i]), links[i + 1]));
      try { protect(await realpath(links[i])); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return { keep: [...keep], remove: candidates.filter(({ path }) => !keep.has(basename(path))) };
}

export async function removeDirectories(plan, checkRelease) {
  let removed = 0;
  for (const { path, info } of plan.remove) {
    await checkRelease(path);
    const current = await lstat(path);
    if (!current.isDirectory() || current.dev !== info.dev || current.ino !== info.ino ||
        current.ctimeMs !== info.ctimeMs || await realpath(path) !== path ||
        (await readFile(join(path, '.git/HEAD'), 'utf8')).trim() !== basename(path)) {
      throw new Error('清单生成后发布目录已变更，停止清理：' + basename(path));
    }
    asPublisher('rm', ['-r', '--one-file-system', '--', path]);
    removed++;
  }
  return removed;
}
