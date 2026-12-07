#!/usr/bin/env bash
set -euo pipefail

if (( $# == 0 )); then
  echo '请指定需要恢复校验的快照目录。' >&2
  exit 2
fi
for snapshot in "$@"; do
  if [[ "$snapshot" != /* || ! -s "$snapshot/hindsight.dump" || -L "$snapshot/hindsight.dump" ]]; then
    echo '快照缺少有效的 Hindsight 转储文件。' >&2
    exit 2
  fi
done

umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
node=/opt/rd-nexus/node/bin/node
pg=/opt/rd-nexus/hindsight/pg/bin
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
scratch=$(mktemp -d /var/tmp/rd-nexus-restore.XXXXXXXX)
run_pg() {
  runuser -u rd-nexus -- "$@"
}
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -s "$scratch/pg/postmaster.pid" ]] &&
    ! run_pg "$pg/pg_ctl" -D "$scratch/pg" -m fast -w -t 30 stop >/dev/null 2>&1; then
    echo '隔离 PostgreSQL 未能停止，已保留临时恢复目录。' >&2
    exit 1
  fi
  rm -rf --one-file-system -- "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

chgrp rd-nexus "$scratch"
chmod 0710 "$scratch"
install -d -m 0700 -o rd-nexus -g rd-nexus "$scratch/socket" "$scratch/pg"
if ! run_pg "$pg/initdb" -D "$scratch/pg" --locale=C.UTF-8 --encoding=UTF8 --auth-local=trust --auth-host=reject >"$scratch/init.log" 2>&1 ||
  ! run_pg "$pg/pg_ctl" -D "$scratch/pg" -l "$scratch/pg/start.log" -w -t 30 \
    -o "-c listen_addresses='' -c unix_socket_directories=$scratch/socket -c unix_socket_permissions=0700 -p 28943 -c shared_buffers=24MB -c max_connections=6 -c max_parallel_workers=0 -c autovacuum=off" start >"$scratch/start.log" 2>&1; then
  echo '隔离 PostgreSQL 启动失败。' >&2
  exit 1
fi

conn=(-h "$scratch/socket" -p 28943 -U rd-nexus -w)
if ! identity=$(run_pg "$pg/psql" "${conn[@]}" -XAtq -v ON_ERROR_STOP=1 -d postgres -c \
  "SELECT current_setting('data_directory') || '|' || (inet_server_addr() IS NULL)::text" 2>"$scratch/check.log") ||
  [[ "$identity" != "$scratch/pg|true" ]]; then
  echo '隔离 PostgreSQL 连接校验失败。' >&2
  exit 1
fi

for snapshot in "$@"; do
  id=$(basename -- "$snapshot")
  if ! "$node" "$script_dir/../restore.mjs" "$snapshot" "$scratch/work-$id" >"$scratch/work.log" 2>&1; then
    printf '备份 %s 的研枢工作库恢复失败。\n' "$id" >&2
    exit 1
  fi
  if ! run_pg "$pg/createdb" "${conn[@]}" recovery >"$scratch/restore.log" 2>&1 ||
    ! run_pg "$pg/pg_restore" "${conn[@]}" --exit-on-error --single-transaction --no-owner --no-privileges \
      -d recovery <"$snapshot/hindsight.dump" >>"$scratch/restore.log" 2>&1; then
    printf '备份 %s 的 Hindsight 数据库恢复失败。\n' "$id" >&2
    exit 1
  fi
  if ! stats=$(run_pg "$pg/psql" "${conn[@]}" -XAtq -v ON_ERROR_STOP=1 -d recovery -c \
    "SELECT (SELECT count(*) FROM public.banks), (SELECT count(*) FROM public.memory_units), ('[1,2,3]'::vector <=> '[1,2,3]'::vector) = 0" 2>"$scratch/check.log") ||
    [[ ! "$stats" =~ ^[0-9]+\|[0-9]+\|t$ ]]; then
    printf '备份 %s 的 Hindsight 数据与向量查询校验失败。\n' "$id" >&2
    exit 1
  fi
  run_pg "$pg/dropdb" "${conn[@]}" recovery >"$scratch/drop.log" 2>&1
  printf '备份 %s 已通过研枢工作库与 Hindsight 隔离恢复校验。\n' "$id"
  rm -rf --one-file-system -- "$scratch/work-$id"
done
