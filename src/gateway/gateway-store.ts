import { DatabaseSync } from "node:sqlite";
import { ipInRanges, parseIpRange } from "./office-ip-allowlist.js";

/**
 * Dữ liệu của gateway (`gateway.db`): người dùng + container của họ, admin, yêu cầu tạo tài khoản, IP văn phòng, nhật ký,
 * cài đặt (email thông báo). Bí mật (khóa ký của container, app password) lưu ĐÃ mã hóa - module này không giải mã.
 * Các chốt chặn nằm ở đây (không chỉ ở giao diện): luôn còn ít nhất 1 admin, admin ban đầu không bỏ quyền được, không tự
 * bỏ quyền mình, không xóa IP văn phòng cuối cùng hay dải chứa IP admin đang dùng.
 */
export type UserStatus = "active" | "paused";
export type GatewayUser = { email: string; instanceId: string; status: UserStatus; secretBox: string; createdAt: string };
export type AccountRequest = { id: number; email: string; note: string; status: "pending" | "approved" | "rejected"; reason: string | null; createdAt: string };
export type OfficeIp = { text: string; label: string; addedAt: string };
export type LogKind = "admin" | "signin" | "blocked" | "request" | "oauth";
export const LOG_KINDS: readonly LogKind[] = ["admin", "signin", "blocked", "request", "oauth"];
export type LogEntry = { at: string; kind: LogKind; actor: string | null; text: string };

export type Result = { ok: true } | { ok: false; error: string };

export function openGatewayDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      email       TEXT PRIMARY KEY,
      instance_id TEXT NOT NULL UNIQUE,
      status      TEXT NOT NULL CHECK (status IN ('active', 'paused')),
      secret_box  TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admins (email TEXT PRIMARY KEY, added_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS account_requests (
      id         INTEGER PRIMARY KEY,
      email      TEXT NOT NULL,
      note       TEXT NOT NULL DEFAULT '',
      status     TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
      reason     TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );
    CREATE TABLE IF NOT EXISTS office_ips (text TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', added_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
  `);
  return db;
}

const now = () => new Date().toISOString();
const MAX_LOG = 5000;

// ---------- Người dùng ----------
const toUser = (r: Record<string, unknown>): GatewayUser => ({
  email: String(r.email),
  instanceId: String(r.instance_id),
  status: r.status as UserStatus,
  secretBox: String(r.secret_box),
  createdAt: String(r.created_at),
});

export function listUsers(db: DatabaseSync): GatewayUser[] {
  return (db.prepare("SELECT * FROM users ORDER BY created_at").all() as Array<Record<string, unknown>>).map(toUser);
}
export function getUser(db: DatabaseSync, email: string): GatewayUser | null {
  const r = db.prepare("SELECT * FROM users WHERE email = ?").get(email.toLowerCase()) as Record<string, unknown> | undefined;
  return r ? toUser(r) : null;
}
export function getUserByInstance(db: DatabaseSync, instanceId: string): GatewayUser | null {
  const r = db.prepare("SELECT * FROM users WHERE instance_id = ?").get(instanceId) as Record<string, unknown> | undefined;
  return r ? toUser(r) : null;
}
/** Mã người dùng mới: u1, u2... không bao giờ dùng lại (token MCP cũ của người đã xóa không trỏ nhầm sang người mới) */
export function nextInstanceId(db: DatabaseSync): string {
  db.prepare("INSERT INTO counters (name, value) VALUES ('instance', 1) ON CONFLICT(name) DO UPDATE SET value = value + 1").run();
  return `u${(db.prepare("SELECT value FROM counters WHERE name = 'instance'").get() as { value: number }).value}`;
}
export function insertUser(db: DatabaseSync, u: { email: string; instanceId: string; secretBox: string }): void {
  db.prepare("INSERT INTO users (email, instance_id, status, secret_box, created_at) VALUES (?, ?, 'active', ?, ?)").run(
    u.email.toLowerCase(),
    u.instanceId,
    u.secretBox,
    now(),
  );
  db.prepare("UPDATE account_requests SET status = 'approved', decided_at = ? WHERE email = ? AND status = 'pending'").run(now(), u.email.toLowerCase());
}
export function setUserStatus(db: DatabaseSync, email: string, status: UserStatus): boolean {
  return Number(db.prepare("UPDATE users SET status = ? WHERE email = ?").run(status, email.toLowerCase()).changes) > 0;
}
export function deleteUser(db: DatabaseSync, email: string): boolean {
  return Number(db.prepare("DELETE FROM users WHERE email = ?").run(email.toLowerCase()).changes) > 0;
}

// ---------- Admin ----------
export function isAdmin(db: DatabaseSync, email: string, bootstrap: string[]): boolean {
  const e = email.toLowerCase();
  return bootstrap.includes(e) || !!db.prepare("SELECT 1 FROM admins WHERE email = ?").get(e);
}
export function listAdmins(db: DatabaseSync, bootstrap: string[]): Array<{ email: string; bootstrap: boolean }> {
  const extra = (db.prepare("SELECT email FROM admins ORDER BY added_at").all() as Array<{ email: string }>).map((r) => r.email);
  return [...bootstrap.map((email) => ({ email, bootstrap: true })), ...extra.filter((e) => !bootstrap.includes(e)).map((email) => ({ email, bootstrap: false }))];
}
export function addAdmin(db: DatabaseSync, email: string, domains: string[]): Result {
  const e = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(e) || !domains.includes(e.split("@")[1]!)) return { ok: false, error: "Chỉ thêm admin là email công ty" };
  db.prepare("INSERT INTO admins (email, added_at) VALUES (?, ?) ON CONFLICT DO NOTHING").run(e, now());
  return { ok: true };
}
export function removeAdmin(db: DatabaseSync, email: string, actor: string, bootstrap: string[]): Result {
  const e = email.toLowerCase();
  if (bootstrap.includes(e)) return { ok: false, error: "Admin ban đầu (BOOTSTRAP_ADMINS) không bỏ quyền được trên trang" };
  if (e === actor.toLowerCase()) return { ok: false, error: "Không tự bỏ quyền admin của mình" };
  if (listAdmins(db, bootstrap).length <= 1) return { ok: false, error: "Phải còn ít nhất 1 admin" };
  return Number(db.prepare("DELETE FROM admins WHERE email = ?").run(e).changes) > 0 ? { ok: true } : { ok: false, error: "Người này không phải admin" };
}

// ---------- Yêu cầu tạo tài khoản ----------
const toRequest = (r: Record<string, unknown>): AccountRequest => ({
  id: Number(r.id),
  email: String(r.email),
  note: String(r.note),
  status: r.status as AccountRequest["status"],
  reason: (r.reason as string | null) ?? null,
  createdAt: String(r.created_at),
});
/** Yêu cầu gần nhất của email (để trang "Chưa có tài khoản" hiện: chưa gửi / đang chờ / bị từ chối kèm lý do) */
export function latestRequest(db: DatabaseSync, email: string): AccountRequest | null {
  const r = db.prepare("SELECT * FROM account_requests WHERE email = ? ORDER BY id DESC LIMIT 1").get(email.toLowerCase()) as Record<string, unknown> | undefined;
  return r ? toRequest(r) : null;
}
export function createRequest(db: DatabaseSync, email: string, note: string): Result {
  const e = email.toLowerCase();
  if (getUser(db, e)) return { ok: false, error: "Bạn đã có tài khoản Zalo MCP" };
  if (latestRequest(db, e)?.status === "pending") return { ok: false, error: "Đã gửi yêu cầu, đang chờ IT duyệt" };
  db.prepare("INSERT INTO account_requests (email, note, status, created_at) VALUES (?, ?, 'pending', ?)").run(e, note.trim().slice(0, 300), now());
  return { ok: true };
}
export function pendingRequests(db: DatabaseSync): AccountRequest[] {
  return (db.prepare("SELECT * FROM account_requests WHERE status = 'pending' ORDER BY id").all() as Array<Record<string, unknown>>).map(toRequest);
}
export function rejectRequest(db: DatabaseSync, id: number, reason: string): AccountRequest | null {
  const r = db.prepare("SELECT * FROM account_requests WHERE id = ? AND status = 'pending'").get(id) as Record<string, unknown> | undefined;
  if (!r) return null;
  db.prepare("UPDATE account_requests SET status = 'rejected', reason = ?, decided_at = ? WHERE id = ?").run(reason.trim().slice(0, 300) || "Không ghi lý do", now(), id);
  return toRequest(r);
}

// ---------- IP văn phòng ----------
export function listOfficeIps(db: DatabaseSync): OfficeIp[] {
  return (db.prepare("SELECT * FROM office_ips ORDER BY added_at, text").all() as Array<Record<string, unknown>>).map((r) => ({
    text: String(r.text),
    label: String(r.label),
    addedAt: String(r.added_at),
  }));
}
/** Lần chạy đầu (bảng rỗng): lấy IP từ OFFICE_IPS. Sau đó trang Quản trị là nơi sửa */
export function seedOfficeIps(db: DatabaseSync, ips: string[]): void {
  if (listOfficeIps(db).length > 0) return;
  for (const t of ips) db.prepare("INSERT OR IGNORE INTO office_ips (text, label, added_at) VALUES (?, 'từ OFFICE_IPS', ?)").run(t, now());
}
export function addOfficeIp(db: DatabaseSync, text: string, label: string): Result {
  const r = parseIpRange(text);
  if (!r) return { ok: false, error: "IP hoặc dải IP sai cú pháp (vd 115.78.237.244 hoặc 115.78.237.0/24)" };
  db.prepare("INSERT INTO office_ips (text, label, added_at) VALUES (?, ?, ?) ON CONFLICT(text) DO UPDATE SET label = excluded.label").run(r.text, label.trim().slice(0, 60), now());
  return { ok: true };
}
export function removeOfficeIp(db: DatabaseSync, text: string, actorIp: string | null): Result {
  const all = listOfficeIps(db);
  if (!all.some((x) => x.text === text)) return { ok: false, error: "Không có IP này" };
  if (all.length <= 1) return { ok: false, error: "Không xóa IP văn phòng cuối cùng - sẽ không ai vào được trang" };
  const target = parseIpRange(text);
  if (target && ipInRanges(actorIp, [target])) {
    const rest = all.filter((x) => x.text !== text).map((x) => parseIpRange(x.text)!);
    if (!ipInRanges(actorIp, rest)) return { ok: false, error: "Không xóa dải chứa IP bạn đang dùng - bạn sẽ tự khóa mình ở ngoài" };
  }
  db.prepare("DELETE FROM office_ips WHERE text = ?").run(text);
  return { ok: true };
}

// ---------- Nhật ký + cài đặt ----------
export function log(db: DatabaseSync, kind: LogKind, actor: string | null, text: string): void {
  db.prepare("INSERT INTO audit_log (at, kind, actor, text) VALUES (?, ?, ?, ?)").run(now(), kind, actor, text.slice(0, 300));
  db.prepare(`DELETE FROM audit_log WHERE id <= (SELECT MAX(id) FROM audit_log) - ${MAX_LOG}`).run();
}
export function listLog(db: DatabaseSync, kind: LogKind | null, limit: number): LogEntry[] {
  const rows = (kind
    ? db.prepare("SELECT at, kind, actor, text FROM audit_log WHERE kind = ? ORDER BY id DESC LIMIT ?").all(kind, limit)
    : db.prepare("SELECT at, kind, actor, text FROM audit_log ORDER BY id DESC LIMIT ?").all(limit)) as Array<Record<string, unknown>>;
  return rows.map((r) => ({ at: String(r.at), kind: r.kind as LogKind, actor: (r.actor as string | null) ?? null, text: String(r.text) }));
}
export function getSetting(db: DatabaseSync, key: string): string | null {
  return ((db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value) ?? null;
}
export function setSetting(db: DatabaseSync, key: string, value: string | null): void {
  if (value === null) db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  else db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

// ---------- Kết nối OAuth (ChatGPT web) ----------
/** Mặc định bật; admin tắt thì /mcp-oauth và mọi đường OAuth ngừng ngay (token OAuth đang có thôi dùng được) */
export function oauthEnabled(db: DatabaseSync): boolean {
  return getSetting(db, "oauth_enabled") !== "off";
}
export function setOauthEnabled(db: DatabaseSync, on: boolean): void {
  setSetting(db, "oauth_enabled", on ? "on" : "off");
}
