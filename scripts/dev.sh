#!/usr/bin/env bash
# 同時啟動伺服器（:8000）與網頁（:5173）。Ctrl+C 一起結束。
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here"
trap 'kill 0' EXIT
(cd api && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload) &
(cd web && npm run dev -- --host 127.0.0.1 --port 5173) &
echo "開啟 http://localhost:5173  （訓練站請用 Chrome，並允許鏡頭）"
wait
