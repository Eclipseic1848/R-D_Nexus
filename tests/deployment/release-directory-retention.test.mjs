import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { planDirectories, removeDirectories } from '../../scripts/release-directory-retention.mjs';

test('Linux 发布清理保留当前版、三个回滚版、多层共享环境、手工和使用中的版本', { skip: process.platform !== 'linux' }, async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'rd-directories-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'releases');
  await mkdir(root);
  const git = (...args) => execFileSync('git', ['-C', base, ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  await writeFile(join(base, '.gitignore'), 'dist/\nnode_modules/\n');
  git('add', '.gitignore');
  const dirs = [];
  for (let i = 0; i < 9; i++) {
    await writeFile(join(base, 'file'), String(i));
    git('add', 'file');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', String(i));
    const dir = join(root, git('rev-parse', 'HEAD'));
    git('clone', '-q', '--no-checkout', '.', dir);
    git('-C', dir, 'checkout', '-q', '--detach', 'HEAD');
    await mkdir(join(dir, 'dist/client'), { recursive: true });
    await writeFile(join(dir, 'dist/client/index.html'), '页面');
    await mkdir(join(dir, 'node_modules'));
    dirs.push(dir);
  }
  const [old, provider, middle, active, manual, ...kept] = dirs;
  await mkdir(join(provider, '.venv/bin'), { recursive: true });
  await writeFile(join(provider, '.venv/bin/python'), '共享环境');
  await symlink(join(provider, '.venv'), join(middle, '.venv'));
  await writeFile(join(manual, 'file'), '本地改动');
  await writeFile(join(old, 'node_modules/dep'), '共享包');
  for (const dir of kept) {
    await link(join(old, 'node_modules/dep'), join(dir, 'node_modules/dep'));
    await mkdir(join(dir, 'server'));
    await writeFile(join(dir, 'server/index.mjs'), '');
    await symlink(join(middle, '.venv'), join(dir, '.venv'));
  }
  const records = kept.slice(1).map((dir, i) => ({ previous: basename(kept[i]), release: basename(dir) }));
  const expected = kept.at(-1);
  const plan = () => planDirectories(expected, records, protect => protect(join(active, 'file')));
  await assert.rejects(planDirectories(expected, records.slice(1)), /连续三个/u);
  const result = await plan();
  assert.deepEqual(result.remove.map(item => item.path), [old]);
  await assert.rejects(removeDirectories(result, () => { throw new Error('切换中'); }), /切换中/u);
  await access(old);
  assert.equal(await removeDirectories(result, () => {}), 1);
  await assert.rejects(access(old), { code: 'ENOENT' });
  await access(join(expected, '.venv/bin/python'));
  await access(join(expected, 'node_modules/dep'));
  assert.deepEqual((await plan()).remove, []);
});
