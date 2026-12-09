/**
 * Đăng nhập Google (OpenID Connect), làm lại từ itproject/server/app.py:
 * - `/auth/login`: state + nonce ngẫu nhiên, lưu trong cookie có ký sống 10 phút, chuyển sang trang chọn tài khoản Google.
 * - `/auth/callback`: so state, đổi code lấy id_token tại token endpoint của Google (TLS + client secret, nên theo hướng
 *   dẫn OIDC của Google không cần kiểm lại chữ ký JWT), kiểm aud, iss, hạn dùng, nonce, email_verified.
 */
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export function googleAuthUrl(o: { clientId: string; redirectUri: string; state: string; nonce: string }): string {
  const q = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: o.state,
    nonce: o.nonce,
    prompt: "select_account",
  });
  return `${GOOGLE_AUTH_URL}?${q.toString()}`;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export async function exchangeCode(
  o: { clientId: string; clientSecret: string; redirectUri: string; code: string },
  fetchImpl: FetchLike = fetch,
): Promise<{ id_token?: string }> {
  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: o.code, client_id: o.clientId, client_secret: o.clientSecret, redirect_uri: o.redirectUri, grant_type: "authorization_code" }),
  });
  if (!res.ok) throw new Error(`Google token endpoint trả ${res.status}`);
  return (await res.json()) as { id_token?: string };
}

export type IdClaims = { email: string; name: string; hd: string | null };

export function idTokenClaims(idToken: string, o: { clientId: string; nonce: string; nowMs?: number }): IdClaims | null {
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const ok =
    c.aud === o.clientId &&
    (c.iss === "https://accounts.google.com" || c.iss === "accounts.google.com") &&
    Number(c.exp ?? 0) * 1000 > (o.nowMs ?? Date.now()) &&
    typeof c.nonce === "string" &&
    c.nonce === o.nonce &&
    (c.email_verified === true || c.email_verified === "true") &&
    typeof c.email === "string" &&
    c.email.includes("@");
  if (!ok) return null;
  const email = String(c.email).toLowerCase();
  return { email, name: typeof c.name === "string" && c.name ? c.name.slice(0, 80) : email, hd: typeof c.hd === "string" ? c.hd.toLowerCase() : null };
}

/** Chỉ email đúng tên miền công ty (pebsteel.com, pebsteel.com.vn) */
export function emailDomainAllowed(email: string, domains: string[]): boolean {
  const domain = email.toLowerCase().split("@").at(-1) ?? "";
  return domains.includes(domain);
}

/** Đường quay lại sau đăng nhập: chỉ đường dẫn nội bộ (chống chuyển hướng sang trang lạ) */
export function safeNext(v: string | undefined | null): string {
  const s = String(v ?? "/");
  return s.startsWith("/") && !s.startsWith("//") && !/[\\\r\n]/.test(s) ? s : "/";
}
