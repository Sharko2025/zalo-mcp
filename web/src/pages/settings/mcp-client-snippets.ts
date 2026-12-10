/**
 * Đoạn cấu hình để chép vào từng ứng dụng AI (mục Kết nối AI). Token chỉ có lúc vừa tạo; không có token thì dùng chữ giữ
 * chỗ <TOKEN> để người dùng tự điền token đã cất.
 */
export type McpClientId = "claude-code" | "claude-ai" | "gemini-cli" | "antigravity";

export const MCP_CLIENTS: Array<{ id: McpClientId; label: string; hint: string }> = [
  { id: "claude-code", label: "Claude Code", hint: "Chạy một lần trong terminal:" },
  { id: "claude-ai", label: "Claude.ai / Claude Desktop", hint: "Settings › Connectors › Add custom connector, phần Request headers:" },
  { id: "gemini-cli", label: "Gemini CLI", hint: "Thêm vào ~/.gemini/settings.json:" },
  { id: "antigravity", label: "Antigravity", hint: "Thêm vào ~/.gemini/config/mcp_config.json:" },
];

const SERVER_NAME = "zalo-mcp";

export function mcpClientSnippet(client: McpClientId, url: string, token: string | null): string {
  const t = token ?? "<TOKEN>";
  const json = (urlKey: "httpUrl" | "serverUrl") =>
    JSON.stringify({ mcpServers: { [SERVER_NAME]: { [urlKey]: url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2);
  switch (client) {
    case "claude-code":
      return `claude mcp add --transport http ${SERVER_NAME} ${url} \\\n  --header "Authorization: Bearer ${t}"`;
    case "claude-ai":
      return `Name:   Pebsteel Zalo MCP\nURL:    ${url}\nHeader: Authorization = Bearer ${t}`;
    case "gemini-cli":
      return json("httpUrl");
    case "antigravity":
      return json("serverUrl");
  }
}
