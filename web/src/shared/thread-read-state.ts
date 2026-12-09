import { useCallback, useEffect, useRef } from "react";
import { api } from "../dashboard-api-client";
import { setTabUnread } from "./browser-tab-indicator";
import type { ReadStateChange } from "./read-state-change";
import { useArchiveLiveChanges } from "./use-archive-live-changes";

/**
 * Tin chưa đọc phía trang: đánh dấu đã đọc hội thoại đang mở khi tab đang hiện trên màn hình, và giữ số hội thoại chưa đọc
 * cho tên + icon tab. Danh sách hội thoại nghe sự kiện để bỏ số đỏ của hội thoại vừa đọc ngay, không chờ tải lại.
 */
const READ_STATE = "zalo-mcp:read-state";

export function onReadStateChange(handler: (c: ReadStateChange) => void): () => void {
  const l = (e: Event) => handler((e as CustomEvent<ReadStateChange>).detail);
  window.addEventListener(READ_STATE, l);
  return () => window.removeEventListener(READ_STATE, l);
}

function announce(c: ReadStateChange, unreadThreads: number): void {
  setTabUnread(unreadThreads);
  window.dispatchEvent(new CustomEvent(READ_STATE, { detail: c }));
}

/** Menu ⋯ / chuột phải: đánh dấu đã đọc hoặc chưa đọc (chấm đỏ không số) */
export async function setThreadReadState(threadId: string, kind: "read" | "unread"): Promise<void> {
  const r = kind === "read" ? await api.markThreadRead(threadId) : await api.markThreadUnread(threadId);
  announce({ kind, threadId }, r.unreadThreads);
}

/** "Đánh dấu tất cả đã đọc": trả số hội thoại vừa đánh dấu */
export async function markAllThreadsRead(): Promise<number> {
  const r = await api.markAllThreadsRead();
  announce({ kind: "all-read" }, r.unreadThreads);
  return r.marked;
}

const tabVisible = () => document.visibilityState === "visible";

/**
 * Hội thoại đang mở: đánh dấu đã đọc lúc mở, khi có tin mới tới hội thoại này, và khi quay lại tab - chỉ khi tab đang hiện.
 * Tab đang ẩn thì để nguyên chưa đọc (số trên tab vẫn chạy). Vừa tự đánh dấu CHƯA đọc chính hội thoại đang mở thì thôi tự
 * đánh dấu đã đọc cho tới khi đổi sang hội thoại khác rồi quay lại (khung tin dựng lại) - không thì chấm đỏ mất ngay.
 */
export function useMarkThreadReadWhileVisible(threadId: string): void {
  const busy = useRef(false);
  const again = useRef(false);
  const keptUnread = useRef(false);
  useEffect(
    () =>
      onReadStateChange((c) => {
        if (c.kind === "unread" && c.threadId === threadId) keptUnread.current = true;
        else if (c.kind !== "unread" && (c.kind === "all-read" || c.threadId === threadId)) keptUnread.current = false;
      }),
    [threadId],
  );
  const mark = useCallback(() => {
    if (!tabVisible() || keptUnread.current) return;
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    api
      .markThreadRead(threadId)
      .then((r) => announce({ kind: "read", threadId }, r.unreadThreads))
      .catch(() => undefined)
      .finally(() => {
        busy.current = false;
        if (again.current) {
          again.current = false;
          mark();
        }
      });
  }, [threadId]);

  useEffect(() => {
    mark();
    const onVisible = () => tabVisible() && mark();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [mark]);

  useArchiveLiveChanges((change) => {
    if (change === "all" || change.includes(threadId)) mark();
  });
}

const LIVE_DEBOUNCE_MS = 700;

/** Dashboard shell: hỏi số hội thoại chưa đọc lúc vào, khi đổi nick và mỗi khi kho có tin mới (SSE) */
export function useUnreadTabCount(accountId: string | null): void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const refresh = useCallback(() => {
    const my = ++seq.current;
    api
      .unread()
      .then((r) => my === seq.current && setTabUnread(r.unreadThreads))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (accountId) refresh();
    else setTabUnread(0);
  }, [accountId, refresh]);

  useArchiveLiveChanges(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(refresh, LIVE_DEBOUNCE_MS);
  });
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
}
