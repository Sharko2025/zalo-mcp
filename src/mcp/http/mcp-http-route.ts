import type { DatabaseSync } from "node:sqlite";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono, type Context } from "hono";
import type { Logger } from "pino";
import type { ReadToolContext } from "../archive-read-tool-handlers.js";
import { createArchiveMcpServer } from "../create-archive-mcp-server.js";
import { IpFailureLimiter, PerKeyRateLimiter } from "./mcp-request-limiters.js";
import { recordMcpCall, verifyMcpToken, type McpCallOutcome, type McpVia } from "./mcp-token-store.js";

export type McpToolContext = ReadToolContext & { readonly readOnly: boolean; readonly outboxFilesDir?: string };

/**
 * MCP qua HTTP(S) cho Claude Code / Claude Desktop / Claude.ai / Gemini CLI / Antigravity: `POST /mcp` (Streamable HTTP,
 * không giữ phiên, trả JSON). Ngoài server nginx lo HTTPS. Không giới hạn IP; bảo vệ bằng token `Authorization: Bearer`:
 * - không có token (vd mở địa chỉ bằng trình duyệt): 401 kèm lời giải thích, KHÔNG tính là dò token;
 * - token sai: 401; IP sai liền MAX_FAILURES lần thì tạm chặn IP (429). Không biết IP thì không chặn theo IP (gộp chung mọi
 *   người vào một mục "không rõ" thì một kẻ dò làm khóa lây tất cả);
 * - mỗi token tối đa `callsPerMinute` lần mỗi phút (429);
 * - dùng nguyên bộ tool MCP của kho theo nick đang dùng; gửi được hay không theo nick (Chỉ đọc / Mở gửi tin).
 * - `/mcp-oauth`: như `/mcp` nhưng chỉ nhận token OAuth (gateway cấp sau trang đồng ý); `/mcp` chỉ nhận token thường.
 * Mỗi lần gọi ghi nhật ký (không ghi nội dung).
 */
const MAX_FAILURES = 3;
const FAILURE_WINDOW_MS = 10 * 60_000;

export function mcpHttpRoute(o: {
  instanceDb: DatabaseSync;
  instanceId: string;
  toolContext: McpToolContext;
  callsPerMinute: number;
  clientIp: (c: Context) => string | null;
  now?: () => Date;
  log?: Logger;
}): Hono {
  const app = new Hono();
  const now = o.now ?? (() => new Date());
  const failures = new IpFailureLimiter({ maxFailures: MAX_FAILURES, windowMs: FAILURE_WINDOW_MS, blockMs: FAILURE_WINDOW_MS });
  const rate = new PerKeyRateLimiter({ limit: o.callsPerMinute, windowMs: 60_000 });

  const handle = (via: McpVia) => async (c: Context) => {
    const at = now();
    const ip = o.clientIp(c);
    const { method, tool } = await describeRequest(c);
    const log = (outcome: McpCallOutcome, token: { id: number; name: string } | null = null) =>
      recordMcpCall(o.instanceDb, { at: at.toISOString(), tokenId: token?.id ?? null, tokenName: token?.name ?? null, method, tool, outcome, ip, via });

    const blocked = ip ? failures.blockedMs(ip, at.getTime()) : 0;
    if (blocked > 0) {
      log("blocked");
      return c.json({ error: `Sai token quá nhiều lần - thử lại sau ${Math.ceil(blocked / 60_000)} phút` }, 429);
    }
    const auth = c.req.header("authorization");
    if (!auth) {
      log("unauthorized");
      return c.json(
        { error: "Đây là địa chỉ MCP cho ứng dụng AI (Claude, Gemini...), cần token: Authorization: Bearer <token>. Tạo token ở Cài đặt › Kết nối AI (MCP)." },
        401,
        { "www-authenticate": 'Bearer realm="zalo-mcp"' },
      );
    }
    const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? "";
    const check = verifyMcpToken(o.instanceDb, token, o.instanceId, at, via);
    if (!check.ok) {
      // Dán nhầm địa chỉ không phải dò token: không tính vào số lần sai
      if (ip && check.reason !== "wrong_address") failures.recordFailure(ip, at.getTime());
      log("unauthorized");
      const error =
        check.reason === "wrong_address"
          ? via === "oauth"
            ? "Token này dùng ở địa chỉ /mcp, không dùng ở /mcp-oauth"
            : "Token OAuth chỉ dùng ở địa chỉ /mcp-oauth"
          : "Token MCP không hợp lệ, đã thu hồi hoặc hết hạn";
      return c.json({ error }, 401, { "www-authenticate": 'Bearer realm="zalo-mcp"' });
    }
    if (ip) failures.recordSuccess(ip);
    const who = { id: check.record.id, name: check.record.name };
    if (!rate.allow(check.record.id, at.getTime())) {
      log("rate_limited", who);
      return c.json({ error: "Gọi quá nhiều lần trong một phút - chậm lại" }, 429, { "retry-after": "60" });
    }

    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = createArchiveMcpServer(o.toolContext);
    try {
      await server.connect(transport);
      const res = await transport.handleRequest(c.req.raw);
      log(await outcomeOf(res), who);
      return res;
    } catch (err) {
      o.log?.error({ err }, "MCP qua HTTP lỗi");
      log("error", who);
      return c.json({ error: "Lỗi máy chủ MCP" }, 500);
    } finally {
      void server.close().catch(() => undefined);
    }
  };
  app.all("/mcp", handle("token"));
  app.all("/mcp-oauth", handle("oauth"));
  return app;
}

/** Phương thức JSON-RPC + tên tool (để ghi nhật ký), đọc từ bản sao thân yêu cầu */
async function describeRequest(c: Context): Promise<{ method: string; tool: string | null }> {
  if (c.req.method !== "POST") return { method: c.req.method, tool: null };
  const body = (await c.req.raw.clone().json().catch(() => null)) as unknown;
  const first = (Array.isArray(body) ? body[0] : body) as { method?: unknown; params?: { name?: unknown } } | null;
  const method = typeof first?.method === "string" ? first.method : "POST";
  const tool = method === "tools/call" && typeof first?.params?.name === "string" ? first.params.name : null;
  return { method, tool };
}

/** Kết quả tool báo lỗi (vd nick Chỉ đọc từ chối gửi) vẫn là HTTP 200: đọc bản sao để ghi đúng */
async function outcomeOf(res: Response): Promise<McpCallOutcome> {
  if (!res.ok) return "error";
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) return "ok";
  const body = (await res.clone().json().catch(() => null)) as { result?: { isError?: unknown }; error?: unknown } | null;
  return body?.error || body?.result?.isError === true ? "tool_error" : "ok";
}
