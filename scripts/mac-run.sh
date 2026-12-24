#!/usr/bin/env bash
# 一行完成：檢查環境 → 設定 → 啟動。輸出同時寫進 .logs/，方便事後查看（也讓協助測試的 Claude 讀得到結果）。
#   bash scripts/mac-run.sh
set -uo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p .logs
: > .logs/run-status.txt
bash scripts/mac-doctor.sh 2>&1 | tee .logs/doctor.log
echo "doctor-done" >> .logs/run-status.txt
bash scripts/setup-mac.sh 2>&1 | tee .logs/setup.log
code=${PIPESTATUS[0]}
echo "setup-exit=$code" >> .logs/run-status.txt
if [ "$code" != "0" ]; then
  echo
  echo "設定沒有完成（上面最後幾行是原因）。處理後再執行一次同一行指令即可。"
  exit 1
fi
echo "starting-servers" >> .logs/run-status.txt
bash scripts/dev.sh
