import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parseEnv } from "../../config/env-schema.js";
import { sampleMessage } from "../../storage/archive-store-test-helpers.js";
import { upsertMessage } from "../../storage/message-write-store.js";
import { openArchiveDatabase } from "../../storage/open-archive-database.js";
import { mcpHttpRoute } from "./mcp-http-route.js";
import { createMcpToken, listMcpCalls, openInstanceDb, revokeMcpToken } from "./mcp-token-store.js";

const env = parseEnv({});
const NOW = new Date("2026-12-09T08:00:00.000Z");

function setup(o: { readOnly?: boolean; callsPerMinute?: number } = {}) {
  const db = openArchiveDatabase(":memory:");
  upsertMessage(db, sampleMessage({ msgId: "1", text: "Chào anh" }), { source: "live", receivedAt: NOW.toISOString() });
  const instanceDb = openInstanceDb(":memory:");
  let ip = "203.0.113.7";
  const app = mcpHttpRoute({
    instanceDb,
    instanceId: "u3",
    toolContext: { db, env, mediaRoot: "/media", accountId: "test", readOnly: o.readOnly ?? false },
    callsPerMinute: o.callsPerMinute ?? 60,
    clientIp: () => ip || null,
    now: () => NOW,
  });
  const created = createMcpToken(instanceDb, { instanceId: "u3", name: "Claude Code", days: 90, now: NOW });
  assert.ok(created.ok);
  const connect = async (token: string) => {
    const client = new Client({ name: "test", version: "0" });
    const transport = new StreamableHTTPClientTransport(new URL("http://zmcp-u3:3210/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (url, init) => app.fetch(new Request(url, init)),
    });
    await client.connect(transport);
    return client;
  };
  const rawPost = (token: string | null, path = "/mcp") =>
    app.fetch(
      new Request(`http://zmcp-u3:3210${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
  const oauth = createMcpToken(instanceDb, { instanceId: "u3", name: "ChatGPT web", days: 90, now: NOW, client: "chatgpt.com" });
  assert.ok(oauth.ok);
  return { instanceDb, token: created.token, oauthToken: oauth.token, tokenId: created.record.id, connect, rawPost, setIp: (v: string) => (ip = v) };
}

describe("MCP qua HTTP (/mcp)", () => {
  it("token đúng: client MCP thật liệt kê tool và đọc được kho; mỗi lần gọi có nhật ký (không nội dung)", async () => {
    const s = setup();
    const client = await s.connect(s.token);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(tools.includes("list_threads") && tools.includes("send_message"));
    const r = (await client.callTool({ name: "list_threads", arguments: {} })) as { content: Array<{ text: string }> };
    assert.match(r.content[0]!.text, /u-lan/);
    const calls = listMcpCalls(s.instanceDb, 10);
    const call = calls.find((x) => x.tool === "list_threads");
    assert.deepEqual(call && { tokenName: call.tokenName, outcome: call.outcome, ip: call.ip }, { tokenName: "Claude Code", outcome: "ok", ip: "203.0.113.7" });
    assert.ok(!JSON.stringify(calls).includes("Chào anh"), "nhật ký không có nội dung tin");
  });

  it("không token / token sai / đã thu hồi: 401; sai 3 lần liền thì IP bị chặn 429, IP khác vẫn dùng được", async () => {
    const s = setup();
    for (let i = 0; i < 5; i += 1) assert.equal((await s.rawPost(null)).status, 401, "không gửi token (mở bằng trình duyệt) không bị tính là dò");
    assert.equal((await s.rawPost(s.token)).status, 200);
    assert.equal((await s.rawPost("zmcp_u3_" + "A".repeat(43))).status, 401);
    assert.equal((await s.rawPost("zmcp_u3_" + "B".repeat(43))).status, 401);
    assert.equal((await s.rawPost("sai")).status, 401);
    assert.equal((await s.rawPost(s.token)).status, 429, "IP đã bị chặn, kể cả token đúng");
    s.setIp("198.51.100.9");
    assert.equal((await s.rawPost(s.token)).status, 200);
    revokeMcpToken(s.instanceDb, s.tokenId, NOW);
    assert.equal((await s.rawPost(s.token)).status, 401);
    assert.ok(listMcpCalls(s.instanceDb, 20).some((c) => c.outcome === "blocked"));
  });

  it("không biết IP người gọi: token sai bao nhiêu lần cũng không khóa chung mọi người", async () => {
    const s = setup();
    s.setIp("");
    for (let i = 0; i < 5; i += 1) assert.equal((await s.rawPost("sai")).status, 401);
    assert.equal((await s.rawPost(s.token)).status, 200);
  });

  it("nick Chỉ đọc: tool gửi bị từ chối, nhật ký ghi tool_error", async () => {
    const s = setup({ readOnly: true });
    const client = await s.connect(s.token);
    const r = (await client.callTool({ name: "send_message", arguments: { thread_id: "u-lan", text: "hi" } })) as { isError?: boolean };
    assert.equal(r.isError, true);
    assert.equal(listMcpCalls(s.instanceDb, 5).find((c) => c.tool === "send_message")?.outcome, "tool_error");
  });

  it("vượt trần mỗi phút của token: 429", async () => {
    const s = setup({ callsPerMinute: 2 });
    assert.equal((await s.rawPost(s.token)).status, 200);
    assert.equal((await s.rawPost(s.token)).status, 200);
    assert.equal((await s.rawPost(s.token)).status, 429);
  });

  it("/mcp-oauth chỉ nhận token OAuth, /mcp chỉ nhận token thường; dán nhầm địa chỉ không làm khóa IP", async () => {
    const s = setup();
    assert.equal((await s.rawPost(s.oauthToken, "/mcp-oauth")).status, 200);
    for (let i = 0; i < 4; i += 1) {
      const wrong = await s.rawPost(s.token, "/mcp-oauth");
      assert.equal(wrong.status, 401);
      assert.match(((await wrong.json()) as { error: string }).error, /\/mcp,/);
      assert.equal((await s.rawPost(s.oauthToken, "/mcp")).status, 401);
    }
    assert.equal((await s.rawPost(s.token)).status, 200, "IP không bị chặn vì dán nhầm địa chỉ");
    const calls = listMcpCalls(s.instanceDb, 30);
    assert.equal(calls.find((c) => c.outcome === "ok" && c.tokenName === "ChatGPT web")?.method, "tools/list");
    assert.equal(calls.find((c) => c.tokenName === "ChatGPT web")?.via, "oauth");
    assert.equal(calls.find((c) => c.tokenName === "Claude Code")?.via, "token");
    assert.ok(calls.some((c) => c.outcome === "unauthorized" && c.via === "oauth"), "lượt gọi sai cũng biết đi vào địa chỉ nào");
  });
});
