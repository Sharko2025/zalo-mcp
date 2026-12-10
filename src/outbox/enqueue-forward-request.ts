import { randomUUID } from "node:crypto";
import { linkPreviewOf } from "../archive/zalo-link-preview.js";
import { inTransaction } from "../shared/db-transaction.js";
import { containsUnsafeControlChars } from "../shared/terminal-safe-text.js";
import { findThread, type ThreadSummary } from "../storage/message-read-queries.js";
import { enqueueOutboxItem, type OutboxCreator } from "../storage/outbox-store.js";
import { MAX_TEXT_LENGTH, READ_ONLY_ERROR, type EnqueueContext, type EnqueueResult } from "./enqueue-outbox-request.js";

/**
 * Chuyển tiếp (Chia sẻ) một hay nhiều tin tới nhiều hội thoại, như hộp "Chia sẻ" của Zalo: tối đa 100 nơi mỗi lần, bạn bè
 * lẫn nhóm (người dùng chốt 09/11/2026), kèm lời nhắn tùy chọn. Mỗi tin ở mỗi nơi nhận là MỘT mục riêng trong hàng đợi
 * (cùng mã nhóm `batch_id`), daemon gửi lần lượt theo nhịp tin lẻ, qua kill switch như mọi tin. Ở mỗi nơi: các tin đi
 * theo thứ tự thời gian trong hội thoại gốc, lời nhắn (tin chữ thường) đi cuối.
 * Chỉ chuyển tiếp được tin chữ và link: zca-js `forwardMessage` chỉ gửi chữ (ảnh / file cần tải lên lại - chưa làm).
 * Chọn nhiều tin (10/12/2026): tin không chuyển được (ảnh, file, đã thu hồi, không còn trong kho) bị bỏ qua và đếm vào
 * `skipped`; không tin nào chuyển được thì từ chối. Tổng số tin (số tin x số nơi) tối đa MAX_FORWARD_ITEMS.
 */
export const MAX_FORWARD_TARGETS = 100;
/** Tổng số tin chuyển tiếp một lần (số tin x số nơi, chưa kể lời nhắn): nhịp tin lẻ 3 giây thì khoảng 15 phút */
export const MAX_FORWARD_ITEMS = 300;
const NOT_FORWARDABLE = "Kho chỉ chuyển tiếp được tin chữ và link (chưa chuyển tiếp được ảnh, video, file, sticker).";

type SourceRow = { id: number; msg_type: string; text: string | null; recalled_at: string | null; raw_json: string | null; sent_at: string };

function contentOf(raw: string | null): unknown {
  try {
    return raw ? (JSON.parse(raw) as { content?: unknown }).content : undefined;
  } catch {
    return undefined;
  }
}

/** Chữ sẽ chuyển tiếp: tin chữ thì đúng chữ gốc (tin dài Zalo lưu dạng { title }); tin link thì chữ của tin (chứa link) */
export function forwardableText(row: Pick<SourceRow, "msg_type" | "text" | "raw_json">): string | null {
  const content = contentOf(row.raw_json);
  if (row.msg_type === "webchat") {
    const title = content && typeof content === "object" ? (content as Record<string, unknown>).title : null;
    const text = typeof content === "string" ? content : typeof title === "string" ? title : (row.text ?? "");
    return text.trim() ? text : null;
  }
  if (row.msg_type === "chat.recommended") return linkPreviewOf(content)?.text ?? null;
  return null;
}

export type ForwardRequest = { messageIds: number[]; threadIds: string[]; note?: string; createdBy: OutboxCreator };
export type ForwardEnqueueResult = (EnqueueResult & { ok: false }) | (EnqueueResult & { ok: true; messages: number; skipped: number });

export function enqueueForward(ctx: EnqueueContext, req: ForwardRequest): ForwardEnqueueResult {
  if (ctx.readOnly) return { ok: false, error: READ_ONLY_ERROR };
  const messageIds = [...new Set(req.messageIds)];
  if (messageIds.length === 0) return { ok: false, error: "Chưa chọn tin nào để chuyển tiếp." };
  if (messageIds.length > MAX_FORWARD_ITEMS) return { ok: false, error: `Mỗi lần chuyển tiếp tối đa ${MAX_FORWARD_ITEMS} tin.` };
  const rows = ctx.db
    .prepare(`SELECT id, msg_type, text, recalled_at, raw_json, sent_at FROM messages WHERE id IN (${messageIds.map(() => "?").join(",")})`)
    .all(...messageIds) as SourceRow[];
  // Theo thứ tự thời gian trong hội thoại gốc, như Zalo
  rows.sort((a, b) => (a.sent_at < b.sent_at ? -1 : a.sent_at > b.sent_at ? 1 : a.id - b.id));
  const sources = rows.flatMap((r) => {
    const text = r.recalled_at ? null : forwardableText(r);
    return text ? [{ id: r.id, text }] : [];
  });
  if (sources.length === 0) {
    if (messageIds.length > 1) return { ok: false, error: `Không tin nào trong ${messageIds.length} tin đã chọn chuyển tiếp được. ${NOT_FORWARDABLE}` };
    const only = rows[0];
    if (!only) return { ok: false, error: `Không thấy tin #${messageIds[0]} trong kho.` };
    if (only.recalled_at) return { ok: false, error: "Tin đã bị thu hồi - không chuyển tiếp được." };
    return { ok: false, error: NOT_FORWARDABLE };
  }

  const threadIds = [...new Set(req.threadIds)];
  if (threadIds.length === 0) return { ok: false, error: "Chưa chọn hội thoại nào." };
  if (threadIds.length > MAX_FORWARD_TARGETS) return { ok: false, error: `Mỗi lần chuyển tiếp tối đa ${MAX_FORWARD_TARGETS} hội thoại.` };
  const total = sources.length * threadIds.length;
  if (total > MAX_FORWARD_ITEMS) {
    return {
      ok: false,
      error: `${sources.length} tin x ${threadIds.length} nơi = ${total} tin, quá mức ${MAX_FORWARD_ITEMS} tin mỗi lần. Bớt tin hoặc bớt nơi nhận.`,
    };
  }
  const note = req.note?.trim() ?? "";
  if (note.length > MAX_TEXT_LENGTH) return { ok: false, error: `Lời nhắn dài ${note.length} ký tự, tối đa ${MAX_TEXT_LENGTH}.` };
  if (containsUnsafeControlChars(note)) return { ok: false, error: "Lời nhắn chứa ký tự điều khiển - không được phép." };

  const targets: ThreadSummary[] = [];
  for (const id of threadIds) {
    const thread = findThread(ctx.db, id);
    if (!thread) return { ok: false, error: `Không thấy hội thoại thread_id=${id} trong kho. Không tạo tin nào.` };
    targets.push(thread);
  }

  const batchId = randomUUID();
  const common = { mode: "single" as const, notBefore: null, batchId, createdBy: req.createdBy, note: null, status: "approved" as const };
  // Mỗi nơi: các tin chuyển tiếp theo thứ tự rồi tới lời nhắn (id tăng dần nên vòng gửi đi đúng thứ tự này)
  const ids = inTransaction(ctx.db, () =>
    targets.flatMap((t) => {
      const target = { threadId: t.threadId, threadType: t.threadType };
      const forwarded = sources.map((src) => enqueueOutboxItem(ctx.db, { ...target, ...common, text: src.text, forwardOf: src.id }));
      return note ? [...forwarded, enqueueOutboxItem(ctx.db, { ...target, ...common, text: note })] : forwarded;
    }),
  );
  return { ok: true, ids, batchId, notBefore: null, warnings: [], messages: sources.length, skipped: messageIds.length - sources.length };
}
