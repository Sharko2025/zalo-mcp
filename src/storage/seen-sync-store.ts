import type { DatabaseSync } from "node:sqlite";
import type { ThreadKind } from "../archive/archived-message-types.js";

/**
 * Yêu cầu báo "đã xem" về Zalo. Dashboard đánh dấu đã đọc thì ghi `threads.seen_requested_at`; daemon (nơi duy nhất gọi
 * Zalo) lấy từng hội thoại ra báo. Mỗi hội thoại tối đa một yêu cầu chờ, yêu cầu sau gộp vào yêu cầu trước.
 */
export type SeenRequest = { threadId: string; threadType: ThreadKind; requestedAt: string; readUpTo: string; sentUpTo: string };

/** Một tin để báo đã xem: mã tin + các trường trạng thái Zalo gửi kèm tin (lấy lại từ dữ liệu gốc) */
export type SeenMessage = {
  msgId: string;
  cliMsgId: string;
  senderId: string;
  msgType: string;
  sentAt: string;
  st: number;
  at: number;
  cmd: number;
  ts: string;
};

/** Zalo nhận tối đa 50 tin mỗi lần báo (MAX_MESSAGES_PER_SEND của zca-js) */
export const MAX_SEEN_MESSAGES = 50;

export function nextSeenRequest(db: DatabaseSync): SeenRequest | null {
  const r = db
    .prepare(
      `SELECT thread_id, thread_type, seen_requested_at, last_read_at, seen_sent_at FROM threads
       WHERE seen_requested_at IS NOT NULL ORDER BY seen_requested_at LIMIT 1`,
    )
    .get() as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    threadId: String(r.thread_id),
    threadType: r.thread_type as ThreadKind,
    requestedAt: String(r.seen_requested_at),
    readUpTo: (r.last_read_at as string | null) ?? "",
    sentUpTo: (r.seen_sent_at as string | null) ?? "",
  };
}

/**
 * Tin của người khác mình đã đọc mà chưa báo, mới nhất trước, tối đa MAX_SEEN_MESSAGES. Chỉ tin có mã Zalo thật (tin lấy từ
 * điện thoại có mã "mb_..." thì Zalo không nhận); không tính thông báo nhóm.
 */
export function messagesToReportSeen(db: DatabaseSync, req: SeenRequest): SeenMessage[] {
  const rows = db
    .prepare(
      `SELECT msg_id, cli_msg_id, sender_id, msg_type, sent_at, raw_json FROM messages
       WHERE thread_id = ? AND thread_type = ? AND is_self = 0 AND sent_at > ? AND sent_at <= ?
         AND msg_id NOT GLOB '*[^0-9]*' AND cli_msg_id <> '' AND cli_msg_id NOT GLOB '*[^0-9]*'
         AND msg_type <> 'group_event'
       ORDER BY sent_at DESC, id DESC LIMIT ${MAX_SEEN_MESSAGES}`,
    )
    .all(req.threadId, req.threadType, req.sentUpTo, req.readUpTo) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const raw = parseRaw(r.raw_json);
    const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return {
      msgId: String(r.msg_id),
      cliMsgId: String(r.cli_msg_id),
      senderId: String(r.sender_id),
      msgType: String(r.msg_type),
      sentAt: String(r.sent_at),
      st: num(raw.st),
      at: num(raw.at),
      cmd: num(raw.cmd),
      ts: String(raw.ts ?? Date.parse(String(r.sent_at))),
    };
  });
}

function parseRaw(v: unknown): Record<string, unknown> {
  try {
    const o = JSON.parse(String(v)) as unknown;
    return o && typeof o === "object" ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Xong một yêu cầu. `sentUpTo` = giờ gửi của tin mới nhất vừa báo (null: không báo gì, mốc giữ nguyên). Dashboard đánh dấu
 * đã đọc lần nữa trong lúc đang báo thì yêu cầu mới vẫn còn chờ.
 */
export function finishSeenRequest(db: DatabaseSync, req: SeenRequest, sentUpTo: string | null): void {
  if (sentUpTo !== null) {
    db.prepare("UPDATE threads SET seen_sent_at = MAX(COALESCE(seen_sent_at, ''), ?) WHERE thread_id = ? AND thread_type = ?").run(
      sentUpTo,
      req.threadId,
      req.threadType,
    );
  }
  db.prepare("UPDATE threads SET seen_requested_at = NULL WHERE thread_id = ? AND thread_type = ? AND seen_requested_at = ?").run(
    req.threadId,
    req.threadType,
    req.requestedAt,
  );
}

/** Bỏ mọi yêu cầu đang chờ (nick Chỉ đọc, hoặc tắt tính năng): bật lại sau không báo dồn những gì đã đọc lúc đó */
export function dropSeenRequests(db: DatabaseSync): void {
  db.prepare("UPDATE threads SET seen_requested_at = NULL WHERE seen_requested_at IS NOT NULL").run();
}
