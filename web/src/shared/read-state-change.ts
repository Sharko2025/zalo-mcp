/** Đổi trạng thái đọc vừa làm ở trang này: danh sách hội thoại áp ngay, không chờ tải lại */
export type ReadStateChange = { kind: "read" | "unread"; threadId: string } | { kind: "all-read" };

type Row = { threadId: string; unreadCount: number; markedUnread: boolean };

export function applyReadStateChange<T extends Row>(rows: T[], c: ReadStateChange): T[] {
  return rows.map((r) => {
    if (c.kind === "all-read" || (c.kind === "read" && r.threadId === c.threadId)) {
      return r.unreadCount > 0 || r.markedUnread ? { ...r, unreadCount: 0, markedUnread: false } : r;
    }
    if (c.kind === "unread" && r.threadId === c.threadId && !r.markedUnread) return { ...r, markedUnread: true };
    return r;
  });
}
