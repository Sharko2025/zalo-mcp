import { Hono } from "hono";
import { storageSummaryState } from "../../archive/archive-storage-summary.js";
import { startOfLocalDayDaysAgoUtc, startOfTodayUtc } from "../../shared/local-date-range.js";
import { listenerGaps, recentConnectionEvents } from "../../storage/connection-event-store.js";
import { annotateGapsWithBackfill } from "../../storage/listener-gap-backfill.js";
import { HEARTBEAT_STALE_MS } from "../../storage/daemon-liveness.js";
import { findThread, listThreadsPage, readThread } from "../../storage/message-read-queries.js";
import { readThreadAfter, readThreadAround } from "../../storage/message-window-queries.js";
import { archiveTotals, countBy, dailyMessageCounts, topThreadsSince } from "../../storage/overview-stats-queries.js";
import { groupMosaicIfNoAvatar, lastMessagePreview } from "../../storage/thread-list-extras.js";
import { storedMediaTotals } from "../../storage/storage-browse-queries.js";
import { setThreadPinned } from "../../storage/thread-pin-store.js";
import { markAllThreadsRead, markThreadRead, markThreadUnread, threadReadState, unreadThreadCount } from "../../storage/thread-read-state-store.js";
import { getMeta } from "../../storage/thread-directory-store.js";
import type { MarkAllReadResponse, OverviewResponse, ThreadListResponse, ThreadMessagesResponse, UnreadSummaryResponse } from "../dashboard-api-contract.js";
import type { DashboardContext } from "../dashboard-context.js";
import { toArchivedMessage } from "../dashboard-dto-mappers.js";

const clampInt = (raw: string | undefined, def: number, min: number, max: number) => {
  const n = Number(raw);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};

/** `ids=1,2,3`: danh sách id hội thoại (chỉ số, tối đa 200); không có tham số thì undefined (không lọc) */
const threadIdsParam = (raw: string | undefined): string[] | undefined =>
  raw === undefined ? undefined : raw.split(",").map((s) => s.trim()).filter((s) => /^\d{1,25}$/.test(s)).slice(0, 200);

/** Xem kho: tổng quan, hội thoại, tin (tìm kiếm: message-search-routes.ts, file media: media-file-route.ts) */
export function archiveBrowseRoutes(ctx: DashboardContext): Hono {
  const app = new Hono();
  const { db, env } = ctx;
  const tz = env.ARCHIVE_TIMEZONE;
  const groupAvatarParts = (type: string, id: string, avatarUrl: string | null) => groupMosaicIfNoAvatar(db, type, id, avatarUrl);

  app.get("/overview", (c) => {
    const days = clampInt(c.req.query("days"), 30, 1, 365);
    const now = new Date();
    const { totals } = archiveTotals(db, startOfTodayUtc(tz, now));
    const media = countBy(db, "attachments", "status");
    // Cùng phép đếm + bản đo ổ với Cài đặt > Quản lý dữ liệu (trước cộng thẳng dung lượng từng tin: file dùng chung bị cộng lặp)
    const stored = storedMediaTotals(db);
    const body: OverviewResponse = {
      totals,
      bySource: countBy(db, "messages", "source"),
      media,
      mediaBytes: stored.bytes,
      storage: { downloadedFiles: stored.files, failedFiles: media.failed ?? 0, disk: storageSummaryState(db, ctx.paths).summary },
      outbox: countBy(db, "outbox", "status"),
      daily: dailyMessageCounts(db, tz, days, now),
      // Cùng cửa sổ với biểu đồ ngày: từ 00:00 của ngày đầu tiên theo giờ kho
      topThreads: topThreadsSince(db, startOfLocalDayDaysAgoUtc(tz, days - 1, now), 10),
      // Mỗi khoảng kèm Zalo đã gửi bù đủ chưa + số tin kho có trong khoảng
      gaps: annotateGapsWithBackfill(
        db,
        listenerGaps(db, new Date(now.getTime() - 7 * 86_400_000).toISOString(), {
          lastHeartbeatAt: getMeta(db, "listener_heartbeat_at"),
          nowIso: now.toISOString(),
          staleAfterMs: HEARTBEAT_STALE_MS,
        }),
      ),
      // Dư ra để còn đủ dòng sau khi dashboard bỏ "Đăng nhập" (mỗi lần khởi động lại ghi 3 sự kiện)
      recentEvents: recentConnectionEvents(db, 40),
    };
    return c.json(body);
  });

  app.get("/threads", (c) => {
    const page = listThreadsPage(db, {
      query: c.req.query("query"),
      limit: clampInt(c.req.query("limit"), 50, 1, 200),
      offset: clampInt(c.req.query("offset"), 0, 0, 1_000_000),
      pinnedFirst: true,
      // Tab Nhóm / Bạn bè của hộp Chia sẻ
      kind: c.req.query("kind") === "group" ? "group" : c.req.query("kind") === "friend" ? "friend" : undefined,
      // Chế độ trình chiếu: chỉ các hội thoại được chọn (id cách nhau dấu phẩy, tối đa 200)
      ids: threadIdsParam(c.req.query("ids")),
    });
    const threads = page.threads.map((t) => ({
      ...t,
      lastMessage: lastMessagePreview(db, t.threadId, t.threadType) as ThreadListResponse["threads"][number]["lastMessage"],
      ...groupAvatarParts(t.threadType, t.threadId, t.avatarUrl),
      ...threadReadState(db, t.threadId, t.threadType),
    }));
    return c.json({ threads, total: page.total } satisfies ThreadListResponse);
  });

  // Tên + icon tab trình duyệt: số hội thoại có tin chưa đọc
  app.get("/unread", (c) => c.json({ unreadThreads: unreadThreadCount(db) } satisfies UnreadSummaryResponse));

  app.get("/threads/:threadId/messages", (c) => {
    const thread = findThread(db, c.req.param("threadId"));
    if (!thread) return c.json({ error: "Không có hội thoại này" }, 404);
    const id = (name: string) => clampInt(c.req.query(name), 0, 0, Number.MAX_SAFE_INTEGER);
    const ref = { threadId: thread.threadId, threadType: thread.threadType, limit: clampInt(c.req.query("limit"), 50, 1, 200) };
    // Nhảy tới một tin (kết quả tìm kiếm): một trang quanh tin đó; cuộn xuống: các tin mới hơn
    const messages = id("aroundId")
      ? readThreadAround(db, { ...ref, messageId: id("aroundId") })
      : id("afterId")
        ? readThreadAfter(db, { ...ref, afterId: id("afterId") })
        : readThread(db, { ...ref, beforeId: id("beforeId") || undefined });
    if (!messages) return c.json({ error: "Tin này không thuộc hội thoại" }, 404);
    const parts = groupAvatarParts(thread.threadType, thread.threadId, thread.avatarUrl);
    // Đầu khung chat ghi "Nhóm · N thành viên" cho mọi nhóm, kể cả nhóm có ảnh riêng
    const memberCount =
      parts.memberCount ??
      (thread.threadType === "group"
        ? ((db.prepare("SELECT member_count FROM threads WHERE thread_id = ? AND thread_type = 'group'").get(thread.threadId) as
            | { member_count: number | null }
            | undefined)?.member_count ?? null)
        : null);
    return c.json({
      thread: { ...thread, ...parts, memberCount },
      messages: messages.map(toArchivedMessage),
    } satisfies ThreadMessagesResponse);
  });

  app.post("/threads/:threadId/pin", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { pinned?: unknown } | null;
    if (typeof body?.pinned !== "boolean") return c.json({ error: "pinned phải là true/false" }, 400);
    if (!setThreadPinned(db, c.req.param("threadId"), body.pinned, new Date().toISOString())) {
      return c.json({ error: "Không có hội thoại này" }, 404);
    }
    return c.json({ pinned: body.pinned });
  });

  // Đã đọc / chưa đọc: route chỉ ghi vào kho - nick Chỉ đọc vẫn dùng được. Đã đọc (mở hội thoại lúc tab đang hiện, hoặc
  // menu ⋯) thì daemon báo "đã xem" về Zalo nếu nick bật đồng bộ đã đọc; chưa đọc: menu ⋯ / chuột phải (chấm đỏ không số)
  for (const [action, mark] of [
    ["read", markThreadRead],
    ["unread", markThreadUnread],
  ] as const) {
    app.post(`/threads/:threadId/${action}`, (c) => {
      if (!mark(db, c.req.param("threadId"), new Date().toISOString())) return c.json({ error: "Không có hội thoại này" }, 404);
      return c.json({ unreadThreads: unreadThreadCount(db) } satisfies UnreadSummaryResponse);
    });
  }
  app.post("/threads/read-all", (c) => {
    const marked = markAllThreadsRead(db, new Date().toISOString());
    return c.json({ marked, unreadThreads: unreadThreadCount(db) } satisfies MarkAllReadResponse);
  });

  return app;
}
