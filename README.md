# NOVATERA AI 智慧復健系統

給日照中心與長照機構使用的坐姿復健訓練系統：一支鏡頭、一台螢幕，帶長者做完治療師排定的動作，並把紀錄交給治療師審閱。

**這是訓練輔助工具，不是醫療器材。** 它不做診斷，不產生治療處方，也不取代治療師的判斷。鏡頭畫面只在訓練站上即時分析，不儲存、不傳送。

## 目前的狀態（2026-12-24）

系統處於**示範模式**：所有臨床參數都是開發用的起始值，尚未經職能治療師簽核；真實鏡頭與姿勢模型的即時辨識**尚未在實機上執行過**。詳見 [docs/QUALITY.md](docs/QUALITY.md) 的完成度與未完成清單，請先讀那一份。

## 五個入口

| 入口 | 網址 | 使用者 | 裝置 |
| --- | --- | --- | --- |
| 訓練站 | `/station` | 長者（由人員啟動） | 接電視或平板的電腦，Chrome，需要鏡頭 |
| 人員 App | `/staff` | 現場照服員 | 平板或手機 |
| 治療師後台 | `/console` | 治療師、機構主管 | 電腦瀏覽器 |
| 家屬 | `/family` | 家屬 | 手機瀏覽器，不需下載 App |
| **居家版** | `/home` | 自己在家運動的人（不用登入） | 電腦、平板或手機，Chrome，需要鏡頭 |

居家版（B2C）是 2026-12-25 新增的，另有一分鐘體驗 `/home/demo`。它的說明、迭代紀錄、測試結果與評分都在 [docs/HOME.md](docs/HOME.md)。

## 第一次在 Mac 上執行

```bash
bash scripts/setup-mac.sh     # 安裝套件、下載姿勢模型、建立資料庫與示範資料
bash scripts/dev.sh           # 啟動後開啟 http://localhost:5173
```

`setup-mac.sh` 會顯示三個示範帳號的密碼、三台訓練站的配對碼與一組家屬開通碼（只顯示一次）。完整步驟與環境變數見 [docs/SETUP.md](docs/SETUP.md)。

## 資料夾

```
web/     React + TypeScript 前端（四個入口都在這裡）
  src/core/         姿勢幾何、計次、代償、回饋決策、訓練流程：純 TypeScript，沒有畫面
  src/perception/   鏡頭與姿勢模型（MediaPipe Pose Landmarker，在瀏覽器內執行）
  src/station/      訓練站畫面與執行環境
  src/home/         居家版：自主訓練流程、畫面、本機紀錄、AI 教練
  src/staff/ src/console/ src/family/   其餘三個入口
  src/design/       共用元件
api/     FastAPI + PostgreSQL 後端
docs/    架構、設計系統、需求對照、測試紀錄、品質自評、螢幕截圖
scripts/ 設定、啟動與下載模型
```

## 文件

- [AGENTS.md](AGENTS.md)：給接手開發的 AI 助理（Codex 等）的說明：固定要求、已定的設計、指令、現況、下一步、容易踩到的地方

- [docs/HOME.md](docs/HOME.md)：居家版（B2C）：流程、混合架構、一分鐘體驗、迭代紀錄、評分、未驗證清單
- [docs/QUALITY.md](docs/QUALITY.md)：品質自評、已完成／未完成／尚未驗證清單
- [docs/TRACEABILITY.md](docs/TRACEABILITY.md)：28 頁需求與實作對照、六條流程的測試結果
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：系統架構、資料流、資料表、權限、AI 的使用界線
- [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md)：設計系統
- [docs/SETUP.md](docs/SETUP.md)：安裝、環境變數、測試、部署前注意事項
- [docs/TEST_LOG.md](docs/TEST_LOG.md)：測試與除錯紀錄
- [docs/DEV_LOG.md](docs/DEV_LOG.md)：開發決策、對規格的解讀、新增的假設
