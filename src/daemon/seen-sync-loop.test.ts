import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { createSilentLogger } from "../shared/logger.js";
import { sampleMessage } from "../storage/archive-store-test-helpers.js";
import { upsertMessage } from "../storage/message-write-store.js";
import { openArchiveDatabase } from "../storage/open-archive-database.js";
import { MAX_SEEN_MESSAGES, nextSeenRequest, type SeenMessage, type SeenRequest } from "../storage/seen-sync-store.js";
import { readZaloSeenStatus, requestZaloSeenStatus, setSeenSyncEnabled } from "../storage/seen-sync-setting-store.js";
import { setKillSwitch } from "../storage/send-control-store.js";
import { markAllThreadsRead, markThreadRead } from "../storage/thread-read-state-store.js";
import { SeenSync, seenShownOf, toSeenParams } from "./start-seen-sync-loop.js";

const t = (min: number) => new Date(Date.UTC(2026, 11, 17, 1, min)).toISOString();
const put = (db: DatabaseSync, id: number, o: Parameters<typeof sampleMessage>[0] = {}) =>
  upsertMessage(
    db,
    sampleMessage({ msgId: String(id), cliMsgId: String(9000 + id), sentAt: t(id), rawJson: JSON.stringify({ st: 3, at: 5, cmd: 501, ts: `17${id}` }), ...o }),
    { source: "live", receivedAt: t(id) },
  );

function setup(o: { enabled?: boolean } = {}) {
  const db = openArchiveDatabase(":memory:");
  // Không truyền = chưa chọn gì trong Cài đặt = bật mặc định
  if (o.enabled !== undefined) setSeenSyncEnabled(db, o.enabled);
  const state = { readOnly: false, connected: true, fail: false, status: 0 as unknown, during: null as (() => void) | null };
  const calls: Array<{ req: SeenRequest; messages: SeenMessage[] }> = [];
  const sync = new SeenSync({
    db,
    log: createSilentLogger(),
    isReadOnly: () => state.readOnly,
    isListenerConnected: () => state.connected,
    report: async (req, messages) => {
      state.during?.();
      if (state.fail) throw new Error("mã lỗi 114");
      calls.push({ req, messages });
    },
    readStatus: async () => {
      if (state.fail) throw new Error("mã lỗi 114");
      return seenShownOf({ display_seen_status: state.status });
    },
  });
  const ids = () => calls.map((c) => [c.req.threadId, c.messages.map((m) => m.msgId)]);
  return { db, state, calls, sync, ids };
}

describe("đọc trên dashboard thì báo đã xem về Zalo", () => {
  it("báo tin của người khác đã đọc mà chưa báo; không có tin mới thì không gọi Zalo lần nữa", async () => {
    const s = setup();
    put(s.db, 1);
    put(s.db, 2, { isSelf: true, senderId: "me" });
    put(s.db, 3);
    await s.sync.tick();
    assert.equal(s.calls.length, 0, "chưa đọc thì không báo");

    markThreadRead(s.db, "u-lan", t(50));
    await s.sync.tick();
    markThreadRead(s.db, "u-lan", t(51));
    await s.sync.tick();
    assert.deepEqual(s.ids(), [["u-lan", ["3", "1"]]]);
    assert.equal(nextSeenRequest(s.db), null);

    put(s.db, 4);
    markThreadRead(s.db, "u-lan", t(52));
    await s.sync.tick();
    assert.deepEqual(s.ids()[1], ["u-lan", ["4"]]);
  });

  it("bỏ tin không có mã Zalo thật và thông báo nhóm; tối đa 50 tin mới nhất mỗi lần", async () => {
    const s = setup();
    put(s.db, 1, { msgId: "mb_1600000000101" });
    put(s.db, 2, { cliMsgId: null });
    put(s.db, 3, { msgType: "group_event" });
    markThreadRead(s.db, "u-lan", t(50));
    await s.sync.tick();
    assert.equal(s.calls.length, 0);
    assert.equal(nextSeenRequest(s.db), null);

    for (let i = 1; i <= MAX_SEEN_MESSAGES + 5; i++) put(s.db, 100 + i, { threadId: "u-b", senderId: "u-b" });
    markThreadRead(s.db, "u-b", t(50));
    await s.sync.tick();
    assert.equal(s.calls[0]!.messages.length, MAX_SEEN_MESSAGES);
    assert.equal(s.calls[0]!.messages[0]!.msgId, String(100 + MAX_SEEN_MESSAGES + 5));
  });

  it("tất cả đã đọc: mỗi lượt một hội thoại", async () => {
    const s = setup();
    put(s.db, 1, { threadId: "u-a", senderId: "u-a" });
    put(s.db, 2, { threadId: "g-1", threadType: "group", senderId: "u-x" });
    markAllThreadsRead(s.db, t(50));
    await s.sync.tick();
    assert.equal(s.calls.length, 1);
    await s.sync.tick();
    assert.deepEqual(s.ids().sort(), [["g-1", ["2"]], ["u-a", ["1"]]]);
  });

  it("nick Chỉ đọc / đã tắt: không báo, bật lại không báo dồn tin đã đọc trước đó", async () => {
    const s = setup();
    put(s.db, 1);
    markThreadRead(s.db, "u-lan", t(50));
    s.state.readOnly = true;
    await s.sync.tick();
    s.state.readOnly = false;
    await s.sync.tick();
    assert.equal(s.calls.length, 0);

    const off = setup({ enabled: false });
    put(off.db, 1);
    markThreadRead(off.db, "u-lan", t(50));
    await off.sync.tick();
    assert.equal(off.calls.length, 0);
    assert.equal(nextSeenRequest(off.db), null);
    markThreadRead(off.db, "u-lan", t(51));
    setSeenSyncEnabled(off.db, true);
    await off.sync.tick();
    assert.equal(off.calls.length, 0);
  });

  it("khóa khẩn cấp / listener rớt: để chờ, hết thì báo", async () => {
    const s = setup();
    put(s.db, 1);
    markThreadRead(s.db, "u-lan", t(50));
    s.state.connected = false;
    await s.sync.tick();
    s.state.connected = true;
    setKillSwitch(s.db, true, "thử");
    await s.sync.tick();
    assert.equal(s.calls.length, 0);
    setKillSwitch(s.db, false, null);
    await s.sync.tick();
    assert.equal(s.calls.length, 1);
  });

  it("Zalo báo lỗi: không thử lại ngay, lần đọc sau báo lại; đọc lần nữa trong lúc đang báo thì yêu cầu mới còn chờ", async () => {
    const s = setup();
    put(s.db, 1);
    markThreadRead(s.db, "u-lan", t(50));
    s.state.fail = true;
    await s.sync.tick();
    assert.equal(nextSeenRequest(s.db), null);
    s.state.fail = false;
    markThreadRead(s.db, "u-lan", t(51));
    s.state.during = () => {
      put(s.db, 2);
      markThreadRead(s.db, "u-lan", t(52));
      s.state.during = null;
    };
    await s.sync.tick();
    await s.sync.tick();
    assert.deepEqual(s.ids(), [["u-lan", ["1"]], ["u-lan", ["2"]]]);
  });

  it("cài đặt Đã xem của Zalo: chỉ hỏi khi dashboard nhờ, kể cả đã tắt / Chỉ đọc; Zalo lỗi hay giá trị lạ là không biết", async () => {
    const s = setup({ enabled: false });
    await s.sync.tick();
    assert.equal(readZaloSeenStatus(s.db), null);
    const ask = async () => {
      requestZaloSeenStatus(s.db, t(50));
      await s.sync.tick();
      return readZaloSeenStatus(s.db)?.shown;
    };
    s.state.readOnly = true;
    assert.equal(await ask(), false);
    s.state.status = 1;
    assert.equal(await ask(), true);
    s.state.status = 7;
    assert.equal(await ask(), null);
    s.state.fail = true;
    assert.equal(await ask(), null);
  });

  it("tham số cho zca-js: 1-1 từ người kia tới mình, nhóm từ người gửi tới nhóm", () => {
    const req = { requestedAt: "", readUpTo: "", sentUpTo: "" };
    const m: SeenMessage = { msgId: "1", cliMsgId: "9001", senderId: "u-x", msgType: "webchat", sentAt: t(1), st: 3, at: 5, cmd: 501, ts: "171" };
    const user = toSeenParams({ ...req, threadId: "u-x", threadType: "user" }, [m], "me")[0]!;
    assert.deepEqual([user.uidFrom, user.idTo, user.ts], ["u-x", "me", "171"]);
    const group = toSeenParams({ ...req, threadId: "g-1", threadType: "group" }, [m], "me")[0]!;
    assert.deepEqual([group.uidFrom, group.idTo], ["u-x", "g-1"]);
  });
});
