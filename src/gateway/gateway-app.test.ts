import assert from "node:assert/strict";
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

  // Container giả: kiểm danh tính đúng như container thật, trả lại những gì nó nhận
  const instanceFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const name = u.hostname;
    const envOf = containers.get(name);
    if (!envOf) throw new Error("connect ECONNREFUSED");
    const get = (k: string) => envOf.find((v) => v.startsWith(`${k}=`))!.split("=").slice(1).join("=");
    const h = new Headers(init?.headers);
    if (u.pathname === "/mcp") return Response.json({ instance: name, auth: h.get("authorization"), ip: h.get("x-real-ip") });
    const check = verifyGatewayIdentity(h.get(GATEWAY_IDENTITY_HEADER) ?? undefined, { secretHex: get("GATEWAY_SHARED_SECRET"), ownerEmail: get("GATEWAY_OWNER_EMAIL") });
    if (!check.ok) return Response.json({ error: check.reason }, { status: 401 });
    if (u.pathname === "/api/session") return Response.json({ account: { displayName: `Nick ${name}`, readOnly: true } });
    if (u.pathname === "/api/mcp/tokens") return Response.json({ tokens: [] });
    return Response.json({ instance: name, email: check.email, path: u.pathname, ip: h.get("x-real-ip"), cookie: h.get("cookie") });
  }) as typeof fetch;

  const sent: Mail[] = [];
  let googleClaims: Record<string, unknown> = {};
  const app = createGatewayApp({
    env,
    db,
    keyHex: KEY,
    provisioner,
    sendMail: async (m) => void sent.push(m),
    instanceFetch,
    googleFetch: async () => Response.json({ id_token: `h.${Buffer.from(JSON.stringify(googleClaims)).toString("base64url")}.s` }),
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
  return { env, db, app, call, addUser, sent, setGoogle: (c: Record<string, unknown>) => (googleClaims = c), ADMIN, cookieOf };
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
