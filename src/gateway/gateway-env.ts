import { z } from "zod";
import { parseIpRanges } from "./office-ip-allowlist.js";

/**
 * Cấu hình zalo-gateway (đọc từ biến môi trường / .env trên server). Module thuần: chỉ parse một object nguồn.
 * Thiếu IP văn phòng thì KHÔNG chạy: trang web, đăng nhập Google, quét QR Zalo chỉ mở từ IP văn phòng.
 */
const csv = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
const flag = z.enum(["true", "false", "1", "0"]).default("false").transform((v) => v === "true" || v === "1");

export const gatewayEnvSchema = z.object({
  GATEWAY_HOST: z.string().min(1).default("127.0.0.1"),
  GATEWAY_PORT: z.coerce.number().int().min(1).max(65535).default(3160),
  /** Địa chỉ ngoài, vd https://zalo-mcp.dev.pebsteel.com (redirect Google = <PUBLIC_URL>/auth/callback) */
  PUBLIC_URL: z.string().url().transform((u) => u.replace(/\/+$/, "")),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  /** Ký cookie phiên + cookie đăng nhập dở; đổi là mọi người phải đăng nhập lại */
  SESSION_SECRET: z.string().regex(/^[0-9a-fA-F]{64,}$/, "phải là hex >= 64 ký tự"),
  /** IP văn phòng ban đầu (IP lẻ hoặc dải CIDR, cách nhau dấu phẩy). Bắt buộc. Sau đó admin sửa trên trang Quản trị */
  OFFICE_IPS: z
    .string()
    .min(1, "bắt buộc - không có IP văn phòng thì không mở trang web")
    .refine((v) => parseIpRanges(csv(v)).ok, "có IP / dải IP sai cú pháp"),
  ALLOWED_EMAIL_DOMAINS: z.string().default("pebsteel.com,pebsteel.com.vn").transform((v) => csv(v).map((d) => d.toLowerCase().replace(/^@/, ""))),
  /** Admin đầu tiên (cách nhau dấu phẩy): luôn là admin, không bỏ quyền được trên trang */
  BOOTSTRAP_ADMINS: z.string().min(1).transform((v) => csv(v).map((e) => e.toLowerCase())),
  /** Chỉ tin header X-Real-IP khi kết nối tới từ các IP này (nginx trên máy, qua Docker) */
  TRUSTED_PROXY_IPS: z.string().default("127.0.0.1,::1,::ffff:127.0.0.1,172.31.250.1").transform(csv),
  GATEWAY_DATA_DIR: z.string().min(1).default("./gateway-data"),
  PROVISIONER_URL: z.string().url().default("http://zmcp-provisioner:3170"),
  PROVISIONER_SECRET: z.string().regex(/^[0-9a-fA-F]{64,}$/, "phải là hex >= 64 ký tự"),
  /** Cổng dashboard trong mỗi container người dùng */
  INSTANCE_PORT: z.coerce.number().int().default(3210),
  /**
   * Trả file mô tả máy chủ MCP (RFC 9728, /.well-known/oauth-protected-resource) có tên hiển thị, để Claude Desktop / Claude.ai
   * điền sẵn tên connector. Không khai báo máy chủ OAuth nào (vẫn dùng token Bearer). false = các đường đó trả 404 như cũ
   */
  MCP_RESOURCE_METADATA: flag,
  MCP_RESOURCE_NAME: z.string().trim().min(1).max(80).default("Pebsteel Zalo MCP"),
  /**
   * Kết nối OAuth (ChatGPT web) ở /mcp-oauth: chỉ ứng dụng có địa chỉ trả về https trên các tên miền này (kể cả tên miền
   * con) mới đăng ký / xin quyền được. Bật / tắt OAuth: trang Quản trị
   */
  OAUTH_ALLOWED_HOSTS: z
    .string()
    .default("chatgpt.com,openai.com,claude.ai,claude.com")
    .transform((v) => csv(v).map((h) => h.toLowerCase()))
    .refine((v) => v.length > 0 && v.every((h) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)), "tên miền sai cú pháp"),
  /** CHỈ để chạy thử trên máy: /auth/dev?email=... đăng nhập không qua Google, chỉ nhận từ 127.0.0.1 */
  DEV_LOGIN: flag,
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type GatewayEnv = z.infer<typeof gatewayEnvSchema> & { officeIps: string[] };

export function parseGatewayEnv(source: Record<string, string | undefined>): GatewayEnv {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const r = gatewayEnvSchema.safeParse(cleaned);
  if (!r.success) {
    throw new Error(`Cấu hình gateway không hợp lệ:\n${r.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  }
  return { ...r.data, officeIps: csv(r.data.OFFICE_IPS) };
}
