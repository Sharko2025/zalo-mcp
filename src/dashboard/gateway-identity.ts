import { createHmac, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/**
 * Chế độ gateway (DEPLOY_MODE=gateway): container của MỘT người đứng sau zalo-gateway. Gateway đã đăng nhập Google, nên
 * container không hỏi mật khẩu; thay vào đó mỗi yêu cầu gateway chuyển tới mang header ký:
 *
 *   x-zalo-mcp-user: <email>|<thời điểm ms>|<HMAC-SHA256(khóa, "<email>|<thời điểm ms>") base64url>
 *
 * Container chỉ nhận khi chữ ký đúng (khóa riêng của container, gateway giữ bản sao), email đúng là chủ container và
 * thời điểm không lệch quá MAX_SKEW_MS (header bị chép lại về sau không dùng được). Gateway luôn xóa header này nếu
 * trình duyệt tự gửi lên. Container không mở cổng ra ngoài: chỉ gateway gọi tới được qua mạng Docker nội bộ.
 */
export const GATEWAY_IDENTITY_HEADER = "x-zalo-mcp-user";
export const MAX_SKEW_MS = 60_000;

const sign = (secretHex: string, payload: string) => createHmac("sha256", Buffer.from(secretHex, "hex")).update(payload).digest();

/** Header gateway gửi kèm (gateway dùng; test dùng để giả gateway) */
export function signGatewayIdentity(secretHex: string, email: string, nowMs = Date.now()): string {
  const payload = `${email.toLowerCase()}|${nowMs}`;
  return `${payload}|${sign(secretHex, payload).toString("base64url")}`;
}

export type IdentityCheck = { ok: true; email: string } | { ok: false; reason: "missing" | "malformed" | "bad_signature" | "wrong_user" | "expired" };

export function verifyGatewayIdentity(
  header: string | undefined,
  opts: { secretHex: string; ownerEmail: string; nowMs?: number },
): IdentityCheck {
  if (!header) return { ok: false, reason: "missing" };
  const parts = header.split("|");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [email, ts, sig] = parts as [string, string, string];
  if (!email || !/^\d{1,16}$/.test(ts)) return { ok: false, reason: "malformed" };
  const given = Buffer.from(sig, "base64url");
  const expected = sign(opts.secretHex, `${email}|${ts}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "bad_signature" };
  if (email !== opts.ownerEmail.toLowerCase()) return { ok: false, reason: "wrong_user" };
  if (Math.abs((opts.nowMs ?? Date.now()) - Number(ts)) > MAX_SKEW_MS) return { ok: false, reason: "expired" };
  return { ok: true, email };
}

/** Mọi yêu cầu (trang web + /api) phải có header gateway hợp lệ; trừ `skip` (vd /healthz, /mcp dùng token riêng) */
export function requireGatewayIdentity(opts: { secretHex: string; ownerEmail: string; skip: (path: string) => boolean }): MiddlewareHandler {
  return async (c, next) => {
    if (opts.skip(c.req.path)) return next();
    const check = verifyGatewayIdentity(c.req.header(GATEWAY_IDENTITY_HEADER), opts);
    if (!check.ok) return c.json({ error: "Yêu cầu phải đi qua cổng đăng nhập Zalo MCP" }, 401);
    await next();
  };
}
