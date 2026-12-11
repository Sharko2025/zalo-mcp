import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/**
 * Token cho MCP qua HTTPS (`/mcp`), mỗi container (người dùng) một kho riêng: `data/instance.db` - không gắn với nick
 * Zalo (đổi nick vẫn dùng token cũ; quyền gửi theo nick đang dùng: Chỉ đọc / Mở gửi tin).
 *
 * Token = `zmcp_<mã người dùng>_<32 byte ngẫu nhiên base64url>`. Gateway nhìn mã người dùng để chuyển tới đúng
 * container; container so khớp phần còn lại. Chỉ lưu SHA-256 của cả token (token đủ ngẫu nhiên nên không cần băm chậm),
 * tra theo bản băm nên không lộ gì qua thời gian so sánh. Token chỉ trả về MỘT lần lúc tạo.
 *
 * Hai kiểu token, mỗi kiểu chỉ dùng ở MỘT địa chỉ:
 * - token thường (client = null): người dùng tự tạo ở Cài đặt, dùng ở `/mcp`;
 * - token OAuth (client = tên miền ứng dụng, vd chatgpt.com): gateway tạo sau khi người dùng bấm Cho phép, dùng ở
 *   `/mcp-oauth`. Admin tắt OAuth thì gateway đóng `/mcp-oauth`, mọi token OAuth thôi dùng được ngay.
 *
 * Nhật ký gọi: lúc, token, phương thức / tool, kết quả, IP. Không ghi nội dung. Giữ MAX_CALL_LOG dòng gần nhất.
 */
/** 0 = không bao giờ hết hạn (chỉ hết khi thu hồi) */
export const TOKEN_LIFETIMES_DAYS = [30, 90, 180, 365, 0] as const;
/** Mốc hết hạn của token "không bao giờ hết hạn" (cột expires_at bắt buộc có giá trị) */
export const NEVER_EXPIRES = "9999-12-31T23:59:59.999Z";
export const MAX_ACTIVE_TOKENS = 20;
export const MAX_CALL_LOG = 2000;
const DAY_MS = 86_400_000;

export type McpTokenRecord = {
  id: number;
  name: string;
  /** Đầu token để nhận ra (zmcp_u3_7fK2…), không đủ để dùng */
  prefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** Token OAuth: tên miền ứng dụng được cấp (chatgpt.com); null = token thường */
  client: string | null;
};

/** Địa chỉ MCP mà yêu cầu đi vào: `/mcp` (token thường) hay `/mcp-oauth` (token OAuth) */
export type McpVia = "token" | "oauth";

export type McpCallOutcome = "ok" | "tool_error" | "unauthorized" | "rate_limited" | "blocked" | "error";
export type McpCallRecord = {
  at: string;
  tokenName: string | null;
  method: string;
  tool: string | null;
  outcome: McpCallOutcome;
  ip: string | null;
  /** Địa chỉ đi vào: /mcp (token) hay /mcp-oauth (OAuth); null với dòng ghi trước khi có cột này */
  via: McpVia | null;
};

export function openInstanceDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS mcp_tokens (
      id           INTEGER PRIMARY KEY,
      name         TEXT NOT NULL,
      prefix       TEXT NOT NULL,
      hash         TEXT NOT NULL UNIQUE,
      created_at   TEXT NOT NULL,
      expires_at   TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at   TEXT
    );
    CREATE TABLE IF NOT EXISTS mcp_calls (
      id         INTEGER PRIMARY KEY,
      at         TEXT NOT NULL,
      token_id   INTEGER,
      token_name TEXT,
      method     TEXT NOT NULL,
      tool       TEXT,
      outcome    TEXT NOT NULL,
      ip         TEXT
    );
  `);
  const cols = (db.prepare("PRAGMA table_info(mcp_tokens)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes("client")) db.exec("ALTER TABLE mcp_tokens ADD COLUMN client TEXT");
  const callCols = (db.prepare("PRAGMA table_info(mcp_calls)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!callCols.includes("via")) db.exec("ALTER TABLE mcp_calls ADD COLUMN via TEXT");
  return db;
}

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** Mã người dùng trong token (gateway dùng để chuyển tới đúng container); null nếu không đúng dạng */
export function tokenInstanceId(token: string): string | null {
  return /^zmcp_([a-z0-9]{1,16})_[A-Za-z0-9_-]{43}$/.exec(token)?.[1] ?? null;
}

const toRecord = (r: Record<string, unknown>): McpTokenRecord => ({
  id: Number(r.id),
  name: String(r.name),
  prefix: String(r.prefix),
  createdAt: String(r.created_at),
  expiresAt: String(r.expires_at),
  lastUsedAt: (r.last_used_at as string | null) ?? null,
  revokedAt: (r.revoked_at as string | null) ?? null,
  client: (r.client as string | null) ?? null,
});

export type CreateTokenResult = { ok: true; token: string; record: McpTokenRecord } | { ok: false; error: string };

export function createMcpToken(
  db: DatabaseSync,
  o: { instanceId: string; name: string; days: number; now: Date; client?: string | null },
): CreateTokenResult {
  const client = o.client?.trim().toLowerCase() || null;
  if (client !== null && !/^[a-z0-9.-]{1,80}$/.test(client)) return { ok: false, error: "Tên miền ứng dụng không hợp lệ" };
  const name = o.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > 60) return { ok: false, error: "Tên token 1-60 ký tự" };
  if (!(TOKEN_LIFETIMES_DAYS as readonly number[]).includes(o.days)) return { ok: false, error: "Hạn dùng phải là 30 / 90 / 180 / 365 ngày hoặc không bao giờ hết hạn" };
  if (listMcpTokens(db, o.now).length >= MAX_ACTIVE_TOKENS) return { ok: false, error: `Tối đa ${MAX_ACTIVE_TOKENS} token đang dùng - thu hồi bớt token cũ` };
  const token = `zmcp_${o.instanceId}_${randomBytes(32).toString("base64url")}`;
  const prefix = `${token.slice(0, `zmcp_${o.instanceId}_`.length + 4)}…`;
  const createdAt = o.now.toISOString();
  const expiresAt = o.days === 0 ? NEVER_EXPIRES : new Date(o.now.getTime() + o.days * DAY_MS).toISOString();
  const r = db
    .prepare("INSERT INTO mcp_tokens (name, prefix, hash, created_at, expires_at, client) VALUES (?, ?, ?, ?, ?, ?)")
    .run(name, prefix, hashOf(token), createdAt, expiresAt, client);
  return { ok: true, token, record: { id: Number(r.lastInsertRowid), name, prefix, createdAt, expiresAt, lastUsedAt: null, revokedAt: null, client } };
}

/** Token còn dùng được (chưa thu hồi, chưa hết hạn), mới nhất trước */
export function listMcpTokens(db: DatabaseSync, now: Date): McpTokenRecord[] {
  return (
    db.prepare("SELECT * FROM mcp_tokens WHERE revoked_at IS NULL AND expires_at > ? ORDER BY id DESC").all(now.toISOString()) as Array<
      Record<string, unknown>
    >
  ).map(toRecord);
}

export type TokenCheck =
  | { ok: true; record: McpTokenRecord }
  | { ok: false; reason: "malformed" | "unknown" | "revoked" | "expired" | "wrong_address" };

/** Kiểm token (đúng kiểu cho địa chỉ `via`); đúng thì ghi lần dùng cuối */
export function verifyMcpToken(db: DatabaseSync, token: string, instanceId: string, now: Date, via: McpVia = "token"): TokenCheck {
  if (tokenInstanceId(token) !== instanceId) return { ok: false, reason: "malformed" };
  const row = db.prepare("SELECT * FROM mcp_tokens WHERE hash = ?").get(hashOf(token)) as Record<string, unknown> | undefined;
  if (!row) return { ok: false, reason: "unknown" };
  const record = toRecord(row);
  if (record.revokedAt) return { ok: false, reason: "revoked" };
  if (record.expiresAt <= now.toISOString()) return { ok: false, reason: "expired" };
  if ((record.client === null) !== (via === "token")) return { ok: false, reason: "wrong_address" };
  db.prepare("UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?").run(now.toISOString(), record.id);
  return { ok: true, record: { ...record, lastUsedAt: now.toISOString() } };
}

/** Thu hồi; trả bản ghi đã thu hồi (để báo tên / kiểu), null nếu không có hoặc đã thu hồi */
export function revokeMcpToken(db: DatabaseSync, id: number, now: Date): McpTokenRecord | null {
  const changed = Number(db.prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(now.toISOString(), id).changes) > 0;
  if (!changed) return null;
  return toRecord(db.prepare("SELECT * FROM mcp_tokens WHERE id = ?").get(id) as Record<string, unknown>);
}

export function recordMcpCall(db: DatabaseSync, call: McpCallRecord & { tokenId: number | null }): void {
  db.prepare("INSERT INTO mcp_calls (at, token_id, token_name, method, tool, outcome, ip, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    call.at,
    call.tokenId,
    call.tokenName,
    call.method.slice(0, 60),
    call.tool?.slice(0, 60) ?? null,
    call.outcome,
    call.ip?.slice(0, 64) ?? null,
    call.via,
  );
  db.prepare(`DELETE FROM mcp_calls WHERE id <= (SELECT MAX(id) FROM mcp_calls) - ${MAX_CALL_LOG}`).run();
}

export function listMcpCalls(db: DatabaseSync, limit: number): McpCallRecord[] {
  return (db.prepare("SELECT at, token_name, method, tool, outcome, ip, via FROM mcp_calls ORDER BY id DESC LIMIT ?").all(limit) as Array<
    Record<string, unknown>
  >).map((r) => ({
    at: String(r.at),
    tokenName: (r.token_name as string | null) ?? null,
    method: String(r.method),
    tool: (r.tool as string | null) ?? null,
    outcome: r.outcome as McpCallOutcome,
    ip: (r.ip as string | null) ?? null,
    via: r.via === "oauth" || r.via === "token" ? r.via : null,
  }));
}
