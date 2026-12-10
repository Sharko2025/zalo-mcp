import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { createMcpToken, listMcpCalls, listMcpTokens, NEVER_EXPIRES, revokeMcpToken, TOKEN_LIFETIMES_DAYS, type McpTokenRecord } from "../../mcp/http/mcp-token-store.js";
import type { McpCallsResponse, McpCreateTokenRequest, McpCreateTokenResponse, McpInfoResponse, McpRevokeTokenResponse, McpTokenItem, McpTokensResponse } from "../dashboard-api-contract.js";

const toItem = (r: McpTokenRecord): McpTokenItem => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  createdAt: r.createdAt,
  expiresAt: r.expiresAt === NEVER_EXPIRES ? null : r.expiresAt,
  lastUsedAt: r.lastUsedAt,
  client: r.client,
});

/**
 * Cài đặt › Kết nối AI (MCP): địa chỉ MCP, tạo / thu hồi token, nhật ký gọi. Token thuộc container (người dùng), không
 * thuộc nick Zalo. Token chỉ trả về MỘT lần lúc tạo; sau đó chỉ còn tên + đầu token.
 */
export function mcpTokenRoutes(o: {
  instanceDb: DatabaseSync;
  instanceId: string;
  mcpUrl: string;
  /** Nick đang dùng có ở chế độ Chỉ đọc không; null = chưa có nick */
  activeReadOnly: () => boolean | null;
  now?: () => Date;
}): Hono {
  const app = new Hono();
  const now = o.now ?? (() => new Date());

  app.get("/mcp/info", (c) =>
    c.json({ url: o.mcpUrl, readOnly: o.activeReadOnly(), lifetimesDays: [...TOKEN_LIFETIMES_DAYS] } satisfies McpInfoResponse),
  );
  app.get("/mcp/tokens", (c) => c.json({ tokens: listMcpTokens(o.instanceDb, now()).map(toItem) } satisfies McpTokensResponse));
  app.post("/mcp/tokens", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<McpCreateTokenRequest>;
    if (typeof body.name !== "string" || typeof body.days !== "number") return c.json({ error: "Cần tên và hạn dùng" }, 400);
    if (body.client !== undefined && body.client !== null && typeof body.client !== "string") return c.json({ error: "client phải là tên miền" }, 400);
    const r = createMcpToken(o.instanceDb, { instanceId: o.instanceId, name: body.name, days: body.days, now: now(), client: body.client ?? null });
    if (!r.ok) return c.json({ error: r.error }, 400);
    return c.json({ token: r.token, item: toItem(r.record) } satisfies McpCreateTokenResponse);
  });
  app.post("/mcp/tokens/:id/revoke", (c) => {
    const id = Number(c.req.param("id"));
    const revoked = Number.isSafeInteger(id) ? revokeMcpToken(o.instanceDb, id, now()) : null;
    if (!revoked) return c.json({ error: "Không có token này" }, 404);
    return c.json({ ok: true, name: revoked.name, client: revoked.client } satisfies McpRevokeTokenResponse);
  });
  app.get("/mcp/calls", (c) => c.json({ calls: listMcpCalls(o.instanceDb, 50) } satisfies McpCallsResponse));
  return app;
}
