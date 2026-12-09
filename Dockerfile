# Zalo MCP: một container cho MỘT người dùng (DEPLOY_MODE=gateway, đứng sau zalo-gateway) hoặc chạy thử trên máy.
# Dữ liệu (DB, cookie Zalo đã mã hóa, khóa app, media, token MCP) nằm ở /app/data - gắn volume, không nằm trong image.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    DASHBOARD_HOST=0.0.0.0 \
    DASHBOARD_PORT=3210 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

WORKDIR /app
RUN corepack enable

# Cài thư viện trước (đổi code không phải cài lại). tsx chạy TypeScript lúc chạy nên giữ cả devDependencies.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
COPY web ./web
RUN pnpm build:web \
    && mkdir -p /app/data \
    && chown -R node:node /app/data

USER node
VOLUME ["/app/data"]
EXPOSE 3210

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3210/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "src/bin/run-archive-daemon.ts"]
