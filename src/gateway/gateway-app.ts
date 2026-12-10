import { randomBytes } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Logger } from "pino";
import { GATEWAY_IDENTITY_HEADER, signGatewayIdentity } from "../dashboard/gateway-identity.js";
import { tokenInstanceId } from "../mcp/http/mcp-token-store.js";
import { adminRoutes } from "./gateway-admin-routes.js";
import type { GatewayEnv } from "./gateway-env.js";
import { emailSettingsView, type SendMail } from "./gateway-mailer.js";
import {
  createRequest,
  getUser,
  getUserByInstance,
  isAdmin,
  latestRequest,
  listAdmins,
  listOfficeIps,
  log,
  oauthEnabled,
  type GatewayUser,
} from "./gateway-store.js";
import { emailDomainAllowed, exchangeCode, googleAuthUrl, idTokenClaims, safeNext, type FetchLike } from "./google-oidc.js";
import { ipInRanges, normalizeIp, parseIpRange } from "./office-ip-allowlist.js";
import { ClientResolver, CodeStore, OAUTH_RESOURCE_PATH } from "./oauth-provider.js";
import { oauthAuthorizeRoute, oauthGwRoutes, oauthPublicRoutes, type OAuthDeps } from "./oauth-routes.js";
import type { ProvisionerClient } from "./provisioner-client.js";
import { decryptSecret, signValue, unsignValue } from "./signed-value.js";

/**
 * zalo-gateway: cửa duy nhất từ ngoài vào (sau nginx).
 * - /mcp: KHÔNG giới hạn IP; mã người dùng trong token chọn container, container tự kiểm token.
 * - /mcp-oauth: như /mcp nhưng cho token cấp qua OAuth (ChatGPT web); /oauth/token, /oauth/register, /.well-known: công
 *   khai. Trang cấp quyền /oauth/authorize + trang đồng ý: chỉ IP văn phòng + đăng nhập Google (xem oauth-routes.ts).
 * - Mọi đường khác: chỉ IP văn phòng (403 ngay, trước cả Google).
 * - /auth/*: đăng nhập Google (OIDC) chỉ email công ty; phiên = cookie có ký 12 giờ.
 * - /gw/*: trang của gateway (đăng nhập, bị từ chối, chưa có tài khoản, tạm dừng, Quản trị) + API của chúng.
 * - Còn lại: chuyển tới container của chính người đang đăng nhập, kèm email đã ký (container không có mật khẩu).
 */
export const SESSION_COOKIE = "zgw_session";
const OAUTH_COOKIE = "zgw_oauth";
const FLASH_COOKIE = "zgw_flash";
const SESSION_HOURS = 12;
const HOP_BY_HOP = ["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "host", "content-length"];

export type Session = { e: string; n: string; exp: number };
/** Lý do bị từ chối đăng nhập (trang gateway hiện song ngữ theo mã này) */
export type DeniedReason = "domain" | "expired" | "cancelled" | "exchange" | "invalid";

export type GatewayDeps = {
  env: GatewayEnv;
  db: DatabaseSync;
  /** Khóa mã hóa bí mật trong gateway.db (gateway-data/gateway-secrets.json) */
  keyHex: string;
  provisioner: ProvisionerClient;
  sendMail: SendMail;
  /** Gọi container người dùng (test thay bằng bản giả) */
  instanceFetch?: typeof fetch;
  /** Gọi Google token endpoint (test thay bằng bản giả) */
  googleFetch?: FetchLike;
  /** Tải tài liệu mô tả ứng dụng OAuth (client_id là URL) - test thay bằng bản giả */
  oauthFetch?: FetchLike;
  webDistDir: string;
  version: string;
  log?: Logger;
  /** IP kết nối thật (test thay); mặc định đọc socket của node-server */
  socketIp?: (c: Context) => string | null;
};

export function createGatewayApp(d: GatewayDeps): Hono {
  const { env, db } = d;
  const app = new Hono();
  const secure = env.PUBLIC_URL.startsWith("https://");
  const instanceFetch = d.instanceFetch ?? fetch;
  const socketIp = d.socketIp ?? ((c: Context) => (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket.remoteAddress ?? null);
  const trusted = new Set(env.TRUSTED_PROXY_IPS.map(normalizeIp));
  /** IP người dùng: header X-Real-IP do nginx đặt, CHỈ tin khi kết nối tới từ nginx trên máy */
  const clientIp = (c: Context): string | null => {
    const sock = socketIp(c);
    const fromProxy = sock !== null && trusted.has(normalizeIp(sock));
    return fromProxy ? (c.req.header("x-real-ip")?.trim() || sock) : sock;
  };
  const officeRanges = () => listOfficeIps(db).map((x) => parseIpRange(x.text)!).filter(Boolean);
  const devLogin = env.DEV_LOGIN && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(env.PUBLIC_URL);
  const instanceBase = (u: GatewayUser) => `http://zmcp-${u.instanceId}:${env.INSTANCE_PORT}`;

  const session = (c: Context): Session | null => unsignValue<Session>(env.SESSION_SECRET, getCookie(c, SESSION_COOKIE));
  const cookieOpts = (maxAgeSec: number) => ({ httpOnly: true, secure, sameSite: "Lax" as const, path: "/", maxAge: maxAgeSec });
  const wantsHtml = (c: Context) => c.req.method === "GET" && (c.req.header("accept") ?? "").includes("text/html");

  app.use("*", async (c, next) => {
    await next();
    c.header("x-frame-options", "DENY");
    c.header("referrer-policy", "no-referrer");
    c.header("x-content-type-options", "nosniff");
    if (secure) c.header("strict-transport-security", "max-age=31536000");
  });

  app.get("/healthz", (c) => c.json({ ok: true, version: d.version }));

  const oauth: OAuthDeps = {
    env,
    db,
    session,
    instanceCall,
    clients: new ClientResolver(env.SESSION_SECRET, () => env.OAUTH_ALLOWED_HOSTS, d.oauthFetch),
    codes: new CodeStore(),
    log: d.log,
  };
  const oauthChallenge = `Bearer realm="zalo-mcp", resource_metadata="${env.PUBLIC_URL}/.well-known/oauth-protected-resource${OAUTH_RESOURCE_PATH}", scope="zalo"`;

  // ---------- /mcp: không giới hạn IP, theo token ----------
  app.all("/mcp", async (c) => {
    const token = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    const id = token ? tokenInstanceId(token) : null;
    const user = id ? getUserByInstance(db, id) : null;
    // Không có token / token không thuộc ai: để container của... không ai - trả 401 ngay, không lộ mã nào tồn tại
    if (!user) return c.json({ error: "Token MCP không hợp lệ. Tạo token ở Cài đặt › Kết nối AI (MCP)." }, 401, { "www-authenticate": 'Bearer realm="zalo-mcp"' });
    if (user.status !== "active") return c.json({ error: "Zalo MCP của bạn đang tạm dừng - liên hệ IT" }, 503);
    return forward(c, user, { keepAuthorization: true });
  });

  // ---------- /mcp-oauth: như /mcp, token cấp qua OAuth; 401 chỉ đường tới mô tả OAuth (ChatGPT tự đăng nhập lại) ----------
  app.all(OAUTH_RESOURCE_PATH, async (c) => {
    if (!oauthEnabled(db)) return c.json({ error: "Kết nối OAuth đang tắt - liên hệ IT" }, 404);
    const token = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    const id = token ? tokenInstanceId(token) : null;
    const user = id ? getUserByInstance(db, id) : null;
    if (!user) return c.json({ error: "Cần đăng nhập: kết nối lại từ ứng dụng AI" }, 401, { "www-authenticate": oauthChallenge });
    if (user.status !== "active") return c.json({ error: "Zalo MCP của bạn đang tạm dừng - liên hệ IT" }, 503);
    const res = await forward(c, user, { keepAuthorization: true });
    if (res.status === 401) res.headers.set("www-authenticate", oauthChallenge);
    return res;
  });
  app.route("/", oauthPublicRoutes(oauth));

  // ---------- /.well-known: công khai (ứng dụng AI hỏi từ máy chủ của họ), không giới hạn IP ----------
  // Mô tả máy chủ MCP (RFC 9728): chỉ tên hiển thị + token gửi qua header. Không có authorization_servers: không phải OAuth
  app.get("/.well-known/oauth-protected-resource/mcp", (c) => resourceMetadata(c));
  app.get("/.well-known/oauth-protected-resource", (c) => resourceMetadata(c));
  app.get("/.well-known/*", (c) => c.json({ error: "Không có" }, 404));
  function resourceMetadata(c: Context) {
    if (!env.MCP_RESOURCE_METADATA) return c.json({ error: "Không có" }, 404);
    return c.json({ resource: `${env.PUBLIC_URL}/mcp`, resource_name: env.MCP_RESOURCE_NAME, bearer_methods_supported: ["header"] });
  }

  // ---------- Chỉ IP văn phòng từ đây trở xuống ----------
  const blockedSeen = new Map<string, number>();
  app.use("*", async (c, next) => {
    const ip = clientIp(c);
    if (ipInRanges(ip, officeRanges())) return next();
    const key = ip ?? "?";
    if ((blockedSeen.get(key) ?? 0) < Date.now() - 3_600_000) {
      blockedSeen.set(key, Date.now());
      log(db, "blocked", null, `Chặn IP ngoài văn phòng: ${key} mở ${c.req.path.slice(0, 80)}`);
    }
    if (!wantsHtml(c)) return c.json({ error: "Chỉ truy cập được từ mạng văn phòng Pebsteel" }, 403);
    if (c.req.path.startsWith("/oauth/")) return c.html(oauthBlockedPage(ip), 403);
    return c.html(blockedPage(), 403);
  });

  // ---------- Trang cấp quyền OAuth (ChatGPT web): sau chốt IP văn phòng ----------
  app.route("/", oauthAuthorizeRoute(oauth));

  // ---------- Đăng nhập Google ----------
  app.get("/auth/login", (c) => {
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const flow = signValue(env.SESSION_SECRET, { s: state, nn: nonce, nx: safeNext(c.req.query("next")), exp: Math.floor(Date.now() / 1000) + 600 });
    setCookie(c, OAUTH_COOKIE, flow, cookieOpts(600));
    return c.redirect(googleAuthUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri: `${env.PUBLIC_URL}/auth/callback`, state, nonce }));
  });

  app.get("/auth/callback", async (c) => {
    const flow = unsignValue<{ s: string; nn: string; nx: string; exp: number }>(env.SESSION_SECRET, getCookie(c, OAUTH_COOKIE));
    deleteCookie(c, OAUTH_COOKIE, { path: "/" });
    const fail = (reason: DeniedReason, email: string | null = null) => {
      setCookie(c, FLASH_COOKIE, signValue(env.SESSION_SECRET, { r: reason, e: email, exp: Math.floor(Date.now() / 1000) + 300 }), cookieOpts(300));
      return c.redirect("/gw/denied");
    };
    if (!flow || flow.s !== c.req.query("state")) return fail("expired");
    if (c.req.query("error") || !c.req.query("code")) return fail("cancelled");
    let idToken = "";
    try {
      idToken =
        (
          await exchangeCode(
            { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri: `${env.PUBLIC_URL}/auth/callback`, code: c.req.query("code")! },
            d.googleFetch,
          )
        ).id_token ?? "";
    } catch (err) {
      d.log?.warn({ err }, "Đổi code Google lỗi");
      return fail("exchange");
    }
    const claims = idTokenClaims(idToken, { clientId: env.GOOGLE_CLIENT_ID, nonce: flow.nn });
    if (!claims) return fail("invalid");
    return startSession(c, claims.email, claims.name, flow.nx, fail);
  });

  /** CHỈ khi chạy thử trên máy (DEV_LOGIN + PUBLIC_URL là 127.0.0.1/localhost): đăng nhập không qua Google */
  app.get("/auth/dev", (c) => {
    if (!devLogin) return c.json({ error: "Không có route này" }, 404);
    const email = (c.req.query("email") ?? "").trim().toLowerCase();
    return startSession(c, email, email, safeNext(c.req.query("next")), (r) => c.json({ error: r }, 403));
  });

  function startSession(c: Context, email: string, name: string, next: string, fail: (reason: DeniedReason, email?: string | null) => Response) {
    if (!emailDomainAllowed(email, env.ALLOWED_EMAIL_DOMAINS)) {
      log(db, "signin", email, "Từ chối đăng nhập: ngoài tên miền công ty");
      return fail("domain", email);
    }
    log(db, "signin", email, `Đăng nhập Google từ ${clientIp(c) ?? "?"}`);
    setCookie(c, SESSION_COOKIE, signValue(env.SESSION_SECRET, { e: email, n: name.slice(0, 80), exp: Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600 }), cookieOpts(SESSION_HOURS * 3600));
    return c.redirect(next);
  }

  app.get("/auth/logout", (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.redirect("/gw/login");
  });

  // ---------- API của trang gateway ----------
  const gw = new Hono();
  gw.use("*", async (c, next) => {
    if (c.req.method === "POST" && !(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      return c.json({ error: "Cần Content-Type: application/json" }, 415);
    }
    await next();
  });
  gw.get("/me", (c) => {
    const flash = unsignValue<{ r: DeniedReason; e: string | null; exp: number }>(env.SESSION_SECRET, getCookie(c, FLASH_COOKIE));
    const s = session(c);
    if (!s) return c.json({ signedIn: false, flash: flash ? { reason: flash.r, email: flash.e } : null });
    const user = getUser(db, s.e);
    return c.json({
      signedIn: true,
      email: s.e,
      name: s.n,
      isAdmin: isAdmin(db, s.e, env.BOOTSTRAP_ADMINS),
      account: user ? { status: user.status } : null,
      request: latestRequest(db, s.e),
      flash: null,
    });
  });
  gw.post("/request", async (c) => {
    const s = session(c);
    if (!s) return c.json({ error: "Chưa đăng nhập" }, 401);
    const body = (await c.req.json().catch(() => ({}))) as { note?: unknown };
    const r = createRequest(db, s.e, typeof body.note === "string" ? body.note : "");
    if (!r.ok) return c.json({ error: r.error }, 409);
    log(db, "request", s.e, "Gửi yêu cầu tạo tài khoản");
    void notifyAdmins(`Yêu cầu tạo tài khoản Zalo MCP: ${s.e}`, `${s.e} vừa gửi yêu cầu tạo tài khoản Zalo MCP.\n\nDuyệt tại ${env.PUBLIC_URL}/admin`);
    return c.json({ ok: true });
  });
  gw.route("/oauth", oauthGwRoutes(oauth));
  gw.route(
    "/admin",
    adminRoutes({
      env,
      db,
      keyHex: d.keyHex,
      provisioner: d.provisioner,
      sendMail: d.sendMail,
      actor: (c) => {
        const s = session(c);
        return s && isAdmin(db, s.e, env.BOOTSTRAP_ADMINS) ? s.e : null;
      },
      clientIp,
      instanceCall,
      version: d.version,
    }),
  );
  gw.all("*", (c) => c.json({ error: "Không có route này" }, 404));
  app.route("/gw/api", gw);

  async function notifyAdmins(subject: string, text: string) {
    const s = emailSettingsView(db);
    if (!s.hasPassword || !s.notifyRequests) return;
    const to = [...new Set([...listAdmins(db, env.BOOTSTRAP_ADMINS).map((a) => a.email), ...s.recipients])];
    await d.sendMail({ to, subject, text }).catch((err: unknown) => d.log?.warn({ err }, "Gửi email thông báo lỗi"));
  }

  // ---------- Trang của gateway (SPA build ở gateway-web/dist) ----------
  const distRoot = path.resolve(d.webDistDir);
  const sendSpa = (c: Context, rel: string) => {
    const requested = path.resolve(distRoot, `.${rel}`);
    const inside = requested.startsWith(distRoot + path.sep);
    const file = inside && fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(distRoot, "index.html");
    if (!fs.existsSync(file)) return c.text("Chưa build trang gateway: pnpm build:gateway-web", 503);
    const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" }[path.extname(file)] ?? "application/octet-stream";
    return c.body(fs.readFileSync(file), 200, { "content-type": type, "cache-control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-store" });
  };
  app.get("/gw/*", (c) => sendSpa(c, c.req.path.slice("/gw".length)));
  app.get("/admin", (c) => (session(c) ? sendSpa(c, "/index.html") : c.redirect("/gw/login?next=/admin")));

  // ---------- Còn lại: chuyển tới Zalo MCP của chính người đăng nhập ----------
  app.all("*", async (c) => {
    const s = session(c);
    if (!s) return wantsHtml(c) ? c.redirect(`/gw/login?next=${encodeURIComponent(c.req.path)}`) : c.json({ error: "Chưa đăng nhập" }, 401);
    const user = getUser(db, s.e);
    if (!user || user.status !== "active") {
      return wantsHtml(c) ? sendSpa(c, "/index.html") : c.json({ error: user ? "Zalo MCP của bạn đang tạm dừng" : "Chưa có tài khoản Zalo MCP" }, 403);
    }
    const res = await forward(c, user, { keepAuthorization: false });
    // Người dùng thu hồi kết nối OAuth ở Cài đặt: ghi vào nhật ký OAuth của gateway (container báo tên + kiểu token)
    if (c.req.method === "POST" && /^\/api\/mcp\/tokens\/\d+\/revoke$/.test(c.req.path) && res.status === 200) {
      const text = await res.text();
      const r = (() => {
        try {
          return JSON.parse(text) as { name?: unknown; client?: unknown };
        } catch {
          return {};
        }
      })();
      if (typeof r.client === "string" && r.client) log(db, "oauth", user.email, `Thu hồi kết nối "${String(r.name).slice(0, 60)}" (${r.client})`);
      return new Response(text, { status: res.status, headers: res.headers });
    }
    return res;
  });

  /** Chuyển nguyên yêu cầu tới container (luồng dữ liệu chảy thẳng: SSE, file tải lên), kèm email đã ký + IP thật */
  async function forward(c: Context, user: GatewayUser, o: { keepAuthorization: boolean }): Promise<Response> {
    const url = new URL(c.req.url);
    const headers = new Headers();
    c.req.raw.headers.forEach((v, k) => {
      const key = k.toLowerCase();
      if (HOP_BY_HOP.includes(key) || key === "cookie" || key === GATEWAY_IDENTITY_HEADER || key === "x-real-ip" || key.startsWith("x-forwarded-")) return;
      if (key === "authorization" && !o.keepAuthorization) return;
      headers.set(k, v);
    });
    if (!o.keepAuthorization) headers.set(GATEWAY_IDENTITY_HEADER, signGatewayIdentity(decryptSecret(d.keyHex, user.secretBox), user.email));
    const ip = clientIp(c);
    if (ip) headers.set("x-real-ip", ip);
    const hasBody = !["GET", "HEAD"].includes(c.req.method);
    let res: Response;
    try {
      res = await instanceFetch(`${instanceBase(user)}${url.pathname}${url.search}`, {
        method: c.req.method,
        headers,
        body: hasBody ? c.req.raw.body : undefined,
        redirect: "manual",
        ...(hasBody ? { duplex: "half" } : {}),
      } as RequestInit);
    } catch (err) {
      d.log?.warn({ err, instance: user.instanceId }, "Không tới được container");
      return c.json({ error: "Zalo MCP của bạn đang khởi động hoặc không chạy - thử lại sau ít phút" }, 502);
    }
    const out = new Headers();
    res.headers.forEach((v, k) => {
      if (!HOP_BY_HOP.includes(k.toLowerCase()) && k.toLowerCase() !== "set-cookie") out.set(k, v);
    });
    return new Response(res.body, { status: res.status, headers: out });
  }

  /** Gateway gọi API của container thay mặt chủ container (chỉ cho trang Quản trị: tên nick, Chỉ đọc, số token, thu hồi token) */
  async function instanceCall<T>(user: GatewayUser, pathAndQuery: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await instanceFetch(`${instanceBase(user)}${pathAndQuery}`, {
      method: init.method ?? "GET",
      headers: {
        [GATEWAY_IDENTITY_HEADER]: signGatewayIdentity(decryptSecret(d.keyHex, user.secretBox), user.email),
        "content-type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`Container trả ${res.status}`);
    return (await res.json()) as T;
  }

  return app;
}

export type InstanceCall = <T>(user: GatewayUser, pathAndQuery: string, init?: { method?: string; body?: unknown }) => Promise<T>;

/** Mở trang cấp quyền OAuth ngoài văn phòng: giải thích liên kết một lần ở văn phòng, sau đó dùng ở mọi nơi */
function oauthBlockedPage(ip: string | null): string {
  const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zalo MCP</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:#f4f6f9;color:#081c36;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px}
.c{max-width:420px;background:#fff;border:1px solid #e3e8ef;border-radius:16px;padding:28px}.n{font-size:40px;font-weight:700;color:#c9d2e0;margin:0}.t{font-size:18px;font-weight:700;margin:8px 0 2px}.te{font-size:14px;font-weight:600;color:#5a6478;margin:0 0 12px}
.s{font-size:14px;color:#33405a;line-height:1.5;margin:0}.se{font-size:13px;color:#5a6478;line-height:1.5;margin:6px 0 0}.ip{font-size:12.5px;color:#5a6478;margin:14px 0 0}</style></head>
<body><div class="c"><p class="n">403</p><p class="t">Chỉ kết nối được từ mạng văn phòng</p><p class="te" lang="en">Connecting is only available on the office network</p>
<p class="s">Việc liên kết ChatGPT với kho Zalo cần làm một lần ở văn phòng Pebsteel. Sau khi liên kết, ChatGPT dùng được ở mọi nơi.</p>
<p class="se" lang="en">Link ChatGPT once from a Pebsteel office; afterwards it works anywhere.</p>
<p class="ip">IP của bạn / Your IP: ${esc(ip ?? "?")} · Cần trợ giúp? Liên hệ IT.</p></div></body></html>`;
}

function blockedPage(): string {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zalo MCP</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:#fff;color:#081c36;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px}
.c{max-width:380px}.n{font-size:44px;font-weight:700;color:#c9d2e0;margin:0}.t{font-size:18px;font-weight:700;margin:8px 0 2px}.te{font-size:14px;font-weight:600;color:#5a6478;margin:0 0 12px}
.s{font-size:14px;color:#33405a;line-height:1.5;margin:0}.se{font-size:13px;color:#5a6478;line-height:1.5;margin:6px 0 0}</style></head>
<body><div class="c"><p class="n">403</p><p class="t">Chỉ mở trong mạng văn phòng</p><p class="te" lang="en">Office network only</p>
<p class="s">Trang Zalo MCP chỉ truy cập được từ IP văn phòng Pebsteel. Kết nối AI qua MCP không bị giới hạn này.</p>
<p class="se" lang="en">Zalo MCP can only be opened from Pebsteel office IPs. AI connections via MCP are not restricted.</p></div></body></html>`;
}
