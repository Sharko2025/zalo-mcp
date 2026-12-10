import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { GATEWAY_IDENTITY_HEADER, signGatewayIdentity, verifyGatewayIdentity } from "../dashboard/gateway-identity.js";
import type { DockerApi } from "../provisioner/docker-engine-client.js";
import { provisionerApp } from "../provisioner/provisioner-server.js";
import { createGatewayApp, SESSION_COOKIE } from "./gateway-app.js";
import { parseGatewayEnv } from "./gateway-env.js";
import type { Mail } from "./gateway-mailer.js";
import { getUser, listLog, openGatewayDb, seedOfficeIps } from "./gateway-store.js";
import { provisionerClient } from "./provisioner-client.js";
import { signValue } from "./signed-value.js";

const SESSION_SECRET = "11".repeat(32);
const PROV_SECRET = "22".repeat(32);
const KEY = "33".repeat(32);
const OFFICE = "203.0.113.7";
const OUTSIDE = "198.51.100.9";

function setup(extraEnv: Record<string, string> = {}) {
  const env = parseGatewayEnv({
    ...extraEnv,
    PUBLIC_URL: "https://zalo-mcp.dev.pebsteel.com",
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csecret",
    SESSION_SECRET,
    PROVISIONER_SECRET: PROV_SECRET,
    OFFICE_IPS: "203.0.113.0/24",
    BOOTSTRAP_ADMINS: "loi@pebsteel.com.vn",
  });
  const db = openGatewayDb(":memory:");
  seedOfficeIps(db, env.officeIps);

  // Docker giả: nhớ Env của từng container để container giả kiểm được chữ ký
  const containers = new Map<string, string[]>();
  const docker: DockerApi = async (method, path, body) => {
    const name = /zmcp-u\d+/.exec(path)?.[0];
    if (method === "POST" && path.startsWith("/containers/create")) containers.set(name!, (body as { Env: string[] }).Env);
    if (method === "DELETE" && path.startsWith("/containers/")) containers.delete(name!);
    if (path.startsWith("/containers/json")) return { status: 200, json: [] };
    if (path.startsWith("/system/df")) return { status: 200, json: { Volumes: [] } };
    if (path === "/info") return { status: 200, json: { MemTotal: 8e9, NCPU: 8 } };
    return { status: 204, json: null };
  };
  const prov = provisionerApp({ docker, config: { image: "zalo-mcp:current", network: "zalo-mcp-net", publicUrl: env.PUBLIC_URL, memoryMb: 512 }, secretHex: PROV_SECRET });
  const provisioner = provisionerClient("http://zmcp-provisioner:3170", PROV_SECRET, async (url, init) => prov.fetch(new Request(String(url), init)));

  // Container giả: kiểm danh tính đúng như container thật, trả lại những gì nó nhận; nhớ token MCP đã cấp
  const issued = new Map<string, Array<{ id: number; name: string; days: number; client: string | null; token: string }>>();
  const instanceFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const name = u.hostname;
    const envOf = containers.get(name);
    if (!envOf) throw new Error("connect ECONNREFUSED");
    const get = (k: string) => envOf.find((v) => v.startsWith(`${k}=`))!.split("=").slice(1).join("=");
    const h = new Headers(init?.headers);
    if (u.pathname === "/mcp") return Response.json({ instance: name, auth: h.get("authorization"), ip: h.get("x-real-ip") });
    if (u.pathname === "/mcp-oauth") {
      const auth = h.get("authorization") ?? "";
      const known = [...(issued.get(name) ?? [])].some((t) => auth === `Bearer ${t.token}`);
      if (!known) return Response.json({ error: "Token MCP không hợp lệ" }, { status: 401, headers: { "www-authenticate": 'Bearer realm="zalo-mcp"' } });
      return Response.json({ instance: name, path: u.pathname, auth });
    }
    const check = verifyGatewayIdentity(h.get(GATEWAY_IDENTITY_HEADER) ?? undefined, { secretHex: get("GATEWAY_SHARED_SECRET"), ownerEmail: get("GATEWAY_OWNER_EMAIL") });
    if (!check.ok) return Response.json({ error: check.reason }, { status: 401 });
    if (u.pathname === "/api/session") return Response.json({ account: { displayName: `Nick ${name}`, readOnly: true } });
    const mine = issued.get(name) ?? [];
    issued.set(name, mine);
    if (u.pathname === "/api/mcp/tokens" && init?.method === "POST") {
      const b = JSON.parse(String(init.body)) as { name: string; days: number; client?: string };
      const token = `zmcp_${name.slice(5)}_${String(mine.length).padStart(43, "T")}`;
      mine.push({ id: mine.length + 1, name: b.name, days: b.days, client: b.client ?? null, token });
      return Response.json({ token, item: { name: b.name } });
    }
    if (u.pathname === "/api/mcp/tokens") return Response.json({ tokens: mine.map(({ id, name: n, client }) => ({ id, name: n, client })) });
    const revoke = /^\/api\/mcp\/tokens\/(\d+)\/revoke$/.exec(u.pathname);
    if (revoke) {
      const t = mine.find((x) => x.id === Number(revoke[1]));
      return t ? Response.json({ ok: true, name: t.name, client: t.client }) : Response.json({ error: "Không có token này" }, { status: 404 });
    }
    return Response.json({ instance: name, email: check.email, path: u.pathname, ip: h.get("x-real-ip"), cookie: h.get("cookie") });
  }) as typeof fetch;

  const sent: Mail[] = [];
  const fetched: string[] = [];
  const clientDocs: Record<string, unknown> = {
    "https://chatgpt.com/oauth/zalo-client.json": {
      client_id: "https://chatgpt.com/oauth/zalo-client.json",
      client_name: "ChatGPT",
      redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
    },
  };
  let googleClaims: Record<string, unknown> = {};
  const app = createGatewayApp({
    env,
    db,
    keyHex: KEY,
    provisioner,
    sendMail: async (m) => void sent.push(m),
    instanceFetch,
    googleFetch: async () => Response.json({ id_token: `h.${Buffer.from(JSON.stringify(googleClaims)).toString("base64url")}.s` }),
    oauthFetch: async (url) => {
      fetched.push(url);
      const doc = clientDocs[url];
      return doc ? Response.json(doc) : new Response("không có", { status: 404 });
    },
    webDistDir: "/khong-co-dist",
    version: "test",
    socketIp: () => "127.0.0.1", // như nginx trên máy chuyển tới
  });
  const cookieOf = (email: string) => `${SESSION_COOKIE}=${signValue(SESSION_SECRET, { e: email, n: email, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  const call = (path: string, o: { ip?: string; email?: string; method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
    app.request(path, {
      method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
      headers: {
        "x-real-ip": o.ip ?? OFFICE,
        ...(o.email ? { cookie: cookieOf(o.email) } : {}),
        ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
        ...o.headers,
      },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
  const ADMIN = "loi@pebsteel.com.vn";
  const addUser = async (email: string) => {
    const r = await call("/gw/api/admin/users", { email: ADMIN, body: { email } });
    assert.equal(r.status, 200, await r.clone().text());
    return ((await r.json()) as { instanceId: string }).instanceId;
  };
  return { env, db, app, call, addUser, sent, setGoogle: (c: Record<string, unknown>) => (googleClaims = c), ADMIN, cookieOf, issued, fetched };
}

describe("gateway: IP văn phòng", () => {
  it("ngoài văn phòng: trang web 403 (HTML), API 403 JSON; chỉ tin X-Real-IP khi đến từ nginx trên máy", async () => {
    const s = setup();
    const page = await s.call("/", { ip: OUTSIDE, headers: { accept: "text/html" } });
    assert.equal(page.status, 403);
    const html = await page.text();
    assert.match(html, /Chỉ mở trong mạng văn phòng/);
    assert.match(html, /Office network only/, "song ngữ Việt / Anh");
    assert.equal((await s.call("/gw/api/me", { ip: OUTSIDE })).status, 403);
    assert.equal((await s.call("/auth/login", { ip: OUTSIDE })).status, 403, "chặn trước cả bước Google");
    assert.equal((await s.call("/gw/api/me", { ip: OFFICE })).status, 200);
    assert.ok(listLog(s.db, "blocked", 5).length >= 1);

    // Kết nối không phải từ nginx tự gửi X-Real-IP văn phòng: không tin
    const direct = createGatewayApp({ env: s.env, db: s.db, keyHex: KEY, provisioner: {} as never, sendMail: async () => {}, webDistDir: "/x", version: "t", socketIp: () => OUTSIDE });
    assert.equal((await direct.request("/gw/api/me", { headers: { "x-real-ip": OFFICE } })).status, 403);
  });

  it("/mcp không giới hạn IP: từ ngoài văn phòng vẫn tới được bước kiểm token", async () => {
    const s = setup();
    const r = await s.call("/mcp", { ip: OUTSIDE, method: "POST" });
    assert.equal(r.status, 401);
    assert.match(await r.text(), /Token MCP/);
  });
});

describe("gateway: mô tả máy chủ MCP (/.well-known)", () => {
  it("bật: trả tên hiển thị cho mọi IP, không khai báo OAuth; tắt: 404; các đường .well-known khác 404 (không phải 403)", async () => {
    const on = setup({ MCP_RESOURCE_METADATA: "true" });
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const r = await on.call(path, { ip: OUTSIDE });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), {
        resource: "https://zalo-mcp.dev.pebsteel.com/mcp",
        resource_name: "Pebsteel Zalo MCP",
        bearer_methods_supported: ["header"],
      });
    }
    assert.equal((await on.call("/.well-known/oauth-authorization-server", { ip: OUTSIDE })).status, 404);
    assert.equal((await on.call("/gw/api/me", { ip: OUTSIDE })).status, 403, "trang web vẫn chỉ IP văn phòng");
    const off = setup();
    assert.equal((await off.call("/.well-known/oauth-protected-resource/mcp", { ip: OUTSIDE })).status, 404);
  });
});

describe("gateway: đăng nhập Google", () => {
  async function login(s: ReturnType<typeof setup>, claims: (nonce: string) => Record<string, unknown>, opts: { badState?: boolean } = {}) {
    const start = await s.call("/auth/login?next=/threads");
    const loc = new URL(start.headers.get("location")!);
    const oauth = start.headers.get("set-cookie")!.split(";")[0]!;
    s.setGoogle(claims(loc.searchParams.get("nonce")!));
    const state = opts.badState ? "sai" : loc.searchParams.get("state")!;
    return s.call(`/auth/callback?state=${state}&code=abc`, { headers: { cookie: oauth } });
  }
  const claims = (email: string) => (nonce: string) => ({ aud: "cid", iss: "https://accounts.google.com", exp: Math.floor(Date.now() / 1000) + 300, nonce, email_verified: true, email, name: "X" });

  it("email công ty: tạo phiên, quay về đúng trang; cookie HttpOnly + Secure", async () => {
    const s = setup();
    const r = await login(s, claims("an.tran@pebsteel.com"));
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), "/threads");
    const set = r.headers.getSetCookie().find((x) => x.startsWith(SESSION_COOKIE))!;
    assert.match(set, /HttpOnly/);
    assert.match(set, /Secure/);
  });

  it("từ chối: email ngoài công ty, sai state, sai nonce, email chưa xác minh -> trang Không có quyền", async () => {
    const s = setup();
    for (const r of [
      await login(s, claims("ten.rieng@gmail.com")),
      await login(s, claims("a@pebsteel.com"), { badState: true }),
      await login(s, (n) => ({ ...claims("a@pebsteel.com")(n), nonce: "khac" })),
      await login(s, (n) => ({ ...claims("a@pebsteel.com")(n), email_verified: false })),
    ]) {
      assert.equal(r.headers.get("location"), "/gw/denied");
      assert.ok(!r.headers.getSetCookie().some((x) => x.startsWith(`${SESSION_COOKIE}=`) && !x.includes("Max-Age=0")));
    }
  });

  it("/auth/dev không có trên server thật (PUBLIC_URL https)", async () => {
    assert.equal((await setup().call("/auth/dev?email=a@pebsteel.com")).status, 404);
  });
});

describe("gateway: chuyển tới đúng container, tách người dùng", () => {
  it("mỗi người tới container của mình, kèm email đã ký + IP thật; header danh tính và cookie từ trình duyệt bị bỏ", async () => {
    const s = setup();
    const a = await s.addUser("an.tran@pebsteel.com");
    const b = await s.addUser("binh.le@pebsteel.com.vn");
    const forged = signGatewayIdentity("00".repeat(32), "binh.le@pebsteel.com.vn");
    const r = await s.call("/api/threads?x=1", { email: "an.tran@pebsteel.com", headers: { [GATEWAY_IDENTITY_HEADER]: forged } });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { instance: `zmcp-${a}`, email: "an.tran@pebsteel.com", path: "/api/threads", ip: OFFICE, cookie: null });
    const rb = (await (await s.call("/api/threads", { email: "binh.le@pebsteel.com.vn" })).json()) as { instance: string };
    assert.equal(rb.instance, `zmcp-${b}`);
  });

  it("/mcp: token chọn container theo mã người dùng, giữ header Authorization; token của mã không tồn tại 401", async () => {
    const s = setup();
    await s.addUser("an.tran@pebsteel.com");
    const b = await s.addUser("binh.le@pebsteel.com");
    const token = `zmcp_${b}_${"A".repeat(43)}`;
    const r = (await (await s.call("/mcp", { ip: OUTSIDE, method: "POST", headers: { authorization: `Bearer ${token}` } })).json()) as Record<string, string>;
    assert.deepEqual(r, { instance: `zmcp-${b}`, auth: `Bearer ${token}`, ip: OUTSIDE });
    assert.equal((await s.call("/mcp", { method: "POST", headers: { authorization: `Bearer zmcp_u99_${"A".repeat(43)}` } })).status, 401);
  });

  it("chưa đăng nhập / chưa có tài khoản / đang tạm dừng: không tới container nào", async () => {
    const s = setup();
    assert.equal((await s.call("/api/threads")).status, 401);
    const html = await s.call("/threads", { headers: { accept: "text/html" } });
    assert.equal(html.status, 302);
    assert.equal(html.headers.get("location"), "/gw/login?next=%2Fthreads");
    assert.equal((await s.call("/api/threads", { email: "chua.co@pebsteel.com" })).status, 403);
    const id = await s.addUser("an.tran@pebsteel.com");
    assert.equal((await s.call("/gw/api/admin/users/an.tran%40pebsteel.com/pause", { email: s.ADMIN, body: {} })).status, 200);
    assert.equal((await s.call("/api/threads", { email: "an.tran@pebsteel.com" })).status, 403);
    assert.equal((await s.call("/mcp", { method: "POST", headers: { authorization: `Bearer zmcp_${id}_${"A".repeat(43)}` } })).status, 503);
  });
});

describe("gateway: yêu cầu tài khoản + trang Quản trị", () => {
  it("người chưa có tài khoản gửi yêu cầu (admin nhận email nếu đã cài); admin duyệt thì tạo container", async () => {
    const s = setup();
    const save = await s.call("/gw/api/admin/email", { email: s.ADMIN, body: { from: "helpdesk@pebsteel.com.vn", displayName: "Zalo MCP", appPassword: "abcd efgh", recipients: [], notifyRequests: true } });
    const view = (await save.json()) as Record<string, unknown>;
    assert.equal(view.hasPassword, true);
    assert.ok(!JSON.stringify(view).includes("abcd"), "không trả app password về trang");

    assert.equal((await s.call("/gw/api/request", { email: "an.tran@pebsteel.com", body: { note: "Claude tổng hợp đơn" } })).status, 200);
    assert.equal((await s.call("/gw/api/request", { email: "an.tran@pebsteel.com", body: {} })).status, 409);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(s.sent.length, 1);
    assert.deepEqual(s.sent[0]!.to, [s.ADMIN]);

    const ov = (await (await s.call("/gw/api/admin/overview", { email: s.ADMIN })).json()) as { requests: Array<{ id: number }> };
    assert.equal((await s.call(`/gw/api/admin/requests/${ov.requests[0]!.id}/approve`, { email: s.ADMIN, body: { admin: false } })).status, 200);
    assert.ok(getUser(s.db, "an.tran@pebsteel.com"));
    const me = (await (await s.call("/gw/api/me", { email: "an.tran@pebsteel.com" })).json()) as { account: { status: string } };
    assert.equal(me.account.status, "active");
  });

  it("chỉ admin; chỉ email công ty; xóa phải gõ lại email; nhật ký ghi việc admin làm", async () => {
    const s = setup();
    assert.equal((await s.call("/gw/api/admin/overview", { email: "an.tran@pebsteel.com" })).status, 403);
    assert.equal((await s.call("/gw/api/admin/users", { email: s.ADMIN, body: { email: "x@gmail.com" } })).status, 400);
    await s.addUser("an.tran@pebsteel.com");
    assert.equal((await s.call("/gw/api/admin/users", { email: s.ADMIN, body: { email: "an.tran@pebsteel.com" } })).status, 409);
    const del = (confirm: string) => s.call("/gw/api/admin/users/an.tran%40pebsteel.com/delete", { email: s.ADMIN, body: { confirm, deleteData: false } });
    assert.equal((await del("sai@pebsteel.com")).status, 400);
    assert.equal((await del("an.tran@pebsteel.com")).status, 200);
    assert.equal(getUser(s.db, "an.tran@pebsteel.com"), null);
    assert.ok(listLog(s.db, "admin", 10).some((x) => x.text.includes("Xóa người dùng an.tran@pebsteel.com (giữ dữ liệu)")));
  });

  it("cấp quyền admin qua trang; không xóa IP văn phòng chứa IP mình đang dùng", async () => {
    const s = setup();
    assert.equal((await s.call("/gw/api/admin/admins", { email: s.ADMIN, body: { email: "minh.le@pebsteel.com" } })).status, 200);
    assert.equal((await s.call("/gw/api/admin/overview", { email: "minh.le@pebsteel.com" })).status, 200);
    assert.equal((await s.call("/gw/api/admin/admins/remove", { email: "minh.le@pebsteel.com", body: { email: s.ADMIN } })).status, 400);
    assert.equal((await s.call("/gw/api/admin/office-ips", { email: s.ADMIN, body: { text: "192.0.2.0/24", label: "Nhà máy" } })).status, 200);
    const r = await s.call("/gw/api/admin/office-ips/remove", { email: s.ADMIN, body: { text: "203.0.113.0/24" } });
    assert.equal(r.status, 400);
    assert.match(await r.text(), /tự khóa/);
  });

  it("POST không phải JSON bị chặn (chống CSRF bằng form)", async () => {
    const s = setup();
    const r = await s.app.request("/gw/api/request", { method: "POST", headers: { "x-real-ip": OFFICE, cookie: s.cookieOf("a@pebsteel.com"), "content-type": "application/x-www-form-urlencoded" }, body: "note=x" });
    assert.equal(r.status, 415);
  });
});

describe("gateway: OAuth cho ChatGPT web (/mcp-oauth)", () => {
  const CHATGPT = "https://chatgpt.com/connector_platform_oauth_redirect";
  const VERIFIER = "v".repeat(20) + "-verifier-dung-chuan-pkce-43ky-tu";
  const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
  const USER = "an.tran@pebsteel.com";

  async function register(s: ReturnType<typeof setup>, redirect = CHATGPT, extra: Record<string, unknown> = {}) {
    const r = await s.app.request("/oauth/register", {
      method: "POST",
      headers: { "x-real-ip": OUTSIDE, "content-type": "application/json" },
      body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [redirect], token_endpoint_auth_method: "none", ...extra }),
    });
    return { status: r.status, body: (await r.json()) as Record<string, string> };
  }
  const authorizeUrl = (clientId: string, o: Record<string, string> = {}) =>
    `/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CHATGPT,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      state: "st-123",
      resource: "https://zalo-mcp.dev.pebsteel.com/mcp-oauth",
      ...o,
    }).toString()}`;
  /** Đi hết: xin quyền -> trang đồng ý -> Cho phép; trả mã cấp quyền */
  async function consent(s: ReturnType<typeof setup>, clientId: string, allow = true, days = 90) {
    const a = await s.call(authorizeUrl(clientId), { email: USER, headers: { accept: "text/html" } });
    assert.equal(a.status, 302);
    const loc = new URL(a.headers.get("location")!, "https://x");
    assert.equal(loc.pathname, "/gw/oauth/consent");
    const r = loc.searchParams.get("r")!;
    const post = await s.call("/gw/api/oauth/consent", { email: USER, body: { r, allow, days } });
    assert.equal(post.status, 200, await post.clone().text());
    return { r, ...((await post.json()) as { redirect: string; tokenName?: string; expiresAt?: string | null }) };
  }
  const token = async (s: ReturnType<typeof setup>, body: Record<string, string>) => {
    const r = await s.app.request("/oauth/token", {
      method: "POST",
      headers: { "x-real-ip": OUTSIDE, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
    return { status: r.status, headers: r.headers, body: (await r.json()) as Record<string, unknown> };
  };

  it("mô tả OAuth chỉ ở /mcp-oauth và issuer /oauth; /mcp và gốc giữ nguyên (Claude Desktop vẫn dùng API key)", async () => {
    const s = setup({ MCP_RESOURCE_METADATA: "true" });
    const prm = await s.call("/.well-known/oauth-protected-resource/mcp-oauth", { ip: OUTSIDE });
    assert.equal(prm.status, 200);
    assert.equal(prm.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(((await prm.json()) as { authorization_servers: string[] }).authorization_servers, ["https://zalo-mcp.dev.pebsteel.com/oauth"]);
    for (const path of ["/.well-known/oauth-authorization-server/oauth", "/.well-known/openid-configuration/oauth", "/oauth/.well-known/openid-configuration"]) {
      const m = (await (await s.call(path, { ip: OUTSIDE })).json()) as Record<string, unknown>;
      assert.equal(m.issuer, "https://zalo-mcp.dev.pebsteel.com/oauth");
      assert.deepEqual(m.code_challenge_methods_supported, ["S256"]);
    }
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
      assert.equal((await s.call(path, { ip: OUTSIDE })).status, 404, `${path} ở gốc phải 404`);
    }
    const mcp = (await (await s.call("/.well-known/oauth-protected-resource/mcp", { ip: OUTSIDE })).json()) as Record<string, unknown>;
    assert.equal(mcp.authorization_servers, undefined, "/mcp không khai báo OAuth");
    const r = await s.call("/mcp-oauth", { ip: OUTSIDE, method: "POST" });
    assert.equal(r.status, 401);
    assert.match(r.headers.get("www-authenticate")!, /resource_metadata="https:\/\/zalo-mcp\.dev\.pebsteel\.com\/\.well-known\/oauth-protected-resource\/mcp-oauth"/);
  });

  it("đăng ký: chỉ địa chỉ trả về https trên tên miền cho phép; ứng dụng lạ bị chặn và ghi nhật ký", async () => {
    const s = setup();
    const ok = await register(s);
    assert.equal(ok.status, 201);
    assert.match(ok.body.client_id!, /^zc_/);
    assert.equal(ok.body.token_endpoint_auth_method, "none");
    for (const bad of ["https://evil.example/cb", "http://chatgpt.com/cb", "https://chatgpt.com.evil.example/cb"]) {
      const r = await register(s, bad);
      assert.equal(r.status, 400, bad);
      assert.equal(r.body.error, "invalid_redirect_uri");
    }
    assert.ok(listLog(s.db, "oauth", 10).some((x) => x.text.includes("evil.example")));
    const secretClient = await register(s, CHATGPT, { token_endpoint_auth_method: "client_secret_post" });
    assert.ok(secretClient.body.client_secret, "ứng dụng xin client_secret thì được cấp");
  });

  it("trang cấp quyền: ngoài văn phòng 403; chưa đăng nhập thì sang Google; ứng dụng / địa chỉ lạ thì trang lỗi, không chuyển hướng", async () => {
    const s = setup();
    await s.addUser(USER);
    const { body } = await register(s);
    const out = await s.call(authorizeUrl(body.client_id!), { ip: OUTSIDE, headers: { accept: "text/html" } });
    assert.equal(out.status, 403);
    assert.match(await out.text(), /Chỉ kết nối được từ mạng văn phòng[\s\S]*198\.51\.100\.9/);
    const anon = await s.call(authorizeUrl(body.client_id!), { headers: { accept: "text/html" } });
    assert.match(anon.headers.get("location")!, /^\/gw\/login\?next=%2Foauth%2Fauthorize%3F/);
    const fake = await s.call(authorizeUrl("zc_gia-mao.abc"), { email: USER });
    assert.equal(fake.headers.get("location"), "/gw/oauth/error?reason=client");
    const wrongRedirect = await s.call(authorizeUrl(body.client_id!, { redirect_uri: "https://evil.example/cb" }), { email: USER });
    assert.equal(wrongRedirect.headers.get("location"), "/gw/oauth/error?reason=redirect&host=evil.example");
    const noPkce = await s.call(authorizeUrl(body.client_id!, { code_challenge_method: "plain" }), { email: USER });
    const back = new URL(noPkce.headers.get("location")!);
    assert.equal(`${back.origin}${back.pathname}`, CHATGPT);
    assert.equal(back.searchParams.get("error"), "invalid_request");
    assert.equal(back.searchParams.get("state"), "st-123");
    const noAccount = await s.call(authorizeUrl(body.client_id!), { email: "chua.co@pebsteel.com" });
    assert.equal(noAccount.headers.get("location"), "/gw/?app=ChatGPT");
  });

  it("đủ luồng: Cho phép -> mã một lần + PKCE -> token MCP thường trong container (tên ChatGPT web, hạn chọn) -> dùng ở /mcp-oauth", async () => {
    const s = setup();
    const inst = await s.addUser(USER);
    const { body } = await register(s);
    const c1 = await consent(s, body.client_id!, true, 180);
    assert.equal(c1.tokenName, "ChatGPT web");
    const back = new URL(c1.redirect);
    assert.equal(back.searchParams.get("state"), "st-123");
    assert.equal(back.searchParams.get("iss"), "https://zalo-mcp.dev.pebsteel.com/oauth");
    const code = back.searchParams.get("code")!;

    const info = (await (await s.call(`/gw/api/oauth/consent?r=${encodeURIComponent(c1.r)}`, { email: USER })).json()) as Record<string, unknown>;
    assert.deepEqual(info.app, { name: "ChatGPT", host: "chatgpt.com" });
    assert.deepEqual(info.nick, { name: `Nick zmcp-${inst}`, readOnly: true });
    assert.equal((await s.call(`/gw/api/oauth/consent?r=${encodeURIComponent(c1.r)}`, { email: "binh.le@pebsteel.com" })).status, 400, "liên kết của người khác");

    const wrong = await token(s, { grant_type: "authorization_code", code: "khong-co", client_id: body.client_id!, redirect_uri: CHATGPT, code_verifier: VERIFIER });
    assert.equal(wrong.body.error, "invalid_grant");
    const t = await token(s, { grant_type: "authorization_code", code, client_id: body.client_id!, redirect_uri: CHATGPT, code_verifier: VERIFIER });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(t.headers.get("cache-control"), "no-store");
    assert.equal(t.body.token_type, "Bearer");
    assert.equal(t.body.expires_in, 180 * 86_400);
    assert.match(String(t.body.access_token), new RegExp(`^zmcp_${inst}_`));
    assert.deepEqual(
      s.issued.get(`zmcp-${inst}`)!.map((x) => ({ name: x.name, days: x.days, client: x.client })),
      [{ name: "ChatGPT web", days: 180, client: "chatgpt.com" }],
    );
    const again = await token(s, { grant_type: "authorization_code", code, client_id: body.client_id!, redirect_uri: CHATGPT, code_verifier: VERIFIER });
    assert.equal(again.body.error, "invalid_grant", "mã chỉ dùng một lần");
    assert.ok(listLog(s.db, "oauth", 5).some((x) => x.actor === USER && x.text === "Liên kết ChatGPT web (chatgpt.com), hạn 180 ngày"));

    const use = await s.call("/mcp-oauth", { ip: OUTSIDE, method: "POST", headers: { authorization: `Bearer ${String(t.body.access_token)}` } });
    assert.equal(use.status, 200);
    assert.deepEqual(((await use.json()) as { path: string }).path, "/mcp-oauth");
    const bad = await s.call("/mcp-oauth", { ip: OUTSIDE, method: "POST", headers: { authorization: `Bearer zmcp_${inst}_${"Z".repeat(43)}` } });
    assert.equal(bad.status, 401);
    assert.match(bad.headers.get("www-authenticate")!, /resource_metadata=/, "container từ chối thì vẫn chỉ đường OAuth để ChatGPT đăng nhập lại");

    const c2 = await consent(s, body.client_id!, true, 0);
    assert.equal(c2.tokenName, "ChatGPT web 2", "không trùng tên kết nối đang có");
    assert.equal(c2.expiresAt, null);
    const t2 = await token(s, { grant_type: "authorization_code", code: new URL(c2.redirect).searchParams.get("code")!, client_id: body.client_id!, code_verifier: VERIFIER });
    assert.equal(t2.body.expires_in, undefined, "không hết hạn: không gửi expires_in");
  });

  it("PKCE sai, client khác, Từ chối: không cấp token; Từ chối trả access_denied về ứng dụng và ghi nhật ký", async () => {
    const s = setup();
    await s.addUser(USER);
    const { body } = await register(s);
    const other = (await register(s, CHATGPT, { client_name: "Ứng dụng khác" })).body.client_id!;
    const c1 = await consent(s, body.client_id!);
    const code = new URL(c1.redirect).searchParams.get("code")!;
    assert.equal((await token(s, { grant_type: "authorization_code", code, client_id: other, code_verifier: VERIFIER })).body.error, "invalid_grant");
    const c2 = await consent(s, body.client_id!);
    const code2 = new URL(c2.redirect).searchParams.get("code")!;
    assert.equal((await token(s, { grant_type: "authorization_code", code: code2, client_id: body.client_id!, code_verifier: "x".repeat(43) })).body.error, "invalid_grant");
    assert.equal((await token(s, { grant_type: "refresh_token", refresh_token: "x", client_id: body.client_id! })).body.error, "unsupported_grant_type");

    const denied = await consent(s, body.client_id!, false);
    const back = new URL(denied.redirect);
    assert.equal(back.searchParams.get("error"), "access_denied");
    assert.equal(back.searchParams.get("code"), null);
    assert.ok(listLog(s.db, "oauth", 5).some((x) => x.text === "Từ chối kết nối ChatGPT web (chatgpt.com)"));
    assert.equal(s.issued.get("zmcp-u1")?.length ?? 0, 0);
  });

  it("client_id là URL tài liệu mô tả (CIMD): chỉ tải từ tên miền cho phép", async () => {
    const s = setup();
    await s.addUser(USER);
    const cimd = "https://chatgpt.com/oauth/zalo-client.json";
    const c = await consent(s, cimd);
    const t = await token(s, { grant_type: "authorization_code", code: new URL(c.redirect).searchParams.get("code")!, client_id: cimd, code_verifier: VERIFIER });
    assert.equal(t.status, 200);
    const evil = await s.call(authorizeUrl("https://evil.example/client.json"), { email: USER });
    assert.equal(evil.headers.get("location"), "/gw/oauth/error?reason=client");
    assert.ok(!s.fetched.some((u) => u.includes("evil.example")), "không tải gì từ tên miền lạ");
  });

  it("admin tắt OAuth: mô tả 404, /mcp-oauth 404, xin quyền ra trang lỗi; /mcp không ảnh hưởng; chỉ admin bật / tắt", async () => {
    const s = setup();
    const inst = await s.addUser(USER);
    const { body } = await register(s);
    assert.equal((await s.call("/gw/api/admin/oauth", { email: USER, body: { enabled: false } })).status, 403);
    const off = await s.call("/gw/api/admin/oauth", { email: s.ADMIN, body: { enabled: false } });
    assert.deepEqual(await off.json(), { enabled: false, url: "https://zalo-mcp.dev.pebsteel.com/mcp-oauth", allowedHosts: ["chatgpt.com", "openai.com", "claude.ai", "claude.com"] });
    assert.equal((await s.call("/.well-known/oauth-protected-resource/mcp-oauth", { ip: OUTSIDE })).status, 404);
    assert.equal((await s.call("/mcp-oauth", { ip: OUTSIDE, method: "POST", headers: { authorization: `Bearer zmcp_${inst}_${"A".repeat(43)}` } })).status, 404);
    assert.equal((await s.call(authorizeUrl(body.client_id!), { email: USER })).headers.get("location"), "/gw/oauth/error?reason=disabled");
    assert.equal((await register(s)).status, 404);
    assert.equal((await s.call("/mcp", { ip: OUTSIDE, method: "POST", headers: { authorization: `Bearer zmcp_${inst}_${"A".repeat(43)}` } })).status, 200);
    assert.deepEqual(await (await s.call("/gw/api/oauth/info", { email: USER })).json(), { enabled: false, url: "https://zalo-mcp.dev.pebsteel.com/mcp-oauth" });
    assert.ok(listLog(s.db, "admin", 5).some((x) => x.text.startsWith("Tắt kết nối OAuth")));
    await s.call("/gw/api/admin/oauth", { email: s.ADMIN, body: { enabled: true } });
    assert.equal((await s.call("/.well-known/oauth-protected-resource/mcp-oauth", { ip: OUTSIDE })).status, 200);
  });

  it("người dùng thu hồi kết nối OAuth ở Cài đặt: nhật ký OAuth của gateway ghi lại; token thường thì không", async () => {
    const s = setup();
    await s.addUser(USER);
    const { body } = await register(s);
    const c = await consent(s, body.client_id!);
    await token(s, { grant_type: "authorization_code", code: new URL(c.redirect).searchParams.get("code")!, client_id: body.client_id!, code_verifier: VERIFIER });
    const r = await s.call("/api/mcp/tokens/1/revoke", { email: USER, body: {} });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, name: "ChatGPT web", client: "chatgpt.com" });
    assert.ok(listLog(s.db, "oauth", 5).some((x) => x.actor === USER && x.text === 'Thu hồi kết nối "ChatGPT web" (chatgpt.com)'));
    const ov = (await (await s.call("/gw/api/admin/overview", { email: s.ADMIN })).json()) as { users: Array<{ oauthTokens: number }>; oauth: { enabled: boolean } };
    assert.equal(ov.users[0]!.oauthTokens, 1);
    assert.equal(ov.oauth.enabled, true);
  });
});
