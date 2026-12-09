import { useEffect, useRef } from "react";
import { createLiveChangesHub, type LiveChange, type LiveListener } from "./live-changes-hub";

/**
 * Dashboard tự cập nhật: MỘT kết nối Server-Sent Events (`/api/events`) dùng chung cho cả trang (lõi ở live-changes-hub.ts,
 * kể cả tự nối lại khi máy chủ trả lỗi). Máy chủ gửi `change` kèm các hội thoại vừa có tin / cảm xúc / file mới; nối lại
 * xong báo "all" để mọi nơi tải bù những gì lỡ trong lúc mất kết nối.
 */
export type { LiveChange };

const hub = createLiveChangesHub({
  open: (url) => new EventSource(url),
  setTimer: (f, ms) => window.setTimeout(f, ms),
  clearTimer: (t) => window.clearTimeout(t as number),
});

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") hub.reconnectNow();
  });
}

/** Gọi `onChange` mỗi khi kho đổi; luôn dùng bản `onChange` mới nhất (không cần useCallback) */
export function useArchiveLiveChanges(onChange: LiveListener): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => hub.subscribe((c) => latest.current(c)), []);
}
