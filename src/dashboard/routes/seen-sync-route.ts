import { Hono } from "hono";
import {
  isSeenSyncEnabled,
  isZaloSeenStatusRequested,
  readZaloSeenStatus,
  requestZaloSeenStatus,
  setSeenSyncEnabled,
} from "../../storage/seen-sync-setting-store.js";
import type { SeenSyncResponse } from "../dashboard-api-contract.js";
import type { DashboardContext } from "../dashboard-context.js";

/**
 * Cài đặt > Đồng bộ: nút "Đồng bộ đã đọc sang điện thoại" của nick đang dùng, kèm trạng thái "Đã xem" trong Zalo. Route chỉ
 * ghi vào kho; daemon báo đã xem và hỏi cài đặt Zalo (web tự hỏi lại tới khi có kết quả).
 */
export function seenSyncRoute(ctx: DashboardContext): Hono {
  const app = new Hono();
  const { db } = ctx;
  const response = (): SeenSyncResponse => ({
    enabled: isSeenSyncEnabled(db),
    zaloShowsSeen: readZaloSeenStatus(db)?.shown ?? null,
    checking: isZaloSeenStatusRequested(db),
  });

  app.get("/seen-sync", (c) => c.json(response()));

  app.put("/seen-sync", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== "boolean") return c.json({ error: "enabled phải là true/false" }, 400);
    setSeenSyncEnabled(db, body.enabled);
    return c.json(response());
  });

  app.post("/seen-sync/check", (c) => {
    requestZaloSeenStatus(db, new Date().toISOString());
    return c.json(response());
  });
  return app;
}
