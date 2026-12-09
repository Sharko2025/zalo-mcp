import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Giá trị JSON có ký HMAC-SHA256 (cookie phiên, cookie đăng nhập dở) - như sign()/unsign() của itproject */
export function signValue(secretHex: string, value: unknown): string {
  const body = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${body}.${createHmac("sha256", Buffer.from(secretHex, "hex")).update(body).digest("base64url")}`;
}

/** Đọc lại giá trị đã ký; sai chữ ký, sai dạng hoặc quá `exp` (giây) thì null */
export function unsignValue<T extends { exp: number }>(secretHex: string, raw: string | undefined, nowMs = Date.now()): T | null {
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = raw.slice(0, dot);
  const given = Buffer.from(raw.slice(dot + 1), "base64url");
  const expected = createHmac("sha256", Buffer.from(secretHex, "hex")).update(body).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
    return typeof v?.exp === "number" && v.exp * 1000 > nowMs ? v : null;
  } catch {
    return null;
  }
}

/** Mã hóa bí mật lưu trong gateway.db (khóa ký của từng container, app password Gmail): AES-256-GCM */
export function encryptSecret(keyHex: string, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}

export function decryptSecret(keyHex: string, box: string): string {
  const raw = Buffer.from(box, "base64");
  const d = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
