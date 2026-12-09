import type { DatabaseSync } from "node:sqlite";
import { NOT_CONVERSATION_SQL } from "./unreplied-thread-queries.js";

/**
 * Tin chưa đọc trên dashboard, như số đỏ của Zalo. Chỉ lưu trong kho (`threads.last_read_at`), KHÔNG báo "đã xem" về Zalo:
 * người gửi không biết mình đọc trong kho; đọc trên điện thoại cũng không xóa số ở đây (Zalo không báo cho kho).
 *
 * Tin chưa đọc = tin của người khác, gửi SAU mốc đã đọc VÀ sau lần cuối mình nhắn trong hội thoại (mình trả lời, kể cả từ
 * điện thoại, là đã đọc). Không đếm thông báo nhóm / thẻ tin / thiệp (cùng bộ lọc với "chưa trả lời") và tin lấy về khi
 * đồng bộ lịch sử điện thoại hay chạy lại nhật ký - đó là tin cũ, không phải tin mới tới. So theo giờ gửi chứ không theo
 * thứ tự vào kho.
 */

/** Đếm tối đa chừng này: dashboard chỉ cần "5+" (danh sách) và "có / không" (tab) */
export const UNREAD_COUNT_CAP = 99;

const UNREAD_SQL = `SELECT COUNT(*) AS n FROM (
    SELECT 1 FROM messages m
    WHERE m.thread_id = :threadId AND m.thread_type = :threadType AND m.is_self = 0
      AND m.sent_at > :since
      AND m.source IN ('live', 'old_messages')
      AND m.msg_type NOT IN (${NOT_CONVERSATION_SQL})
      AND m.sent_at > COALESCE((
        SELECT s.sent_at FROM messages s
        WHERE s.thread_id = :threadId AND s.thread_type = :threadType AND s.is_self = 1 AND s.sent_at > :since
        ORDER BY s.sent_at DESC LIMIT 1), '')
    LIMIT ${UNREAD_COUNT_CAP})`;

function lastReadAt(db: DatabaseSync, threadId: string, threadType: string): string {
  const r = db.prepare("SELECT last_read_at FROM threads WHERE thread_id = ? AND thread_type = ?").get(threadId, threadType) as
    | { last_read_at: string | null }
    | undefined;
  return r?.last_read_at ?? "";
}

/** Số tin chưa đọc của một hội thoại (tối đa UNREAD_COUNT_CAP) */
export function threadUnreadCount(db: DatabaseSync, threadId: string, threadType: string): number {
  const since = lastReadAt(db, threadId, threadType);
  return Number((db.prepare(UNREAD_SQL).get({ threadId, threadType, since }) as { n: number }).n);
}

/** Số HỘI THOẠI có tin chưa đọc (như "(3) Zalo" trên tab Zalo Web). Chỉ xét hội thoại có tin mới hơn mốc đã đọc. */
export function unreadThreadCount(db: DatabaseSync): number {
  const candidates = db
    .prepare("SELECT thread_id, thread_type FROM threads WHERE last_message_at > COALESCE(last_read_at, '')")
    .all() as Array<{ thread_id: string; thread_type: string }>;
  return candidates.filter((t) => threadUnreadCount(db, t.thread_id, t.thread_type) > 0).length;
}

/**
 * Đánh dấu đã đọc tới tin mới nhất đang có (theo giờ gửi của Zalo, không theo giờ máy - lệch giờ máy không làm sót tin).
 * Mốc chỉ tiến, không lùi. Trả false nếu kho chưa có hội thoại này.
 */
export function markThreadRead(db: DatabaseSync, threadId: string, nowIso: string): boolean {
  const r = db
    .prepare(
      `UPDATE threads SET last_read_at = MAX(COALESCE(last_read_at, ''), COALESCE(
         (SELECT MAX(m.sent_at) FROM messages m WHERE m.thread_id = threads.thread_id AND m.thread_type = threads.thread_type),
         last_message_at, :now))
       WHERE thread_id = :threadId`,
    )
    .run({ threadId, now: nowIso });
  return Number(r.changes) > 0;
}
