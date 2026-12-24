#!/usr/bin/env bash
# 列出這台 Mac 上和本專案有關的軟體，不安裝也不更動任何東西。
v() { if command -v "$1" >/dev/null 2>&1; then printf '%-10s %s  (%s)\n' "$1" "$("$@" 2>&1 | head -1)" "$(command -v "$1")"; else printf '%-10s 沒有安裝\n' "$1"; fi; }
echo "macOS      $(sw_vers -productVersion 2>/dev/null) $(uname -m)"
v node --version
v npm --version
for p in python3.13 python3.12 python3.11 python3; do v "$p" --version; done
v brew --version
v psql --version
v pg_isready
v docker --version
v git --version
ls -d /Applications/Postgres.app 2>/dev/null && echo "Postgres.app 已安裝"
for d in /opt/homebrew/opt/postgresql@1[4-8] /usr/local/opt/postgresql@1[4-8]; do [ -d "$d" ] && echo "Homebrew PostgreSQL: $d"; done
if command -v pg_isready >/dev/null 2>&1; then pg_isready -h 127.0.0.1 -p 5432; else (nc -z 127.0.0.1 5432 >/dev/null 2>&1 && echo "5432 埠有服務在聽") || echo "5432 埠沒有服務"; fi
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --version 2>/dev/null || echo "Chrome     沒有在 /Applications 找到"
for port in 5173 8000; do (nc -z 127.0.0.1 $port >/dev/null 2>&1 && echo "$port 埠已被使用") || echo "$port 埠可用"; done
