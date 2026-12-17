import { Hono } from "hono";
import { resolveDataDir } from "../../config/account-paths.js";
import { enqueueForward } from "../../outbox/enqueue-forward-request.js";
import type { ForwardRequestBody, ForwardResult } from "../dashboard-api-contract.js";
import type { DashboardContext } from "../dashboard-context.js";

const isPositiveInt = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v > 0;

/**
 * POST /messages/forward - hộp "Chia sẻ" trên dashboard: chuyển tiếp một hay nhiều tin (Chọn nhiều tin nhắn) tới tối đa
 * 100 hội thoại, kèm lời nhắn tùy chọn. Chỉ GHI vào hàng đợi; daemon gửi lần lượt. Nick Chỉ đọc thì từ chối.
 */
export function messageForwardRoute(ctx: DashboardContext): Hono {
  const app = new Hono();
  app.post("/messages/forward", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Partial<ForwardRequestBody> | null;
    if (!Array.isArray(body?.messageIds) || !body.messageIds.every(isPositiveInt)) {
      return c.json({ error: "messageIds phải là danh sách số tin trong kho" }, 400);
    }
    if (!Array.isArray(body.threadIds) || !body.threadIds.every((t) => typeof t === "string" && t.length > 0 && t.length <= 64)) {
      return c.json({ error: "threadIds phải là danh sách mã hội thoại" }, 400);
    }
    if (body.note !== undefined && typeof body.note !== "string") return c.json({ error: "note phải là chữ" }, 400);
    const r = enqueueForward(
      { db: ctx.db, env: ctx.env, readOnly: ctx.readOnly() },
      {
        messageIds: body.messageIds,
        threadIds: body.threadIds,
        note: body.note,
        createdBy: "dashboard",
        dirs: { mediaRoot: ctx.paths.mediaDir, dataDir: resolveDataDir(ctx.env) },
      },
    );
    if (!r.ok) return c.json({ error: r.error }, 400);
    return c.json({ ids: r.ids, batchId: r.batchId!, messages: r.messages, skipped: r.skipped } satisfies ForwardResult);
  });
  return app;
}
