import { useCallback, useEffect, useRef } from "react";
import { api } from "../dashboard-api-client";
import { setTabUnread } from "./browser-tab-indicator";
import { useArchiveLiveChanges } from "./use-archive-live-changes";

/**
 * Tin chưa đọc phía trang: đánh dấu đã đọc hội thoại đang mở khi tab đang hiện trên màn hình, và giữ số hội thoại chưa đọc
 * cho tên + icon tab. Danh sách hội thoại nghe sự kiện để bỏ số đỏ của hội thoại vừa đọc ngay, không chờ tải lại.
 */
const THREAD_READ = "zalo-mcp:thread-read";

export function onThreadRead(handler: (threadId: string) => void): () => void {
  const l = (e: Event) => handler((e as CustomEvent<string>).detail);
  window.addEventListener(THREAD_READ, l);
  return () => window.removeEventListener(THREAD_READ, l);
}

const tabVisible = () => document.visibilityState === "visible";

/**
 * Hội thoại đang mở: đánh dấu đã đọc lúc mở, khi có tin mới tới hội thoại này, và khi quay lại tab - chỉ khi tab đang hiện.
 * Tab đang ẩn thì để nguyên chưa đọc (số trên tab vẫn chạy).
 */
export function useMarkThreadReadWhileVisible(threadId: string): void {
  const busy = useRef(false);
  const again = useRef(false);
  const mark = useCallback(() => {
    if (!tabVisible()) return;
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    api
      .markThreadRead(threadId)
      .then((r) => {
        setTabUnread(r.unreadThreads);
        window.dispatchEvent(new CustomEvent(THREAD_READ, { detail: threadId }));
      })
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
