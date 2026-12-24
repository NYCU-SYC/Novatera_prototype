#!/usr/bin/env bash
# 備份資料庫到 backups/（只讀取，不會更動資料庫）。
#
#   bash scripts/backup.sh                 # 備份一次，保留最近 14 份
#   KEEP=30 bash scripts/backup.sh         # 保留最近 30 份
#   bash scripts/backup.sh --check         # 備份後，把最新一份還原到暫時的資料庫，逐表比對筆數，再刪掉暫時資料庫
#
# 資料庫位址讀 NOVATERA_DATABASE_URL（環境變數，或專案根目錄的 .env）。
# 備份檔含個資：權限設為只有擁有者可讀，請放在加密磁碟，異地另存一份。
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
url="${NOVATERA_DATABASE_URL:-}"
if [ -z "$url" ] && [ -f "$here/.env" ]; then
  url="$(grep -E '^NOVATERA_DATABASE_URL=' "$here/.env" | tail -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//')"
fi
[ -n "$url" ] || { echo "找不到 NOVATERA_DATABASE_URL。" >&2; exit 1; }
url="${url/postgresql+psycopg:/postgresql:}"
command -v pg_dump >/dev/null 2>&1 || { echo "找不到 pg_dump，請先安裝 PostgreSQL 用戶端工具。" >&2; exit 1; }

dest="${BACKUP_DIR:-$here/backups}"
keep="${KEEP:-14}"
mkdir -p "$dest"
chmod 700 "$dest"
umask 077
out="$dest/novatera-$(date +%Y%m%d-%H%M%S).dump"
pg_dump --format=custom --no-owner --no-privileges --file "$out.part" "$url"
mv "$out.part" "$out"
size=$(wc -c < "$out" | tr -d ' ')
echo "已備份：$out（$((size / 1024)) KB）"

# 只留最近的幾份。
ls -1t "$dest"/novatera-*.dump 2>/dev/null | tail -n +"$((keep + 1))" | while read -r old; do rm -f "$old"; echo "已移除舊備份：$old"; done

if [ "${1:-}" = "--check" ]; then
  scratch="novatera_restore_check_$$"
  admin="${url%/*}/postgres"
  target="${url%/*}/$scratch"
  cleanup() { psql -q "$admin" -c "DROP DATABASE IF EXISTS \"$scratch\"" >/dev/null 2>&1 || true; }
  trap cleanup EXIT
  psql -q "$admin" -c "CREATE DATABASE \"$scratch\"" >/dev/null
  pg_restore --no-owner --no-privileges --dbname "$target" "$out"
  tables="$(psql -At "$url" -c "select tablename from pg_tables where schemaname = 'public' order by 1")"
  bad=0
  total=0
  for t in $tables; do
    a="$(psql -At "$url" -c "select count(*) from \"$t\"")"
    b="$(psql -At "$target" -c "select count(*) from \"$t\"")"
    total=$((total + b))
    if [ "$a" != "$b" ]; then echo "  筆數不同：$t（目前 $a，還原後 $b）"; bad=1; fi
  done
  n=$(echo "$tables" | wc -w | tr -d ' ')
  if [ "$bad" = 0 ]; then echo "還原檢查通過：$n 張表、共 $total 筆，和目前的資料庫筆數相同。"; else echo "還原檢查沒有通過。" >&2; exit 1; fi
fi
