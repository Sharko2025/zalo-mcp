import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../config/env.js";
import { parseGatewayEnv, type GatewayEnv } from "./gateway-env.js";
import { openGatewayDb, seedOfficeIps } from "./gateway-store.js";
import { provisionerClient } from "./provisioner-client.js";

/** Phần dùng chung của tiến trình gateway và lệnh quản trị dòng lệnh: cấu hình, gateway.db, khóa mã hóa, provisioner */
export function openGatewayRuntime() {
  const env: GatewayEnv = parseGatewayEnv(process.env);
  const dataDir = path.resolve(PROJECT_ROOT, env.GATEWAY_DATA_DIR);
  fs.mkdirSync(dataDir, { recursive: true });
  const db = openGatewayDb(path.join(dataDir, "gateway.db"));
  seedOfficeIps(db, env.officeIps);
  // Khóa mã hóa bí mật trong gateway.db: tự sinh lần đầu, KHÔNG bao giờ sinh lại (mất khóa = mất khóa ký của mọi container)
  const keyFile = path.join(dataDir, "gateway-secrets.json");
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, JSON.stringify({ keyHex: randomBytes(32).toString("hex") }), { mode: 0o600, flag: "wx" });
  const keyHex = String((JSON.parse(fs.readFileSync(keyFile, "utf8")) as { keyHex?: string }).keyHex ?? "");
  if (!/^[0-9a-f]{64}$/.test(keyHex)) throw new Error(`${keyFile} hỏng - khôi phục từ bản sao lưu, KHÔNG xóa`);
  const provisioner = provisionerClient(env.PROVISIONER_URL, env.PROVISIONER_SECRET);
  const version = (JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8")) as { version: string }).version;
  return { env, db, keyHex, provisioner, version };
}
