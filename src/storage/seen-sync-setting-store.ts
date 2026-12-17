import type { DatabaseSync } from "node:sqlite";
import { dropSeenRequests } from "./seen-sync-store.js";
import { getMeta, setMeta } from "./thread-directory-store.js";

/**
 * Nút "Đồng bộ đã đọc sang điện thoại" của từng nick (lưu trong `meta`, BẬT mặc định từ 17/12/2026,
 * người dùng chốt sau khi thử thật: Zalo đang tắt "Hiển thị trạng thái Đã xem" thì người gửi không thấy gì). Tắt thì đọc trên
 * web rồi điện thoại vẫn còn số chưa đọc. Kèm lần cuối daemon xem nick này đang bật hay tắt cài đặt đó trong Zalo. Kho chỉ ĐỌC cài đặt đó của Zalo,
 * không bao giờ sửa.
 */
const ENABLED = "seen_sync_enabled";
const CHECK_REQUESTED = "zalo_seen_status_requested_at";
const STATUS = "zalo_seen_status";

/** `shown`: Zalo đang cho người khác thấy "Đã xem"; null = hỏi Zalo mà không biết được */
export type ZaloSeenStatus = { shown: boolean | null; checkedAt: string };

/** Chưa chọn gì thì là bật; chỉ người dùng tự tắt mới là tắt */
export const isSeenSyncEnabled = (db: DatabaseSync): boolean => getMeta(db, ENABLED) !== "0";

/** Bật / tắt. Bỏ yêu cầu đang chờ: những gì đọc trước lúc bật thì không báo */
export function setSeenSyncEnabled(db: DatabaseSync, enabled: boolean): void {
  dropSeenRequests(db);
  setMeta(db, ENABLED, enabled ? "1" : "0");
}

/** Dashboard nhờ daemon hỏi Zalo cài đặt "Đã xem" hiện tại */
export function requestZaloSeenStatus(db: DatabaseSync, nowIso: string): void {
  setMeta(db, CHECK_REQUESTED, nowIso);
}

export const isZaloSeenStatusRequested = (db: DatabaseSync): boolean => !!getMeta(db, CHECK_REQUESTED);

export function saveZaloSeenStatus(db: DatabaseSync, status: ZaloSeenStatus): void {
  setMeta(db, STATUS, JSON.stringify(status));
  setMeta(db, CHECK_REQUESTED, "");
}

export function readZaloSeenStatus(db: DatabaseSync): ZaloSeenStatus | null {
  try {
    const v = JSON.parse(getMeta(db, STATUS) ?? "null") as ZaloSeenStatus | null;
    return v && typeof v.checkedAt === "string" ? v : null;
  } catch {
    return null;
  }
}
