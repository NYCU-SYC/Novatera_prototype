# NOVATERA：一個映像檔，同時提供 API 與打包好的網頁。
#   docker build -f deploy/Dockerfile -t novatera .
# 尚未在實際主機上建置與驗證（開發環境沒有 Docker 服務）。

# ---- 打包網頁 ----
FROM node:22-slim AS web
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci
COPY web/ web/
COPY scripts/fetch-models.sh scripts/_env.sh scripts/
# 姿勢模型檔不在版本控制裡，建置時下載（來源見 scripts/fetch-models.sh）。
RUN bash scripts/fetch-models.sh
RUN cd web && npm run build

# ---- 伺服器 ----
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 NOVATERA_ENV=production NOVATERA_WEB_DIST=/app/web/dist NOVATERA_CORS_ORIGINS=
WORKDIR /app/api
COPY api/pyproject.toml ./
COPY api/app ./app
COPY api/migrations ./migrations
COPY api/alembic.ini ./
RUN pip install --no-cache-dir . && useradd --system --uid 10001 novatera
COPY --from=web /src/web/dist /app/web/dist
USER novatera
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=4).status == 200 else 1)"
# 一個行程：即時連線與登入嘗試次數都記在這個行程的記憶體裡（見 docs/ARCHITECTURE.md）。
# --proxy-headers：位在反向代理後面，登入限制要看到真正的來源位址。
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--proxy-headers", "--forwarded-allow-ips", "*"]
