#!/usr/bin/env bash
# Sets up the vision model that watches posture during an exercise ("AI coach").
#
# The model runs on this computer, through Ollama. Camera pictures go from the
# station to the model on this machine and nowhere else; the API refuses to
# use a model address that is not local.
#
#   bash scripts/setup-vlm.sh                 # the default model
#   bash scripts/setup-vlm.sh gemma3:4b       # another vision model from the Ollama library
#
# What it does, in order: finds or installs Ollama, starts it, downloads the
# model (about 3 GB), writes the model's address into .env, and times three
# requests so you know what delay to expect. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")/.."

MODEL="${1:-qwen3-vl:4b-instruct}"
FALLBACKS="qwen2.5vl:3b gemma3:4b"
BASE="http://127.0.0.1:11434"
mkdir -p .logs
LOG=".logs/vlm-setup.log"
: > "${LOG}"
say() { echo "$*" | tee -a "${LOG}"; }

find_ollama() {
  if command -v ollama >/dev/null 2>&1; then command -v ollama; return 0; fi
  for p in "/Applications/Ollama.app/Contents/Resources/ollama" "${HOME}/Applications/Ollama.app/Contents/Resources/ollama" /usr/local/bin/ollama /opt/homebrew/bin/ollama; do
    if [ -x "${p}" ]; then echo "${p}"; return 0; fi
  done
  return 1
}

say "== 1/5 尋找 Ollama =="
OLLAMA="$(find_ollama || true)"
if [ -z "${OLLAMA}" ]; then
  say "這台電腦還沒有 Ollama。接下來會執行 Ollama 官方的安裝指令："
  say "    curl -fsSL https://ollama.com/install.sh | sh"
  say "安裝過程可能會要求輸入這台電腦的登入密碼。不想用指令安裝的話，按 Ctrl+C 取消，"
  say "改從 https://ollama.com/download 下載安裝，裝好後再執行一次這支腳本。"
  printf "按 Enter 開始安裝… "
  read -r _
  curl -fsSL https://ollama.com/install.sh | sh 2>&1 | tee -a "${LOG}"
  OLLAMA="$(find_ollama || true)"
  if [ -z "${OLLAMA}" ]; then
    say "安裝後還是找不到 ollama。請從 https://ollama.com/download 下載安裝，再執行一次。"
    exit 1
  fi
fi
say "Ollama：${OLLAMA}"

say "== 2/5 啟動 Ollama =="
up() { curl -fsS -m 2 "${BASE}/api/version" >/dev/null 2>&1; }
if ! up; then
  if [ -d "/Applications/Ollama.app" ] && command -v open >/dev/null 2>&1; then
    open -a Ollama || true
  else
    nohup "${OLLAMA}" serve > .logs/ollama.log 2>&1 &
  fi
  for _ in $(seq 1 40); do
    if up; then break; fi
    sleep 1
  done
fi
if ! up; then
  say "Ollama 沒有在 ${BASE} 回應。請打開 Ollama 應用程式，再執行一次。"
  exit 1
fi
say "Ollama 版本：$(curl -fsS -m 2 "${BASE}/api/version" || true)"

say "== 3/5 下載視覺模型（約 3 GB，視網路速度需要幾分鐘）=="
CHOSEN=""
for m in "${MODEL}" ${FALLBACKS}; do
  say "下載 ${m} …"
  if "${OLLAMA}" pull "${m}"; then CHOSEN="${m}"; break; fi
  say "下載 ${m} 沒有成功，換下一個。"
done
if [ -z "${CHOSEN}" ]; then
  say "模型都沒有下載成功。請確認網路，或指定模型名稱再執行一次。"
  exit 1
fi
say "使用模型：${CHOSEN}"

say "== 4/5 寫入 .env =="
[ -f .env ] || cp .env.example .env
PY="python3"
[ -x api/.venv/bin/python ] && PY="api/.venv/bin/python"
CHOSEN="${CHOSEN}" BASE="${BASE}" "${PY}" - <<'PYEOF'
import os, pathlib, re
p = pathlib.Path(".env")
s = p.read_text(encoding="utf-8")
def put(key, value):
    global s
    line = f"{key}={value}"
    if re.search(rf"^{key}=.*$", s, flags=re.M):
        s = re.sub(rf"^{key}=.*$", line, s, flags=re.M)
    else:
        s = s.rstrip("\n") + "\n" + line + "\n"
put("NOVATERA_VLM_BASE_URL", os.environ["BASE"] + "/v1")
put("NOVATERA_VLM_MODEL", os.environ["CHOSEN"])
p.write_text(s, encoding="utf-8")
print("已寫入 NOVATERA_VLM_BASE_URL 與 NOVATERA_VLM_MODEL")
PYEOF

say "== 5/5 量測延遲（每次都用不同的圖片；第一次另外包含把模型載入記憶體）=="
CHOSEN="${CHOSEN}" BASE="${BASE}" "${PY}" - <<'PYEOF' 2>&1 | tee -a "${LOG}"
import base64, json, os, pathlib, time, urllib.request
# A picture the model has already seen is answered from its cache in a fraction of a second, which says
# nothing about a live camera, where every picture is new. So every request here uses a different picture.
shots = sorted(pathlib.Path("docs/screenshots").glob("station-*.jpg"))[:5]
if len(shots) < 2:
    print("找不到測試用的圖片，略過量測。")
    raise SystemExit(0)
times = []
for i, img in enumerate(shots):
    data = base64.b64encode(img.read_bytes()).decode()
    payload = {
        "model": os.environ["CHOSEN"], "max_tokens": 64, "temperature": 0, "stream": False,
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": '這張畫面裡有沒有人形？只回答一個 JSON 物件：{"person": true 或 false}'},
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + data}},
        ]}],
    }
    t0 = time.time()
    try:
        req = urllib.request.Request(os.environ["BASE"] + "/v1/chat/completions", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=180) as r:
            text = json.loads(r.read())["choices"][0]["message"]["content"]
        dt = time.time() - t0
        if i > 0:
            times.append(dt)
        print(f"第 {i + 1} 張{'（含載入模型）' if i == 0 else ''}：{dt:.1f} 秒，回答：{text.strip()[:60]}")
    except Exception as e:  # noqa: BLE001
        print(f"第 {i + 1} 張失敗：{e}")
if times:
    times.sort()
    print(f"每看一張新畫面大約需要 {times[len(times) // 2]:.1f} 秒（中位數）。")
    print("超過 3 秒的話，提醒會在動作做完一兩下之後才出現；可以改用較小的模型再量一次，例如：")
    print("    bash scripts/setup-vlm.sh qwen3-vl:2b")
PYEOF

say ""
say "完成。API 會自動讀到新的設定；訓練站重新整理後，開機檢查頁會顯示「AI 教練」已設定。"
say "這份紀錄在 ${LOG}。"
