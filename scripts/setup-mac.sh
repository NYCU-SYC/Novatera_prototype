#!/usr/bin/env bash
# 在 Mac 上第一次設定專案。可以重複執行；已經完成的步驟會略過。
# 它只在這個專案資料夾內安裝東西（web/node_modules、api/.venv），不會改動系統設定。
# 需要先有：Node 22 以上、Python 3.11 以上、PostgreSQL 16（或 Docker Desktop）。
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here"

. scripts/_env.sh
node_ok || { echo "需要 Node 20.19 以上或 22.12 以上（目前：$(node -v 2>/dev/null || echo 沒有安裝)）。請安裝，例如：nvm install 22" >&2; exit 1; }
[ -n "$PY" ] || { echo "找不到 Python 3.11 以上（python3 是 $(python3 --version 2>&1)）。請安裝，例如：brew install python@3.12" >&2; exit 1; }
echo "使用 Node $(node -v)、$($PY --version)"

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
db_ok() { (cd api && .venv/bin/python -c "from app.db import engine; engine().connect().close()") 2>/dev/null; }
if ! db_ok; then
  echo ".env 裡的資料庫連不上，改用專案自己的 PostgreSQL（資料在 .pgdata/，5433 埠，不註冊系統服務）。"
  if ! bash scripts/local-db.sh bin >/dev/null 2>&1; then
    if command -v brew >/dev/null 2>&1; then
      printf '這台電腦沒有 PostgreSQL。要用 Homebrew 安裝 postgresql@16 嗎？只安裝程式，不會設成開機啟動。[y/N] '
      read -r ans || ans=""
      case "$ans" in
        y|Y|yes|YES) brew install postgresql@16 ;;
        *) echo "沒有安裝。之後可以自行安裝 PostgreSQL 16（或 Docker：docker compose up -d db），再執行一次這個指令。"; exit 1 ;;
      esac
    else
      echo "這台電腦沒有 PostgreSQL，也沒有 Homebrew。請先安裝其中一種：PostgreSQL 16、Postgres.app，或 Docker Desktop（docker compose up -d db），再執行一次。" >&2
      exit 1
    fi
  fi
  url="$(bash scripts/local-db.sh start)"
  # 把 .env 的連線字串換成專案自己的資料庫；原本那一行留作註解。
  "$PY" - "$url" <<'PYEOF'
import pathlib, sys
p = pathlib.Path('.env'); out = []; done = False
for line in p.read_text(encoding='utf-8').splitlines():
    if line.startswith('NOVATERA_DATABASE_URL=') and not done:
        out += ['# ' + line, 'NOVATERA_DATABASE_URL=' + sys.argv[1]]; done = True
    else:
        out.append(line)
if not done: out.append('NOVATERA_DATABASE_URL=' + sys.argv[1])
p.write_text('\n'.join(out) + '\n', encoding='utf-8')
PYEOF
  db_ok || { echo "專案自己的資料庫也連不上，請看 .logs/postgres.log。" >&2; exit 1; }
fi
(cd api && .venv/bin/alembic upgrade head)
(cd api && .venv/bin/python -m app.seed)
echo
echo "設定完成。啟動：bash scripts/dev.sh"
