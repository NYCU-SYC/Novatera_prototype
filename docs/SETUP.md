# 安裝與執行

## 需要的軟體

| 軟體 | 版本 | 用途 |
| --- | --- | --- |
| Node.js | 22 以上 | 前端 |
| Python | 3.11 以上 | 後端 |
| PostgreSQL | 16 | 資料庫（可用 `docker compose up -d db` 代替安裝） |
| Chrome | 最新版 | 訓練站（鏡頭、姿勢模型、合成語音） |

## 步驟

```bash
git clone https://github.com/NYCU-SYC/Novatera_prototype.git && cd Novatera_prototype
bash scripts/setup-mac.sh
bash scripts/dev.sh
```

`setup-mac.sh` 做的事（都在專案資料夾內，不改系統設定）：

1. 沒有 `.env` 時，從 `.env.example` 複製一份。
2. `web/` 執行 `npm install`。
3. 建立 `api/.venv` 並安裝後端套件。
4. `scripts/fetch-models.sh`：下載姿勢模型 `pose_landmarker_lite.task` 到 `web/public/models/`。來源是 Google MediaPipe Pose Landmarker 指南「Models」一節連結的檔案（位於 huggingface.co/litert-community）。模型檔不放進版本控制。
5. 建立資料表（Alembic）並建立示範機構（`python -m app.seed`）。資料庫已有機構時不做任何變更。

連不上 `.env` 裡的 PostgreSQL 時，腳本改用**專案自己的資料庫**：資料放在 `.pgdata/`，只聽 127.0.0.1 的 5433 埠，不註冊系統服務；系統上沒有 PostgreSQL 的程式時，會在 `api/.venv` 裡安裝 `pgserver` 套件帶的那一份（不需要 Homebrew，不更動系統）。`scripts/dev.sh` 會跟著開關它；刪掉 `.pgdata/` 就完全移除。這個資料庫本機連線不需要密碼，僅供開發。

只想用一行完成檢查、設定與啟動：`bash scripts/mac-run.sh`（輸出同時寫進 `.logs/`）。

## 第一次使用的順序

1. 開 `http://localhost:5173/login`，用示範的**治療師**帳號登入，看後台。
2. 另開一個 Chrome 視窗到 `/station`，輸入「1 號站」配對碼，按「開始待機」並允許鏡頭。
3. 用**現場人員**帳號登入 `/staff`：點一位長者 → 勾完環境檢查 → 開始。
4. 訓練結束後回後台看「成效報表」；用手機尺寸開 `/family`，輸入家屬開通碼。

沒有鏡頭或想快速看完整流程時，開發模式另有 `/dev/station-live`：同一套訓練站，但用**測試假人**取代鏡頭與姿勢模型，畫面會標示「重播模式」，產生的紀錄一律是示範資料。這個路由不會進正式版。

## 環境變數

完整清單與說明在 `.env.example`。重點：

| 變數 | 必填 | 說明 |
| --- | --- | --- |
| `NOVATERA_DATABASE_URL` | 是 | PostgreSQL 連線字串 |
| `NOVATERA_SECRET_KEY` | 正式環境必填 | 至少 32 字元；`NOVATERA_ENV=production` 時沒設定會拒絕啟動 |
| `NOVATERA_LLM_PROVIDER` / `_BASE_URL` / `_API_KEY` / `_MODEL` | 否 | 文字生成。留空時使用固定句型與規則 |
| `NOVATERA_VLM_BASE_URL` / `_MODEL` | 否 | 本機視覺模型，只接受本機或區域網路位址 |
| `NOVATERA_SEED_PASSWORD` | 否 | 示範帳號密碼；留空會隨機產生並顯示一次 |

金鑰只放在 `.env`。程式碼、版本控制與對話紀錄裡都不應該出現金鑰。

### 設定語言模型（選用）

```
NOVATERA_LLM_PROVIDER=anthropic
NOVATERA_LLM_API_KEY=（您的金鑰）
NOVATERA_LLM_MODEL=（模型名稱）
```

或任何相容 OpenAI Chat Completions 的服務（`openai-compatible` 加上 `NOVATERA_LLM_BASE_URL`）。設定後重啟伺服器，後台「機構設定 → 功能開關」會顯示「語言模型已設定」。使用語言模型會產生費用，並把去識別化的數字送到該服務。

### 設定本機視覺模型（選用）

在機構內的電腦執行 llama.cpp server 並載入小型視覺語言模型，把位址填入 `NOVATERA_VLM_BASE_URL`（例如 `http://127.0.0.1:8080/v1`）。這項功能只用於環境檢查時的輔助判讀，結果不會替人員勾選任何項目。

## 測試

```bash
cd web && npm test            # 單元測試：幾何、計次、代償、回饋、語音佇列、整段訓練流程
cd web && npx tsc -b --noEmit # 型別檢查
cd web && npm run lint        # oxlint
cd api && .venv/bin/python -m pytest          # API 測試（使用另一個資料庫 novatera_test）
cd web && node e2e/full.mjs <截圖資料夾> <示範帳號密碼>   # 端到端：需要 dev.sh 正在執行
```

## 正式部署前必須完成的事

這個版本**還不能直接上線**。至少需要：

- 職能治療師在「機構設定 → 臨床簽核」逐項確認 26 項臨床參數並簽核。
- HTTPS（瀏覽器只在 HTTPS 或 localhost 提供鏡頭）、`NOVATERA_ENV=production`、隨機的 `NOVATERA_SECRET_KEY`、資料庫的獨立帳密與備份。
- `cd web && npm run build` 後由 API 提供 `web/dist`（同一個網域），或放在反向代理後面並轉送 `/api` 與 `/ws`。
- 資安檢測、個資與同意書的法務確認、以同意參與者的影片完成動作判定的驗證。
