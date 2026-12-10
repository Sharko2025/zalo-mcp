import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { McpCallsResponse, McpCreateTokenResponse, McpInfoResponse, McpTokensResponse, MeResponse } from "./dashboard-api-contract.js";
import { GATEWAY_IDENTITY_HEADER, signGatewayIdentity } from "./gateway-identity.js";
import { createDashboardHarness, TEST_HOST } from "./dashboard-test-harness.js";

const SECRET = "ef".repeat(32);
const OWNER = "loi.nguyen@pebsteel.com";
const gatewayEnv = {
  DEPLOY_MODE: "gateway",
  GATEWAY_OWNER_EMAIL: OWNER,
  GATEWAY_SHARED_SECRET: SECRET,
  DASHBOARD_ALLOWED_HOSTS: "zmcp-u3:3210",
  MCP_INSTANCE_ID: "u3",
  PUBLIC_URL: "https://zalo-mcp.dev.pebsteel.com",
};

async function gatewaySetup() {
  const h = await createDashboardHarness({ passwordSet: false, env: gatewayEnv });
  const as = (email: string, url: string, init: RequestInit = {}) =>
    h.call(url, { ...init, host: "zmcp-u3:3210", headers: { ...(init.headers as Record<string, string>), [GATEWAY_IDENTITY_HEADER]: signGatewayIdentity(SECRET, email) } });
  return { ...h, as };
}

describe("chế độ gateway (DEPLOY_MODE=gateway)", () => {
  it("không có / sai header gateway: 401 cả API lẫn trang web; đúng chủ thì vào thẳng, không cần mật khẩu", async () => {
    const h = await gatewaySetup();
    assert.equal((await h.call("/api/threads", { host: "zmcp-u3:3210" })).status, 401);
    assert.equal((await h.call("/", { host: "zmcp-u3:3210" })).status, 401);
    assert.equal((await h.as("an.tran@pebsteel.com", "/api/threads")).status, 401, "email khác chủ container");
    const forged = signGatewayIdentity("00".repeat(32), OWNER);
    assert.equal((await h.call("/api/threads", { host: "zmcp-u3:3210", headers: { [GATEWAY_IDENTITY_HEADER]: forged } })).status, 401);

    assert.equal((await h.as(OWNER, "/api/threads")).status, 200);
    const me = (await (await h.as(OWNER, "/api/auth/me")).json()) as MeResponse;
    assert.deepEqual({ mode: me.mode, userEmail: me.userEmail }, { mode: "gateway", userEmail: OWNER });
    assert.equal((await h.as(OWNER, "/api/auth/login", h.json({ password: "x" }))).status, 404, "không có đăng nhập mật khẩu");
    assert.equal((await h.as(OWNER, "/api/auth/setup", h.json({ password: "x", confirm: "x" }))).status, 404);
  });

  it("/healthz không cần đăng nhập; route chỉ dành cho máy cá nhân (Zalo PC) trả 404; Host lạ vẫn bị chặn", async () => {
    const h = await gatewaySetup();
    const health = await h.call("/healthz", { host: "zmcp-u3:3210" });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, version: "0.0.0", mode: "gateway" });
    assert.equal((await h.as(OWNER, "/api/zalo-pc-media")).status, 404);
    assert.equal((await h.call("/healthz", { host: "evil.example:3210" })).status, 403);
  });

  it("Kết nối AI: địa chỉ MCP theo PUBLIC_URL; tạo token (trả một lần), danh sách không lộ token, dùng được ở /mcp, thu hồi xong 401", async () => {
    const h = await gatewaySetup();
    const info = (await (await h.as(OWNER, "/api/mcp/info")).json()) as McpInfoResponse;
    assert.deepEqual(info, { url: "https://zalo-mcp.dev.pebsteel.com/mcp", readOnly: false, lifetimesDays: [30, 90, 180, 365, 0] });

    assert.equal((await h.as(OWNER, "/api/mcp/tokens", h.json({ name: "x", days: 7 }))).status, 400);
    const created = (await (await h.as(OWNER, "/api/mcp/tokens", h.json({ name: "Claude Code", days: 90 }))).json()) as McpCreateTokenResponse;
    assert.match(created.token, /^zmcp_u3_/);
    const list = (await (await h.as(OWNER, "/api/mcp/tokens")).json()) as McpTokensResponse;
    assert.equal(list.tokens.length, 1);
    assert.ok(!JSON.stringify(list).includes(created.token.slice(12)), "danh sách không chứa token");

    const mcp = (token: string) =>
      h.call("/mcp", {
        host: "zmcp-u3:3210",
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    assert.equal((await mcp(created.token)).status, 200, "/mcp không cần header gateway, chỉ cần token");
    assert.equal((await h.as(OWNER, `/api/mcp/tokens/${created.item.id}/revoke`, h.json({}))).status, 200);
    assert.equal((await mcp(created.token)).status, 401);
    const calls = (await (await h.as(OWNER, "/api/mcp/calls")).json()) as McpCallsResponse;
    assert.deepEqual(calls.calls.map((c) => c.outcome), ["unauthorized", "ok"]);
  });

  it("chạy trên máy (local) giữ nguyên: vẫn bắt mật khẩu, không nhận header gateway thay mật khẩu", async () => {
    const h = await createDashboardHarness();
    const res = await h.call("/api/threads", { host: TEST_HOST, headers: { [GATEWAY_IDENTITY_HEADER]: signGatewayIdentity(SECRET, OWNER) } });
    assert.equal(res.status, 401);
  });
});
