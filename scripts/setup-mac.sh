#!/usr/bin/env bash
# 在 Mac 上第一次設定專案。可以重複執行；已經完成的步驟會略過。
# 它只在這個專案資料夾內安裝東西（web/node_modules、api/.venv），不會改動系統設定。
# 需要先有：Node 22 以上、Python 3.11 以上、PostgreSQL 16（或 Docker Desktop）。
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here"

need() { command -v "$1" >/dev/null 2>&1 || { echo "找不到 $1：$2" >&2; exit 1; }; }
need node "請安裝 Node 22 以上（https://nodejs.org 或 nvm install 22）"
# macOS 內建的 python3 可能是 3.9。依序找一個 3.11 以上的。
PY=""
for cand in python3.13 python3.12 python3.11 python3; do
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then PY="$cand"; break; fi
done
[ -n "$PY" ] || { echo "找不到 Python 3.11 以上（python3 是 $(python3 --version 2>&1)）。請安裝，例如：brew install python@3.12" >&2; exit 1; }
echo "使用 $PY（$($PY --version)）"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || { echo "Node 版本太舊，需要 22 以上（目前 $(node -v)）" >&2; exit 1; }

[ -f .env ] || { cp .env.example .env; echo "已建立 .env（開發用預設值）。"; }

echo "== 網頁：安裝套件 =="
(cd web && npm install --no-fund --no-audit)

echo "== 伺服器：建立 Python 環境 =="
[ -d api/.venv ] || "$PY" -m venv api/.venv
api/.venv/bin/pip install --quiet --upgrade pip
api/.venv/bin/pip install --quiet -e "api[dev]"

echo "== 姿勢模型 =="
bash scripts/fetch-models.sh || echo "模型沒有下載成功。其餘設定會繼續；之後請再執行一次 bash scripts/fetch-models.sh。訓練站需要這個檔案才能開始待機。"

echo "== 資料庫 =="
if (cd api && .venv/bin/python -c "from app.db import engine; engine().connect().close()") 2>/dev/null; then
  (cd api && .venv/bin/alembic upgrade head)
  (cd api && .venv/bin/python -m app.seed)
else
  cat <<'MSG'
連不上 PostgreSQL。請擇一啟動資料庫後，再執行一次這個指令：
  A. 有 Docker Desktop： docker compose up -d db
  B. 用 Homebrew：        brew install postgresql@16 && brew services start postgresql@16
                          createuser -s novatera 2>/dev/null; psql postgres -c "ALTER USER novatera PASSWORD 'novatera_dev'"
                          createdb -O novatera novatera; createdb -O novatera novatera_test
MSG
  exit 1
fi
echo
echo "設定完成。啟動：bash scripts/dev.sh"
