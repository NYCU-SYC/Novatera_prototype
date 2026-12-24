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

兩個功能會用到：做動作時的姿勢提醒（AI 教練），以及環境檢查時的輔助判讀。模型只能在本機或機構的區域網路內，程式會拒絕其他位址。

最簡單的做法是在伺服器這台電腦上執行：

```
bash scripts/setup-vlm.sh
```

它會找到或安裝 [Ollama](https://ollama.com)、下載視覺模型（預設 `qwen3-vl:4b-instruct`，約 3 GB；也可以在指令後面指定別的模型名稱）、把 `NOVATERA_VLM_BASE_URL` 與 `NOVATERA_VLM_MODEL` 寫進 `.env`，並量三次延遲。伺服器會自動讀到新的設定，不用重啟。訓練站重新整理後，開機檢查頁的「AI 教練」會顯示已設定的模型。

已經有 OpenAI 相容的本機端點（llama.cpp server、vLLM、LM Studio）時，直接把位址與模型名稱填進 `.env` 的這兩個變數即可。

姿勢提醒的開關在後台「機構設定 → 功能開關 → VLM 即時姿勢提醒」。沒有設定模型、或開關關閉時，訓練照常進行，姿勢提示只來自骨架規則。運作方式與限制見 docs/ARCHITECTURE.md「AI 教練」。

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
