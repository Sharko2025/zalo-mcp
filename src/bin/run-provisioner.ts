// Provisioner: chương trình DUY NHẤT giữ docker.sock, chỉ 6 lệnh với container Zalo MCP. Chỉ gateway gọi được
// (mạng Docker nội bộ + PROVISIONER_SECRET). Chạy trong container (docker-compose.server.yml).
import { serve } from "@hono/node-server";
import { z } from "zod";
import { dockerSocketApi } from "../provisioner/docker-engine-client.js";
import { provisionerApp } from "../provisioner/provisioner-server.js";
import { createLogger } from "../shared/logger.js";

const env = z
  .object({
    PROVISIONER_SECRET: z.string().regex(/^[0-9a-fA-F]{64,}$/),
    PROVISIONER_IMAGE: z.string().min(1).default("zalo-mcp:current"),
    PROVISIONER_NETWORK: z.string().min(1).default("zalo-mcp-net"),
    PROVISIONER_MEMORY_MB: z.coerce.number().int().min(128).max(8192).default(512),
    PROVISIONER_PORT: z.coerce.number().int().default(3170),
    PUBLIC_URL: z.string().url().transform((u) => u.replace(/\/+$/, "")),
    DOCKER_SOCKET: z.string().default("/var/run/docker.sock"),
  })
  .parse(process.env);
const log = createLogger({ name: "provisioner", level: "info" });
const app = provisionerApp({
  docker: dockerSocketApi(env.DOCKER_SOCKET),
  config: { image: env.PROVISIONER_IMAGE, network: env.PROVISIONER_NETWORK, publicUrl: env.PUBLIC_URL, memoryMb: env.PROVISIONER_MEMORY_MB },
  secretHex: env.PROVISIONER_SECRET,
});
serve({ fetch: app.fetch, hostname: "0.0.0.0", port: env.PROVISIONER_PORT }, () => log.info({ image: env.PROVISIONER_IMAGE, network: env.PROVISIONER_NETWORK }, "provisioner đã chạy"));
process.on("SIGTERM", () => process.exit(0));
