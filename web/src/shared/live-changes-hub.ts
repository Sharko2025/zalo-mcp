/**
 * Lõi của kênh tự cập nhật (SSE `/api/events`), tách khỏi React để test được. MỘT kết nối dùng chung cho cả trang, mở khi
 * có người nghe, đóng khi không còn ai. Máy chủ gửi `change` kèm các hội thoại vừa đổi.
 *
 * Tự nối lại: trình duyệt chỉ tự nối lại khi RỚT MẠNG; nếu máy chủ trả mã lỗi (vd 409 lúc chưa đăng nhập nick Zalo nào, 502
 * lúc container đang khởi động lại) thì EventSource đóng hẳn và không bao giờ thử lại - trang đứng im, tin mới không hiện.
 * Ở đây kết nối đóng hẳn thì tự mở lại sau 2 giây, giãn dần tới 30 giây; tab được mở lại thì nối ngay. Nối lại xong báo
 * "all" để mọi nơi tải bù những gì đã lỡ.
 */
export type LiveChange = string[] | "all";
export type LiveListener = (change: LiveChange) => void;

/** Phần của EventSource mà hub dùng (test thay bằng bản giả) */
export type EventSourceLike = {
  readyState: number;
  onerror: ((e: never) => void) | null;
  addEventListener: (type: string, handler: (e: { data?: string }) => void) => void;
  close: () => void;
};
const CLOSED = 2;

export const MAX_RECONNECT_DELAY_MS = 30_000;
/** Lần thử thứ n (từ 0): 2 giây, 4, 8, 16, rồi 30 giây */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(MAX_RECONNECT_DELAY_MS, 2000 * 2 ** attempt);
}

export function createLiveChangesHub(o: {
  open: (url: string) => EventSourceLike;
  setTimer: (f: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  url?: string;
}) {
  const listeners = new Set<LiveListener>();
  let source: EventSourceLike | null = null;
  let timer: unknown = null;
  let lostConnection = false;
  let attempt = 0;

  const emit = (change: LiveChange) => {
    for (const l of listeners) l(change);
  };

  function connect(): void {
    const s = o.open(o.url ?? "/api/events");
    source = s;
    s.addEventListener("change", (e) => {
      try {
        const ids = (JSON.parse(e.data ?? "") as { threadIds?: unknown }).threadIds;
        if (Array.isArray(ids)) emit(ids.filter((x): x is string => typeof x === "string"));
      } catch {
        // Gói lạ thì bỏ qua, lần báo sau vẫn đúng
      }
    });
    s.addEventListener("ready", () => {
      attempt = 0;
      if (!lostConnection) return;
      lostConnection = false;
      emit("all");
    });
    s.onerror = () => {
      lostConnection = true;
      // Rớt mạng: trình duyệt tự nối lại (readyState = CONNECTING). Máy chủ trả lỗi: đóng hẳn -> tự lo
      if (s.readyState !== CLOSED || source !== s) return;
      s.close();
      source = null;
      scheduleReconnect();
    };
  }

  function scheduleReconnect(): void {
    if (listeners.size === 0 || timer !== null) return;
    timer = o.setTimer(() => {
      timer = null;
      if (listeners.size > 0 && !source) connect();
    }, reconnectDelayMs(attempt++));
  }

  return {
    subscribe(l: LiveListener): () => void {
      listeners.add(l);
      if (!source && timer === null) connect();
      return () => {
        listeners.delete(l);
        if (listeners.size > 0) return;
        source?.close();
        source = null;
        if (timer !== null) o.clearTimer(timer);
        timer = null;
      };
    },
    /** Tab vừa được mở lại: đang chờ nối lại thì nối ngay, khỏi đợi hết thời gian chờ */
    reconnectNow(): void {
      if (source || listeners.size === 0) return;
      if (timer !== null) o.clearTimer(timer);
      timer = null;
      connect();
    },
  };
}
