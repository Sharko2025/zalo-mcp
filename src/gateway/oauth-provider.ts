import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { signValue, unsignValue } from "./signed-value.js";

/**
 * Máy chủ OAuth nhỏ cho ChatGPT web (và Claude web): chỉ để ứng dụng AI lấy một token MCP bình thường của người dùng,
 * sau khi người đó đăng nhập Google và bấm Cho phép ở trang đồng ý (chỉ mở từ mạng văn phòng).
 *
 * Hai địa chỉ tách hẳn nhau, để Claude Desktop / Claude Code vẫn dùng token ở `/mcp` như cũ:
 * - `/mcp-oauth`: tài nguyên OAuth, mô tả ở `/.well-known/oauth-protected-resource/mcp-oauth`;
 * - máy chủ cấp quyền có issuer `<PUBLIC_URL>/oauth` (mô tả ở `/.well-known/oauth-authorization-server/oauth`), KHÔNG ở
 *   gốc: `/.well-known/oauth-authorization-server` ở gốc vẫn 404, nên ứng dụng dò `/mcp` không chuyển sang OAuth.
 *
 * Ứng dụng đăng ký bằng DCR (RFC 7591) hoặc client_id là URL tài liệu mô tả (CIMD). Không lưu gì khi đăng ký: client_id
 * là JSON có ký HMAC (địa chỉ trả về, tên, cách xác thực), nên không ai làm đầy kho bằng cách đăng ký liên tục. Địa chỉ trả
 * về chỉ được là https trên tên miền cho phép (chatgpt.com, claude.ai...). Bắt buộc PKCE S256; mã cấp quyền dùng MỘT lần,
 * sống 60 giây, chỉ giữ trong bộ nhớ. Không có refresh token: token MCP có hạn dùng người dùng chọn (như API key).
 */
export const OAUTH_RESOURCE_PATH = "/mcp-oauth";
export const OAUTH_ISSUER_PATH = "/oauth";
export const OAUTH_SCOPE = "zalo";
export const CODE_TTL_MS = 60_000;
/** Từ lúc ứng dụng mở trang cấp quyền tới lúc bấm Cho phép */
export const CONSENT_TTL_SEC = 600;
export const CLIENT_PREFIX = "zc_";
const CLIENT_TTL_SEC = 10 * 365 * 86_400;
const MAX_REDIRECTS = 5;
const MAX_CIMD_BYTES = 64 * 1024;
const CIMD_CACHE_MS = 10 * 60_000;

export type ClientAuthMethod = "none" | "client_secret_post" | "client_secret_basic";
export type OAuthClient = { clientId: string; name: string; redirectUris: string[]; authMethod: ClientAuthMethod };
export type AppIdentity = { name: string; host: string };

/** Khóa riêng cho từng việc, suy ra từ SESSION_SECRET (đổi SESSION_SECRET là mọi ứng dụng phải đăng ký lại) */
export const purposeKey = (secretHex: string, purpose: string) => createHmac("sha256", Buffer.from(secretHex, "hex")).update(`zalo-mcp:${purpose}`).digest("hex");

export function hostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase();
  return allowed.some((a) => h === a || h.endsWith(`.${a}`));
}

/** Địa chỉ trả về: https, không có #, tên miền được phép. Trả tên miền để báo lỗi / ghi nhật ký */
export function checkRedirectUri(uri: unknown, allowed: string[]): { ok: true; host: string } | { ok: false; host: string | null } {
  if (typeof uri !== "string" || uri.length > 500) return { ok: false, host: null };
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return { ok: false, host: null };
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.hash || u.username || u.password || !hostAllowed(host, allowed)) return { ok: false, host };
  return { ok: true, host };
}

/** Tên hiện cho người dùng: theo tên miền địa chỉ trả về (không tin tên ứng dụng tự khai) */
export function appIdentity(redirectHost: string): AppIdentity {
  const h = redirectHost.toLowerCase();
  if (hostAllowed(h, ["chatgpt.com", "openai.com"])) return { name: "ChatGPT", host: h };
  if (hostAllowed(h, ["claude.ai", "claude.com"])) return { name: "Claude", host: h };
  return { name: h, host: h };
}

export const clientSecretFor = (secretHex: string, clientId: string) =>
  createHmac("sha256", Buffer.from(purposeKey(secretHex, "oauth-client-secret"), "hex")).update(clientId).digest("base64url");

type SignedClient = { k: "c"; r: string[]; n: string; a: ClientAuthMethod; exp: number };

export type RegisterResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string; badHost: string | null };

/** DCR (RFC 7591): kiểm thông tin ứng dụng, trả client_id có ký (không lưu gì) */
export function registerClient(secretHex: string, meta: unknown, allowed: string[], nowMs = Date.now()): RegisterResult {
  const m = (meta && typeof meta === "object" ? meta : {}) as Record<string, unknown>;
  const uris = m.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECTS) {
    return { ok: false, error: "invalid_redirect_uri", description: "Cần 1-5 redirect_uris", badHost: null };
  }
  for (const u of uris) {
    const r = checkRedirectUri(u, allowed);
    if (!r.ok) return { ok: false, error: "invalid_redirect_uri", description: "Địa chỉ trả về không được phép", badHost: r.host };
  }
  const grants = m.grant_types;
  if (grants !== undefined && !(Array.isArray(grants) && grants.includes("authorization_code"))) {
    return { ok: false, error: "invalid_client_metadata", description: "Chỉ hỗ trợ authorization_code", badHost: null };
  }
  const responses = m.response_types;
  if (responses !== undefined && !(Array.isArray(responses) && responses.includes("code"))) {
    return { ok: false, error: "invalid_client_metadata", description: "Chỉ hỗ trợ response_type code", badHost: null };
  }
  const asked = m.token_endpoint_auth_method;
  const authMethod: ClientAuthMethod = asked === "client_secret_post" || asked === "client_secret_basic" ? asked : "none";
  const name = typeof m.client_name === "string" && m.client_name.trim() ? m.client_name.trim().slice(0, 80) : "";
  const nowSec = Math.floor(nowMs / 1000);
  const signed: SignedClient = { k: "c", r: uris as string[], n: name, a: authMethod, exp: nowSec + CLIENT_TTL_SEC };
  const clientId = CLIENT_PREFIX + signValue(purposeKey(secretHex, "oauth-client"), signed);
  return {
    ok: true,
    body: {
      client_id: clientId,
      client_id_issued_at: nowSec,
      ...(name ? { client_name: name } : {}),
      redirect_uris: uris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: authMethod,
      ...(authMethod === "none" ? {} : { client_secret: clientSecretFor(secretHex, clientId), client_secret_expires_at: 0 }),
    },
  };
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Đọc client_id: loại có ký (DCR) hoặc URL tài liệu mô tả (CIMD) trên tên miền được phép. Không hợp lệ thì null */
export class ClientResolver {
  private readonly cache = new Map<string, { client: OAuthClient | null; until: number }>();
  constructor(
    private readonly secretHex: string,
    private readonly allowed: () => string[],
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async resolve(clientId: unknown, nowMs = Date.now()): Promise<OAuthClient | null> {
    if (typeof clientId !== "string" || !clientId || clientId.length > 4000) return null;
    if (clientId.startsWith(CLIENT_PREFIX)) {
      const s = unsignValue<SignedClient>(purposeKey(this.secretHex, "oauth-client"), clientId.slice(CLIENT_PREFIX.length), nowMs);
      if (!s || s.k !== "c" || !Array.isArray(s.r) || !s.r.every((u) => checkRedirectUri(u, this.allowed()).ok)) return null;
      return { clientId, name: s.n, redirectUris: s.r, authMethod: s.a };
    }
    if (clientId.startsWith("https://")) return this.resolveDocument(clientId, nowMs);
    return null;
  }

  private async resolveDocument(url: string, nowMs: number): Promise<OAuthClient | null> {
    const hit = this.cache.get(url);
    if (hit && hit.until > nowMs) return hit.client;
    const client = await this.fetchDocument(url).catch(() => null);
    if (this.cache.size > 200) this.cache.clear();
    this.cache.set(url, { client, until: nowMs + CIMD_CACHE_MS });
    return client;
  }

  private async fetchDocument(url: string): Promise<OAuthClient | null> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    if (u.protocol !== "https:" || u.hash || u.username || u.port || !hostAllowed(u.hostname, this.allowed())) return null;
    const res = await this.fetchImpl(url, { redirect: "error", headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > MAX_CIMD_BYTES) return null;
    const doc = JSON.parse(text) as Record<string, unknown>;
    if (doc.client_id !== url || !Array.isArray(doc.redirect_uris) || doc.redirect_uris.length === 0 || doc.redirect_uris.length > MAX_REDIRECTS) return null;
    if (!doc.redirect_uris.every((r) => checkRedirectUri(r, this.allowed()).ok)) return null;
    const name = typeof doc.client_name === "string" ? doc.client_name.trim().slice(0, 80) : "";
    return { clientId: url, name, redirectUris: doc.redirect_uris as string[], authMethod: "none" };
  }
}

/** Mã thử PKCE: base64url(SHA-256(code_verifier)) phải bằng code_challenge */
export function pkceMatches(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const given = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Yêu cầu cấp quyền đang chờ người dùng bấm Cho phép (đi kèm trang đồng ý, có ký, sống CONSENT_TTL_SEC) */
export type PendingConsent = {
  k: "a";
  /** email người đăng nhập lúc mở trang (người khác mở cùng liên kết thì không dùng được) */
  e: string;
  c: string;
  ru: string;
  cc: string;
  st: string | null;
  /** ứng dụng: tên + tên miền trả về */
  an: string;
  ah: string;
  exp: number;
};

export const signConsent = (secretHex: string, p: Omit<PendingConsent, "k" | "exp">, nowMs = Date.now()) =>
  signValue(purposeKey(secretHex, "oauth-consent"), { ...p, k: "a", exp: Math.floor(nowMs / 1000) + CONSENT_TTL_SEC });

export function readConsent(secretHex: string, raw: string | undefined, nowMs = Date.now()): PendingConsent | null {
  const p = unsignValue<PendingConsent>(purposeKey(secretHex, "oauth-consent"), raw, nowMs);
  return p && p.k === "a" ? p : null;
}

export type CodeGrant = {
  email: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  days: number;
  tokenName: string;
  appHost: string;
  appName: string;
  expiresAtMs: number;
};

/** Mã cấp quyền: ngẫu nhiên 32 byte, dùng MỘT lần, sống CODE_TTL_MS. Gateway khởi động lại thì mất (bấm Connect lại) */
export class CodeStore {
  private readonly codes = new Map<string, CodeGrant>();

  issue(g: Omit<CodeGrant, "expiresAtMs">, nowMs = Date.now()): string {
    for (const [k, v] of this.codes) if (v.expiresAtMs <= nowMs) this.codes.delete(k);
    const code = randomBytes(32).toString("base64url");
    this.codes.set(code, { ...g, expiresAtMs: nowMs + CODE_TTL_MS });
    return code;
  }

  /** Lấy và xóa luôn (dùng lần hai là không còn) */
  take(code: unknown, nowMs = Date.now()): CodeGrant | null {
    if (typeof code !== "string") return null;
    const g = this.codes.get(code);
    this.codes.delete(code);
    return g && g.expiresAtMs > nowMs ? g : null;
  }
}

export function authorizationServerMetadata(publicUrl: string): Record<string, unknown> {
  const base = `${publicUrl}${OAUTH_ISSUER_PATH}`;
  return {
    issuer: base,
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    scopes_supported: [OAUTH_SCOPE],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function protectedResourceMetadata(publicUrl: string, name: string): Record<string, unknown> {
  return {
    resource: `${publicUrl}${OAUTH_RESOURCE_PATH}`,
    resource_name: name,
    authorization_servers: [`${publicUrl}${OAUTH_ISSUER_PATH}`],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
  };
}

/** Tên kết nối không trùng token đang dùng: "ChatGPT web", "ChatGPT web 2"... */
export function uniqueTokenName(base: string, existing: string[]): string {
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}
