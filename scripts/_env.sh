# 由其他腳本 source：選出可用的 Node 與 Python。相容 macOS 內建的 bash 3.2。
node_ok() { command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)'; }
if ! node_ok && [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  # nvm 是 shell 函式，子行程看不到；在這裡載入，改用已安裝的 22 以上版本（不會安裝新版本）。
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1 || true
  for v in 24 23 22; do nvm use "$v" >/dev/null 2>&1 && node_ok && break; done
fi
PY=""
for cand in python3.13 python3.12 python3.11 python3; do
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then PY="$cand"; break; fi
done
