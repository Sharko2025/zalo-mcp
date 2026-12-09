# Zalo MCP: MỘT image cho cả ba vai trò (docker-compose.server.yml chọn lệnh chạy):
# - container của từng người dùng (mặc định, DEPLOY_MODE=gateway) - provisioner tạo;
# - zalo-gateway (src/bin/run-gateway.ts) - cửa vào, đăng nhập Google, trang Quản trị;
# - provisioner (src/bin/run-provisioner.ts) - giữ docker.sock, 6 lệnh cố định.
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
COPY gateway-web ./gateway-web
RUN pnpm build:web \
    && pnpm build:gateway-web \
    && mkdir -p /app/data /app/gateway-data \
    && chown -R node:node /app/data /app/gateway-data

USER node
VOLUME ["/app/data"]
EXPOSE 3210

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3210/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "src/bin/run-archive-daemon.ts"]
