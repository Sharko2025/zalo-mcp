/**
 * Đoạn cấu hình để chép vào từng ứng dụng AI (mục Kết nối AI). Token chỉ có lúc vừa tạo; không có token thì dùng chữ giữ
 * chỗ <TOKEN> để người dùng tự điền token đã cất.
 */
export type McpClientId = "claude-code" | "claude-ai" | "gemini-cli" | "antigravity";

/** Thứ tự tab: Claude.ai / Claude Desktop trước (đa số người dùng), chọn sẵn sau khi tạo token. `hint` nhiều dòng = các bước */
export const MCP_CLIENTS: Array<{ id: McpClientId; label: string; hint: string }> = [
  {
    id: "claude-ai",
    label: "Claude.ai / Claude Desktop",
    hint:
      "1. Mở Settings › Plugins.\n" +
      "2. Lần đầu chưa thấy nút Add: bấm Browse plugins (cuối danh sách) để mở trang Plugins. Từ lần sau nút Add có sẵn.\n" +
      "3. Trên trang Plugins: Add ▾ › Add custom connector.\n" +
      "4. Dán Server URL như dưới, bấm Continue.\n" +
      "5. Sửa Name thành Pebsteel Zalo MCP; Sign-in method để API key; dán token vào ô API key; Send as giữ Authorization: Bearer.\n" +
      "6. Bấm Add. Thấy Connected là xong.",
  },
  { id: "claude-code", label: "Claude Code", hint: "Chạy một lần trong terminal:" },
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
      return `Server URL: ${url}\nName:       Pebsteel Zalo MCP\nAPI key:    ${t}`;
    case "gemini-cli":
      return json("httpUrl");
    case "antigravity":
      return json("serverUrl");
  }
}
