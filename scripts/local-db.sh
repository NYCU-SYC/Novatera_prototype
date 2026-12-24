#!/usr/bin/env bash
# 專案自己的 PostgreSQL，只在預設的資料庫連不上時使用。
# 資料放在專案資料夾的 .pgdata/，只聽 127.0.0.1 的 5433 埠，不註冊任何系統服務；
# 刪掉 .pgdata/ 就完全移除。僅供本機開發：本機連線不需要密碼。
#   bash scripts/local-db.sh start | stop | status | bin
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
data="$here/.pgdata"
port=5433

find_bin() {
  local d
  if command -v initdb >/dev/null 2>&1 && command -v pg_ctl >/dev/null 2>&1; then dirname "$(command -v initdb)"; return 0; fi
  for d in /opt/homebrew/opt/postgresql@18/bin /opt/homebrew/opt/postgresql@17/bin /opt/homebrew/opt/postgresql@16/bin /opt/homebrew/opt/postgresql@15/bin /opt/homebrew/opt/postgresql@14/bin \
           /usr/local/opt/postgresql@18/bin /usr/local/opt/postgresql@17/bin /usr/local/opt/postgresql@16/bin /usr/local/opt/postgresql@15/bin /usr/local/opt/postgresql@14/bin \
           /Applications/Postgres.app/Contents/Versions/latest/bin /usr/lib/postgresql/17/bin /usr/lib/postgresql/16/bin /usr/lib/postgresql/15/bin; do
    if [ -x "$d/initdb" ] && [ -x "$d/pg_ctl" ]; then echo "$d"; return 0; fi
  done
  return 1
}

case "${1:-}" in
  bin)
    find_bin ;;
  start)
    bin="$(find_bin)" || { echo "找不到 PostgreSQL 的程式（initdb、pg_ctl）。" >&2; exit 3; }
    mkdir -p "$here/.logs"
    if [ ! -f "$data/PG_VERSION" ]; then
      "$bin/initdb" -D "$data" -U novatera --auth=trust --encoding=UTF8 --locale=C >/dev/null
    fi
    if ! "$bin/pg_ctl" -D "$data" status >/dev/null 2>&1; then
      "$bin/pg_ctl" -D "$data" -l "$here/.logs/postgres.log" -o "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp" -w start >/dev/null
    fi
    for db in novatera novatera_test; do
      "$bin/psql" -h 127.0.0.1 -p "$port" -U novatera -d postgres -tAc "select 1 from pg_database where datname='$db'" | grep -q 1 \
        || "$bin/createdb" -h 127.0.0.1 -p "$port" -U novatera "$db"
    done
    echo "postgresql+psycopg://novatera@127.0.0.1:$port/novatera" ;;
  stop)
    if [ -f "$data/postmaster.pid" ] && bin="$(find_bin)"; then "$bin/pg_ctl" -D "$data" -m fast stop >/dev/null 2>&1 || true; fi ;;
  status)
    if [ -f "$data/PG_VERSION" ] && bin="$(find_bin)" && "$bin/pg_ctl" -D "$data" status >/dev/null 2>&1; then echo "running on 127.0.0.1:$port"; else echo "not running"; fi ;;
  *)
    echo "用法：bash scripts/local-db.sh start|stop|status|bin" >&2; exit 2 ;;
esac
