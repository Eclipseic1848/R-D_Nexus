import assert from 'node:assert/strict';
import { access, appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pruneReleaseBackups, recordReleaseBackup } from '../../scripts/release-backup-retention.mjs';

const commit = index => index.toString(16).padStart(40, '0');
const date = index => '20261204-12000' + index;
const marker = 'release-backup.json';

async function fixture(t, count = 4) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'rd-nexus-release-retention-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const backups = join(base, 'backups');
  const current = join(base, 'current');
  const release = join(base, 'releases', commit(count));
  const hold = join(base, '.release-hold');
  await mkdir(backups);
  await mkdir(release, { recursive: true });
  await symlink(release, current, 'junction');
  async function snapshot(index, record = true) {
    const path = join(backups, date(index));
    await mkdir(join(path, 'coremind'), { recursive: true });
    for (const name of ['manifest.json', 'work.sqlite', 'hindsight.dump']) await writeFile(join(path, name), name, 'utf8');
    if (record) await recordReleaseBackup(backups, path, commit(index), commit(index - 1));
    return path;
  }
  const snapshots = [];
  for (let index = 1; index <= count; index++) snapshots.push(await snapshot(index));
  return {
    base, backups, current, release, hold, snapshot, snapshots,
    prune: verify => pruneReleaseBackups(backups, release, hold, verify),
    names: () => readdir(backups).then(entries => entries.sort()),
  };
}

test('验证最近三份后只清理较早已登记的快照，其他备份不参与保留计划', async t => {
  const f = await fixture(t);
  await f.snapshot(0, false);
  await f.snapshot(8, false);
  await mkdir(join(f.backups, '手工备份'));
  const verify = async paths => {
    assert.deepEqual(paths, f.snapshots.slice(1));
    await access(f.snapshots[0]);
  };
  assert.deepEqual(await f.prune(verify), {
    retained: [date(2), date(3), date(4)], removed: [date(1)], verified: true,
  });
  const names = [date(0), date(2), date(3), date(4), date(8), '手工备份'];
  assert.deepEqual(await f.names(), names);
  const repeated = await f.prune(paths => assert.deepEqual(paths, f.snapshots.slice(1)));
  assert.deepEqual(repeated, { retained: [date(2), date(3), date(4)], removed: [], verified: true });
  assert.deepEqual(await f.names(), names);
});

test('登记可重试但不能改写已有版本，跨目录链接不能登记', async t => {
  const f = await fixture(t, 3);
  const path = await f.snapshot(4, false);
  await Promise.all([
    recordReleaseBackup(f.backups, path, commit(4), commit(3)),
    recordReleaseBackup(f.backups, path, commit(4), commit(3)),
  ]);
  await assert.rejects(recordReleaseBackup(f.backups, path, commit(4), commit(2)), /已登记/);
  const entry = JSON.parse(await readFile(join(path, marker), 'utf8'));
  assert.deepEqual(entry, { version: 1, release: commit(4), previous: commit(3) });
  assert.deepEqual((await readdir(path)).sort(), ['coremind', 'hindsight.dump', 'manifest.json', marker, 'work.sqlite']);
  const outside = join(f.base, date(5));
  await mkdir(outside);
  await symlink(outside, join(f.backups, date(5)), 'junction');
  await assert.rejects(recordReleaseBackup(f.backups, join(f.backups, date(5)), commit(5), commit(4)), /备份目录无效/);
  await assert.rejects(recordReleaseBackup(f.backups, outside, commit(5), commit(4)), /备份目录无效/);
  assert.deepEqual(await readdir(outside), []);
});

test('最近的三份备份恢复失败时保留所有快照', async t => {
  const f = await fixture(t);
  await assert.rejects(f.prune(() => { throw new Error('Hindsight 恢复出错'); }), /恢复验证失败/);
  assert.deepEqual(await f.names(), [1, 2, 3, 4].map(date));
  await rm(join(f.snapshots[3], 'hindsight.dump'));
  await assert.rejects(f.prune(() => assert.fail('缺少 Hindsight 时不能启动恢复')), /缺少可用的 hindsight/);
  assert.deepEqual(await f.names(), [1, 2, 3, 4].map(date));
});

test('恢复验证前后进入维护或正式版本已切换时不删除快照', async t => {
  const f = await fixture(t);
  await writeFile(f.hold, '', 'utf8');
  await assert.rejects(f.prune(() => assert.fail('维护时不能启动恢复')), /正在维护/);
  await rm(f.hold);
  await assert.rejects(f.prune(() => writeFile(f.hold, '', 'utf8')), /正在维护/);
  await rm(f.hold);
  const advanced = join(f.base, 'releases', commit(5));
  await mkdir(advanced);
  await assert.rejects(f.prune(async () => {
    await rm(f.current);
    await symlink(advanced, f.current, 'junction');
  }), /运行版本已变更/);
  assert.deepEqual(await f.names(), [1, 2, 3, 4].map(date));
});

test('恢复验证后保留快照内容有变化时不清理', async t => {
  const f = await fixture(t);
  await assert.rejects(f.prune(() => appendFile(join(f.snapshots[1], 'hindsight.dump'), '\n发生变化', 'utf8')), /保留快照已变更/);
  assert.deepEqual(await f.names(), [1, 2, 3, 4].map(date));
});

test('正式备份不足三份时保留全部现有快照', async t => {
  const f = await fixture(t, 2);
  await f.snapshot(0, false);
  assert.deepEqual(await f.prune(() => assert.fail('不足三份时无需启动演练')), {
    retained: [date(1), date(2)], removed: [], verified: false,
  });
  assert.deepEqual(await f.names(), [date(0), date(1), date(2)]);
});
