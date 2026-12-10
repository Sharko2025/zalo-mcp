import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MCP_CLIENTS, mcpClientSnippet } from "./mcp-client-snippets";

const URL = "https://zalo-mcp.dev.pebsteel.com/mcp";
const T = "zmcp_u3_abc";

describe("đoạn cấu hình MCP cho từng ứng dụng AI", () => {
  it("Claude Code: lệnh claude mcp add qua http kèm header Bearer", () => {
    assert.equal(
      mcpClientSnippet("claude-code", URL, T),
      `claude mcp add --transport http zalo-mcp ${URL} \\\n  --header "Authorization: Bearer ${T}"`,
    );
  });

  it("Gemini CLI dùng httpUrl, Antigravity dùng serverUrl; JSON hợp lệ", () => {
    const gem = JSON.parse(mcpClientSnippet("gemini-cli", URL, T));
    assert.deepEqual(gem.mcpServers["zalo-mcp"], { httpUrl: URL, headers: { Authorization: `Bearer ${T}` } });
    const ag = JSON.parse(mcpClientSnippet("antigravity", URL, T));
    assert.equal(ag.mcpServers["zalo-mcp"].serverUrl, URL);
  });

  it("chưa có token (đã cất từ trước): chữ giữ chỗ <TOKEN>; đủ 4 ứng dụng", () => {
    const desktop = mcpClientSnippet("claude-ai", URL, null);
    assert.match(desktop, /API key: +<TOKEN>$/m);
    assert.doesNotMatch(desktop, /Bearer/, "ô API key của Claude Desktop chỉ nhận token, tự thêm Bearer");
    assert.match(mcpClientSnippet("claude-ai", URL, T), new RegExp(`^Server URL: ${URL}$`, "m"));
    assert.deepEqual(MCP_CLIENTS.map((c) => c.id), ["claude-ai", "chatgpt", "claude-code", "gemini-cli", "antigravity"], "Claude.ai / Desktop đứng đầu, ChatGPT kế bên");
    // ChatGPT Desktop: token đi trong header Authorization (ô Bearer token env var là TÊN biến môi trường, để trống)
    const gpt = mcpClientSnippet("chatgpt", URL, T);
    assert.match(gpt, new RegExp(`^URL: +${URL}$`, "m"));
    assert.match(gpt, new RegExp(`^Header: Authorization = Bearer ${T}$`, "m"));
    assert.match(gpt, /Streamable HTTP/);
  });
});
