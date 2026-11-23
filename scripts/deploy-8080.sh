#!/usr/bin/env bash
set -euo pipefail

deployment=/srv/rd-nexus
bundle=/home/opsuser/rd-main.bundle
node_home=/opt/rd-nexus/node/bin

prepare_dependencies() (
  local old=$1 release=$2
  cd "$release"
  if cmp -s "$old/package-lock.json" package-lock.json && [[ -d "$old/node_modules" ]]; then
    cp -al "$old/node_modules" "$release/node_modules"
  else
    npm ci --include=dev
  fi
  if cmp -s "$old/requirements.txt" requirements.txt && [[ -x "$old/.venv/bin/python" ]]; then
    ln -s "$old/.venv" "$release/.venv"
  else
    python3 -m venv "$release/.venv"
    "$release/.venv/bin/python" -m pip install -r requirements.txt
  fi
)

prepare_release() (
  local old=$1 release=$2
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

switch_release() (
  local old=$1 release=$2 stamp switched=0 code=0
  stamp=$(date +%Y%m%d-%H%M%S)
  rollback() {
    local failure=$?
    if (( failure == 0 )); then return; fi
    if (( switched )) && ! sudo ln -sfnT "$old" "$deployment/current"; then
      echo '恢复旧发布链接失败，请检查正式服务。' >&2
      return
    fi
    sudo systemctl restart rd-nexus
  }
  sudo systemctl stop rd-nexus
  trap rollback EXIT
  cd "$old"
  sudo env RD_NEXUS_DATA_DIR=/var/lib/rd-nexus/work "$node_home/node" \
    scripts/backup.mjs --work "$deployment/backups/$stamp"
  switched=1
  sudo ln -sfnT "$release" "$deployment/current"
  sudo systemctl start rd-nexus
  for _ in {1..20}; do
    sleep 1
    code=$(curl -sS -m 3 -o /dev/null -w '%{http_code}' \
      http://192.168.131.111:8080/api/session 2>/dev/null || true)
    if [[ "$code" == 200 ]]; then break; fi
  done
  if [[ "$code" != 200 ]]; then
    echo '新版本会话接口未就绪，恢复旧版本。' >&2
    exit 1
  fi
  systemctl is-active rd-nexus
  [[ $(readlink -f "$deployment/current") == "$release" ]]
  trap - EXIT
  printf '发布完成：%s\n备份：%s\n' "$release" "$deployment/backups/$stamp"
)

main() {
  local commit=$1 old release
  if [[ ! "$commit" =~ ^[0-9a-fA-F]{40}$ ]]; then
    echo '请传入完整的 40 位 Git 提交号。' >&2
    return 2
  fi
  commit=${commit,,}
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
  prepare_release "$old" "$release"
  switch_release "$old" "$release"
}

if [[ "$0" == "${BASH_SOURCE[0]}" ]]; then
  main "${1:-}"
fi
