// zalo-gateway: cửa vào duy nhất (sau nginx) - đăng nhập Google, IP văn phòng, chuyển tới container của từng người,
// /mcp theo token, trang Quản trị. Chạy trong container (docker-compose.server.yml). Cấu hình: biến môi trường.
import path from "node:path";
import { serve } from "@hono/node-server";
import { PROJECT_ROOT } from "../config/env.js";
import { createGatewayApp } from "../gateway/gateway-app.js";
import { gmailSender } from "../gateway/gateway-mailer.js";
import { openGatewayRuntime } from "../gateway/gateway-runtime.js";
import { createLogger } from "../shared/logger.js";

const rt = openGatewayRuntime();
const log = createLogger({ name: "gateway", level: rt.env.LOG_LEVEL });
const app = createGatewayApp({
  ...rt,
  sendMail: gmailSender(rt.db, rt.keyHex),
  webDistDir: path.join(PROJECT_ROOT, "gateway-web", "dist"),
  log,
});
const server = serve({ fetch: app.fetch, hostname: rt.env.GATEWAY_HOST, port: rt.env.GATEWAY_PORT }, () =>
  log.info({ url: rt.env.PUBLIC_URL, port: rt.env.GATEWAY_PORT, devLogin: rt.env.DEV_LOGIN }, "zalo-gateway đã chạy"),
);
const stop = () => {
  server.close();
  rt.db.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
