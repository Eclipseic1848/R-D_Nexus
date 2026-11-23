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

test('备份失败继续用旧发布，启动或健康检查失败时先恢复旧链接', { skip: !available }, () => {
  for (const [failure, expected] of [
    ['backup', ['停服', '备份', '重启旧服务']],
    ['start', ['停服', '备份', '切换新链接', '启动新服务', '切回旧链接', '重启旧服务']],
    ['health', ['停服', '备份', '切换新链接', '启动新服务', '切回旧链接', '重启旧服务']],
  ]) {
    const result = shell(String.raw`
      source "$1"
      failure=$2
      sleep() { :; }
      curl() { printf 503; }
      sudo() {
        case "$1 $2" in
          "systemctl stop") echo "停服" ;;
          "env RD_NEXUS_DATA_DIR=/var/lib/rd-nexus/work") echo "备份"; [[ "$failure" != backup ]] ;;
          "ln -sfnT") if [[ "$3" == ./new ]]; then echo "切换新链接"; else echo "切回旧链接"; fi ;;
          "systemctl start") echo "启动新服务"; [[ "$failure" != start ]] ;;
          "systemctl restart") echo "重启旧服务" ;;
          *) return 17 ;;
        esac
      }
      switch_release . ./new
    `, failure);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/u), expected);
  }
});
