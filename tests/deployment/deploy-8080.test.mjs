import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const deploy = './scripts/deploy-8080.sh';
const gitCore = process.platform === 'win32' ? spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim() : '';
const gitBash = gitCore ? resolve(gitCore, '../../../bin/bash.exe') : '';
const bash = gitBash && existsSync(gitBash) ? gitBash : 'bash';
const options = { encoding: 'utf8', timeout: 10_000 };
const available = spawnSync(bash, ['--version'], options).status === 0;
const shell = (script, ...args) => spawnSync(bash, ['-c', script, 'deploy-test', deploy, ...args], options);

test('部署脚本拒绝短提交，校验发生在访问正式目录以前', { skip: !available }, () => {
  const result = spawnSync(bash, [deploy, '163d765'], options);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /40 位 Git 提交号/u);
});

test('发布仅对候选版本的构建及全量测试设置 CPU 范围，分配失败中止构建', { skip: !available }, t => {
  const directory = mkdtempSync(join(tmpdir(), 'rd-deploy-cpu-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'rd-nexus-test-cpus'), '0-3\n', 'utf8');
  for (const fail of ['no', 'yes']) {
    const result = shell(String.raw`
      source "$1"
      cd "$2"
      parent=$BASHPID
      failure=$3
      [[ $test_cpus == /etc/rd-nexus-test-cpus ]] || exit 8
      test_cpus=./rd-nexus-test-cpus
      taskset() {
        [[ $1 == -pc && $2 == 0-3 && $3 == "$BASHPID" && $3 != "$parent" ]] || exit 9
        bound=1
        [[ $failure == no ]]
      }
      prepare_dependencies() { [[ $bound == 1 ]]; }
      python3() { cat >/dev/null; }
      npm() { echo "$bound $*"; }
      prepare_release old .
      [[ ! -v bound ]]
    `, directory, fail);
    assert.equal(result.status, fail === 'yes' ? 1 : 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/u), fail === 'yes' ? [''] : ['1 run build', '1 test', '1 run test:sites']);
  }
});

test('部署按两份依赖清单分别复用或重装，安装失败退出构建阶段', { skip: !available }, t => {
  const directory = mkdtempSync(join(tmpdir(), 'rd-deploy-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const old = join(directory, 'old');
  const release = join(directory, 'new');
  mkdirSync(join(old, 'node_modules'), { recursive: true });
  mkdirSync(join(old, '.venv', 'bin'), { recursive: true });
  const oldPython = join(old, '.venv', 'bin', 'python');
  writeFileSync(oldPython, '#!/usr/bin/env bash\n', 'utf8');
  chmodSync(oldPython, 0o755);
  mkdirSync(release);
  writeFileSync(join(old, 'package-lock.json'), '原有 Node 依赖', 'utf8');
  writeFileSync(join(old, 'requirements.txt'), '原有 Python 依赖', 'utf8');
  const verify = (nodeLock, pythonLock, shouldFail = '') => {
    writeFileSync(join(release, 'package-lock.json'), nodeLock, 'utf8');
    writeFileSync(join(release, 'requirements.txt'), pythonLock, 'utf8');
    return shell(String.raw`
      source "$1"
      cp() { echo "复用 Node 依赖"; }
      ln() { echo "复用 Python 依赖"; }
      npm() { echo "安装 Node 依赖"; [[ "$failure" != npm ]]; }
      python3() {
        echo "创建 Python 环境"
        mkdir -p "$3/bin"
        printf '#!/usr/bin/env bash\necho "安装 Python 依赖"\n[[ "$FAILURE" != pip ]]\n' > "$3/bin/python"
        chmod +x "$3/bin/python"
      }
      failure=$4
      export FAILURE="$failure"
      prepare_dependencies "$2" "$3"
      echo "允许构建"
    `, old.replaceAll('\\', '/'), release.replaceAll('\\', '/'), shouldFail);
  };
  for (const [nodeLock, pythonLock, expected, failure] of [
    ['原有 Node 依赖', '原有 Python 依赖', ['复用 Node 依赖', '复用 Python 依赖', '允许构建']],
    ['更新 Node 依赖', '原有 Python 依赖', ['安装 Node 依赖', '复用 Python 依赖', '允许构建']],
    ['原有 Node 依赖', '更新 Python 依赖', ['复用 Node 依赖', '创建 Python 环境', '安装 Python 依赖', '允许构建']],
    ['更新 Node 依赖', '更新 Python 依赖', ['安装 Node 依赖'], 'npm'],
    ['原有 Node 依赖', '更新 Python 依赖', ['复用 Node 依赖', '创建 Python 环境', '安装 Python 依赖'], 'pip'],
  ]) {
    const result = verify(nodeLock, pythonLock, failure);
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/u), expected);
  }
});

test('Linux 发布从旧版多层链接复用真实 Python 环境，后续版本仍只经过一层链接', { skip: process.platform !== 'linux' }, t => {
  const directory = mkdtempSync(join(tmpdir(), 'rd-venv-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const result = shell(String.raw`
    source "$1"
    cd "$2"
    python3 -m venv --without-pip original
    mkdir old-0
    ln -s ../original old-0/.venv
    for number in {1..40}; do
      mkdir "old-$number"
      ln -s "../old-$((number - 1))/.venv" "old-$number/.venv"
    done
    old="$PWD/old-40"
    mkdir "$old/node_modules"
    touch "$old/package-lock.json" "$old/requirements.txt"
    for number in {1..3}; do
      release="$PWD/release-$number"
      mkdir "$release"
      touch "$release/package-lock.json" "$release/requirements.txt"
      prepare_dependencies "$old" "$release"
      [[ "$(readlink "$release/.venv")" == "$PWD/original" ]]
      "$release/.venv/bin/python" -c 'import sys; assert sys.prefix != sys.base_prefix'
      old="$release"
    done
  `, directory);
  assert.equal(result.status, 0, result.stderr);
});

test('切换期间暂停写入，候选失败时按库结构恢复数据和旧版', { skip: !available }, () => {
  for (const [failure, expected] of [
    ['backup', ['暂停业务', '停服', '备份', '重启旧服务', '恢复业务']],
    ['start', ['暂停业务', '停服', '备份', '切换新链接', '启动新服务', '停服', '核对数据库兼容性', '切回旧链接', '重启旧服务', '恢复业务']],
    ['health', ['暂停业务', '停服', '备份', '切换新链接', '启动新服务', '停服', '核对数据库兼容性', '切回旧链接', '重启旧服务', '恢复业务']],
    ['old-health', ['暂停业务', '停服', '备份', '切换新链接', '启动新服务', '停服', '核对数据库兼容性', '切回旧链接', '重启旧服务']],
    ['old-link', ['暂停业务', '停服', '备份', '切换新链接', '启动新服务', '停服', '核对数据库兼容性', '切回旧链接', '重启旧服务']],
    ['restore', ['暂停业务', '停服', '备份', '切换新链接', '启动新服务', '停服', '核对数据库兼容性']],
  ]) {
    const result = shell(String.raw`
      source "$1"
      failure=$2
      old_started=0
      sleep() { :; }
      curl() {
        if (( !old_started )) || [[ "$failure" == old-health ]]; then return 22; fi
        printf 'HTTP/1.1 200 OK\r\nX-RD-Nexus-Release-Hold: 1\r\n'
      }
      readlink() {
        if (( old_started )) && [[ "$failure" == old-link ]]; then printf ./other; else printf .; fi
      }
      systemctl() { [[ "$*" == 'is-active --quiet rd-nexus' ]]; }
      sudo() {
        case "$1 $2" in
          "mkdir /var/lib/rd-nexus/.release-hold") echo "暂停业务" ;;
          "rmdir /var/lib/rd-nexus/.release-hold") echo "恢复业务" ;;
          "systemctl stop") echo "停服" ;;
          "env RD_NEXUS_DATA_DIR=/var/lib/rd-nexus/work") echo "备份"; [[ "$failure" != backup ]] ;;
          "/opt/rd-nexus/node/bin/node ./new/scripts/deploy-workspace.mjs") echo "核对数据库兼容性"; [[ "$failure" != restore ]] ;;
          "ln -sfnT") if [[ "$3" == ./new ]]; then echo "切换新链接"; else echo "切回旧链接"; fi ;;
          "systemctl start") echo "启动新服务"; [[ "$failure" != start ]] ;;
          "systemctl restart") old_started=1; echo "重启旧服务" ;;
          *) return 17 ;;
        esac
      }
      switch_release . ./new
    `, failure);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/u), expected);
    if (failure.startsWith('old-')) assert.match(result.stderr, /旧版未通过.*保留维护状态/u);
  }
});

test('候选构建基线已过期时只解除本次维护标记，不触碰现役服务', { skip: !available }, () => {
  const result = shell(String.raw`
    source "$1"
    held=0
    readlink() {
      if (( held )); then printf ./already-live; else printf .; fi
    }
    sudo() {
      case "$1 $2" in
        "mkdir /var/lib/rd-nexus/.release-hold") held=1; echo "取得维护标记" ;;
        "rmdir /var/lib/rd-nexus/.release-hold") echo "解除维护标记" ;;
        *) echo "不应执行 $1 $2"; return 17 ;;
      esac
    }
    switch_release . ./candidate
  `);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /正式版本已变化/u);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/u), ['取得维护标记', '解除维护标记']);
});

test('重新开放写入后登记并校验回滚备份，清理失败不回退已发布的服务', { skip: !available }, () => {
  for (const failure of ['', 'record', 'prune']) {
    const result = shell(String.raw`
    source "$1"
    failure=$2
    sleep() { :; }
    curl() { printf 'HTTP/1.1 200 OK\r\nX-RD-Nexus-Release-Hold: 1\r\n'; }
    current=.
    readlink() { printf '%s' "$current"; }
    systemctl() { echo "核对新服务"; [[ "$*" == 'is-active --quiet rd-nexus' ]]; }
    sudo() {
      case "$1 $2" in
        "mkdir /var/lib/rd-nexus/.release-hold") echo "暂停业务" ;;
        "rmdir /var/lib/rd-nexus/.release-hold") echo "恢复业务" ;;
        "systemctl stop") echo "停服" ;;
        "env RD_NEXUS_DATA_DIR=/var/lib/rd-nexus/work") echo "备份" ;;
        "ln -sfnT") [[ "$3" == ./new ]]; current=$3; echo "切换新链接" ;;
        "systemctl start") echo "启动新服务" ;;
        "/opt/rd-nexus/node/bin/node ./new/scripts/release-backup-retention.mjs")
          [[ "$3 $4 $6 $7" == 'record /srv/rd-nexus/backups new .' ]]
          echo "登记回滚备份"
          [[ "$failure" != record ]]
          ;;
        "nice -n")
          [[ "$*" == 'nice -n 19 ionice -c3 flock /srv/rd-nexus/backups/.retention.lock /opt/rd-nexus/node/bin/node ./new/scripts/release-backup-retention.mjs prune /srv/rd-nexus/backups ./new /var/lib/rd-nexus/.release-hold' ]]
          echo "恢复校验并清理"
          [[ "$failure" != prune ]]
          ;;
        *) return 17 ;;
      esac
    }
    switch_release . ./new
    `, failure);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /恢复业务\r?\n发布完成：\.\/new\r?\n备份：[^\r\n]+\r?\n登记回滚备份/u);
    assert.equal(result.stdout.includes('恢复校验并清理'), failure !== 'record');
    assert.equal(result.stderr.includes('回滚备份自动清理未完成'), Boolean(failure));
  }
});
