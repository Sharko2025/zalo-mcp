import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "pino";
import { ThreadType, type API } from "zca-js";
import {
  dropSeenRequests,
  finishSeenRequest,
  messagesToReportSeen,
  nextSeenRequest,
  type SeenMessage,
  type SeenRequest,
} from "../storage/seen-sync-store.js";
import { isSeenSyncEnabled, isZaloSeenStatusRequested, saveZaloSeenStatus } from "../storage/seen-sync-setting-store.js";
import { getKillSwitch } from "../storage/send-control-store.js";

/**
 * Báo "đã xem" về Zalo cho hội thoại vừa đọc trên dashboard, để số chưa đọc trên điện thoại mất theo. Chạy trừ khi nick
 * tắt "Đồng bộ đã đọc sang điện thoại" (bật mặc định; Zalo đang hiện "Đã xem" thì người gửi thấy như khi đọc trên Zalo). Mỗi giây tối đa một hội thoại, để "Đánh dấu tất cả đã đọc" không dồn dập vào nick chính.
 * Nick Chỉ đọc hoặc đã tắt thì bỏ yêu cầu; khóa khẩn cấp hay listener đang rớt thì để chờ. Zalo báo lỗi
 * thì bỏ yêu cầu đó, không thử lại ngay (lần đọc sau báo luôn phần còn thiếu) và không bật khóa khẩn cấp: không phải gửi tin.
 * Vòng này cũng đọc (chỉ đọc) cài đặt "Hiển thị trạng thái Đã xem" của Zalo khi dashboard nhờ, để cảnh báo người dùng.
 */
const INTERVAL_MS = 1_000;
/** zca-js không đặt timeout cho request: lệnh treo thì bỏ, không treo cả vòng */
const CALL_TIMEOUT_MS = 20_000;

export type ReportSeenFn = (req: SeenRequest, messages: SeenMessage[]) => Promise<void>;
/** Zalo đang cho người khác thấy "Đã xem" không; null = Zalo không trả lời rõ */
export type ReadSeenStatusFn = () => Promise<boolean | null>;
export type SeenSyncDeps = {
  db: DatabaseSync;
  log: Logger;
  isReadOnly: () => boolean;
  isListenerConnected: () => boolean;
};

export class SeenSync {
  private running = false;

  constructor(private readonly d: SeenSyncDeps & { report: ReportSeenFn; readStatus: ReadSeenStatusFn }) {}

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const { db, log } = this.d;
      await this.checkStatus();
      const req = nextSeenRequest(db);
      if (!req) return;
      if (!isSeenSyncEnabled(db) || this.d.isReadOnly()) return dropSeenRequests(db);
      if (getKillSwitch(db).killed || !this.d.isListenerConnected()) return;
      const messages = messagesToReportSeen(db, req);
      if (messages.length === 0) return finishSeenRequest(db, req, null);
      try {
        await this.d.report(req, messages);
        finishSeenRequest(db, req, messages[0]!.sentAt);
        log.info({ threadId: req.threadId, messages: messages.length }, "Đã báo đã xem về Zalo");
      } catch (err) {
        finishSeenRequest(db, req, null);
        log.warn({ threadId: req.threadId, err }, "Zalo không nhận báo đã xem");
      }
    } finally {
      this.running = false;
    }
  }

  private async checkStatus(): Promise<void> {
    const { db, log } = this.d;
    if (!isZaloSeenStatusRequested(db) || !this.d.isListenerConnected()) return;
    const shown = await this.d.readStatus().catch((err: unknown) => {
      log.warn({ err }, "Không đọc được cài đặt Đã xem của Zalo");
      return null;
    });
    saveZaloSeenStatus(db, { shown, checkedAt: new Date().toISOString() });
  }
}

/** Tham số `sendSeenEvent` của zca-js: 1-1 thì người gửi là hội thoại, tới mình; nhóm thì tới nhóm */
export function toSeenParams(req: SeenRequest, messages: SeenMessage[], ownId: string) {
  const group = req.threadType === "group";
  return messages.map((m) => ({
    msgId: m.msgId,
    cliMsgId: m.cliMsgId,
    uidFrom: group ? m.senderId : req.threadId,
    idTo: group ? req.threadId : ownId,
    msgType: m.msgType,
    st: m.st,
    at: m.at,
    cmd: m.cmd,
    ts: m.ts,
  }));
}

/** `display_seen_status` của Zalo: 1 = hiện, 0 = ẩn; giá trị lạ thì coi như không biết (dashboard sẽ cảnh báo) */
export function seenShownOf(settings: unknown): boolean | null {
  const v = (settings as { display_seen_status?: unknown } | null | undefined)?.display_seen_status;
  return v === 1 || v === true ? true : v === 0 || v === false ? false : null;
}

function withTimeout<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Zalo không trả lời")), CALL_TIMEOUT_MS);
  });
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}

export function startSeenSyncLoop(d: SeenSyncDeps & { api: API }): () => void {
  const log = d.log.child({ part: "seen" });
  const sync = new SeenSync({
    ...d,
    log,
    report: async (req, messages) => {
      const type = req.threadType === "group" ? ThreadType.Group : ThreadType.User;
      await withTimeout(d.api.sendSeenEvent(toSeenParams(req, messages, d.api.getOwnId()), type));
    },
    readStatus: async () => seenShownOf(await withTimeout(d.api.getSettings())),
  });
  const timer = setInterval(() => void sync.tick().catch((err: unknown) => log.error({ err }, "Vòng báo đã xem gặp lỗi")), INTERVAL_MS);
  return () => clearInterval(timer);
}
