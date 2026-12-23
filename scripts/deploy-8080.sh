#!/usr/bin/env bash
set -euo pipefail

deployment=/srv/rd-nexus
bundle=/home/opsuser/rd-main.bundle
node_home=/opt/rd-nexus/node/bin
work_data=/var/lib/rd-nexus/work
release_hold=/var/lib/rd-nexus/.release-hold
# 运维账号可以读取 CPU 列表，无需进入存放业务凭据的受限目录。
test_cpus=/etc/rd-nexus-test-cpus

prepare_dependencies() (
  local old=$1 release=$2 venv
  cd "$release"
  if cmp -s "$old/package-lock.json" package-lock.json && [[ -d "$old/node_modules" ]]; then
    cp -al "$old/node_modules" "$release/node_modules"
  else
    npm ci --include=dev
  fi
  if cmp -s "$old/requirements.txt" requirements.txt && venv=$(readlink -e "$old/.venv") && [[ -x "$venv/bin/python" ]]; then
    ln -s "$venv" "$release/.venv"
  else
    python3 -m venv "$release/.venv"
    "$release/.venv/bin/python" -m pip install -r requirements.txt
  fi
)

prepare_release() (
  local old=$1 release=$2
  # 仅将构建子进程及其测试放入 CI 使用的 CPU 集合，切换、恢复和业务服务不继承。
  if [[ -f "$test_cpus" ]]; then
    taskset -pc "$(<"$test_cpus")" "$BASHPID"
  fi
  prepare_dependencies "$old" "$release"
  cd "$release"
  export PATH="$release/.venv/bin:$PATH"
  python3 - <<'PY'
import hashlib
import json
from pathlib import Path

schema = Path('server/data/schema.json')
original = schema.read_bytes()
normalized = original.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
mapping = json.loads(Path('server/data/mapping.json').read_text(encoding='utf-8'))
if hashlib.sha256(normalized).hexdigest() != mapping['json_schema_sha256']:
    raise SystemExit('本体结构文件与映射摘要不一致')
if normalized != original:
    schema.write_bytes(normalized)
PY
  npm run build
  npm test
  npm run test:sites
)

wait_for_held_release() {
  local expected=$1 headers
  for _ in {1..20}; do
    sleep 1
    if headers=$(curl -fsS -m 3 -D - -o /dev/null \
        http://192.168.131.111:8080/api/health 2>/dev/null) &&
        grep -iq '^x-rd-nexus-release-hold: 1[[:space:]]*$' <<< "$headers" &&
        systemctl is-active --quiet rd-nexus &&
        [[ $(readlink -f "$deployment/current") == "$expected" ]]; then
      return 0
    fi
  done
  return 1
}

maintain_release_backups() {
  local old=$1 release=$2 snapshot=$3 backups="$deployment/backups" tool="$2/scripts/release-backup-retention.mjs"
  sudo "$node_home/node" "$tool" record "$backups" "$snapshot" "${release##*/}" "${old##*/}" &&
    sudo nice -n 19 ionice -c3 flock "$backups/.retention.lock" \
      "$node_home/node" "$tool" prune "$backups" "$release" "$release_hold"
}

switch_release() (
  local old=$1 release=$2 snapshot switched=0
  snapshot="$deployment/backups/$(date +%Y%m%d-%H%M%S)"
  rollback() {
    local exit_status=$?
    if (( exit_status == 0 )); then return; fi
    if (( switched )); then
      if ! sudo systemctl stop rd-nexus ||
          ! sudo "$node_home/node" "$release/scripts/deploy-workspace.mjs" "$work_data" "$snapshot" ||
          ! sudo ln -sfnT "$old" "$deployment/current"; then
        echo '回退未完成，保留维护状态。请核对工作库、快照及发布链接。' >&2
        return
      fi
    fi
    if ! sudo systemctl restart rd-nexus; then
      echo '旧版服务未能启动，保留维护状态。' >&2
      return
    fi
    if ! wait_for_held_release "$old"; then
      echo '旧版未通过维护状态下的健康检查，保留维护状态。' >&2
      return
    fi
    sudo rmdir "$release_hold"
  }
  sudo mkdir "$release_hold"
  if [[ $(readlink -e "$deployment/current") != "$old" ]]; then
    echo '候选构建期间正式版本已变化，请以当前版本为基线重新准备发布。' >&2
    sudo rmdir "$release_hold"
    exit 1
  fi
  trap rollback EXIT
  sudo systemctl stop rd-nexus
  cd "$old"
  sudo env RD_NEXUS_DATA_DIR="$work_data" "$node_home/node" scripts/backup.mjs --work "$snapshot"
  if [[ -f "$release/scripts/sync-hindsight-memory.mjs" ]]; then
    sudo -u rd-nexus /opt/rd-nexus/hindsight/pg/bin/pg_dump --format=custom \
      -h /run/rd-nexus-hindsight-pg -p 18771 -d hindsight |
      sudo bash -c 'umask 077; cat > "$1"' _ "$snapshot/hindsight.dump"
  fi
  sudo ln -sfnT "$release" "$deployment/current"
  switched=1
  if [[ -f "$release/scripts/sync-hindsight-memory.mjs" ]]; then
    sudo systemd-run --quiet --wait --pipe --collect --property=User=rd-nexus \
      --property=EnvironmentFile=/etc/rd-nexus/hindsight-work.env \
      "$node_home/node" "$release/scripts/sync-hindsight-memory.mjs" --work "$work_data"
  fi
  sudo systemctl start rd-nexus
  if ! wait_for_held_release "$release"; then
    echo '新版本未通过维护状态下的健康检查，恢复旧版本。' >&2
    exit 1
  fi
  trap - EXIT
  sudo rmdir "$release_hold"
  printf '发布完成：%s\n备份：%s\n' "$release" "$snapshot"
  if ! maintain_release_backups "$old" "$release" "$snapshot"; then
    printf '发布已完成，回滚备份自动清理未完成。请查看本次备份核验日志。\n' >&2
  fi
)

main() {
  local commit=$1 old release
  if [[ ! "$commit" =~ ^[0-9a-fA-F]{40}$ ]]; then
    echo '请传入完整的 40 位 Git 提交号。' >&2
    return 2
  fi
  commit=${commit,,}
  umask 022
  export PATH="$node_home:$PATH"
  old=$(readlink -e "$deployment/current")
  release="$deployment/releases/$commit"
  if [[ "$old" != "$deployment"/releases/* || ! -d "$old" ]]; then
    echo '当前正式版本目录无效。' >&2
    return 1
  fi
  if [[ -e "$release" || -L "$release" ]]; then
    echo '候选发布目录已存在，请先核对其状态。' >&2
    return 1
  fi
  git -C "$old" bundle verify "$bundle"
  [[ $(git bundle list-heads "$bundle" refs/heads/main) == "$commit refs/heads/main" ]]
  git clone --no-checkout "$bundle" "$release"
  git -C "$release" checkout --detach "$commit"
  [[ $(git -C "$release" rev-parse HEAD) == "$commit" ]]
  [[ -f "$release/scripts/deploy-workspace.mjs" ]]
  prepare_release "$old" "$release"
  sudo -u rd-nexus bash -c 'cd "$1" && test -s index.html && head -q -c 1 index.html assets/*.js assets/*.css >/dev/null' _ "$release/dist/client"
  switch_release "$old" "$release"
}

if [[ "$0" == "${BASH_SOURCE[0]}" ]]; then
  main "${1:-}"
fi
