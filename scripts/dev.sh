#!/usr/bin/env bash
# 同時啟動伺服器（:8000）與網頁（:5173）。Ctrl+C 一起結束。
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here"
. scripts/_env.sh
mkdir -p .logs
# 專案自己的資料庫（如果設定時建立過）跟著一起開、一起關。
if [ -f .pgdata/PG_VERSION ]; then bash scripts/local-db.sh start >/dev/null; fi
trap 'bash scripts/local-db.sh stop; kill 0' EXIT
# 兩邊的輸出同時顯示在這裡並寫進 .logs/，方便事後查看。
(cd api && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload 2>&1 | tee ../.logs/api.log) &
(cd web && npm run dev -- --host 127.0.0.1 --port 5173 2>&1 | tee ../.logs/web.log) &
echo "開啟 http://localhost:5173  （訓練站請用 Chrome，並允許鏡頭）"
wait
