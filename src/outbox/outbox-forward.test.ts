import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { parseEnv } from "../config/env-schema.js";
import { createSilentLogger } from "../shared/logger.js";
import { sampleMessage } from "../storage/archive-store-test-helpers.js";
import { upsertMessage } from "../storage/message-write-store.js";
import { openArchiveDatabase } from "../storage/open-archive-database.js";
import { listThreadsPage } from "../storage/thread-list-queries.js";
import { replaceFriendDirectory } from "../storage/thread-directory-store.js";
import { getOutboxItem, listOutbox } from "../storage/outbox-store.js";
import { enqueueForward, MAX_FORWARD_ITEMS, MAX_FORWARD_TARGETS } from "./enqueue-forward-request.js";
import { OutboxSender } from "./outbox-sender-loop.js";
import { forwardedMsgId } from "./outbox-zalo-message-content.js";

const env = parseEnv({});
const NOW = new Date("2026-11-09T03:00:00.000Z");
const live = { source: "live" as const, receivedAt: NOW.toISOString() };
const LINK = { action: "recommened.link", title: "xem bài này https://help.example.vn/kb/x", href: "https://help.example.vn/kb/x" };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zam-forward-"));
const dirs = { mediaRoot: path.join(dataDir, "media"), dataDir };
fs.mkdirSync(dirs.mediaRoot, { recursive: true });
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

/** u-lan (bạn bè): tin chữ, tin chữ dài { title }, tin link, ảnh, tin đã thu hồi; nhóm g-1; u-la (người lạ) */
function setup() {
  const db = openArchiveDatabase(":memory:");
  const add = (msgId: string, o: Parameters<typeof sampleMessage>[0]) => upsertMessage(db, sampleMessage({ msgId, ...o }), live);
  add("1", { text: "Nhắc cả nhóm nộp báo cáo tuần", rawJson: JSON.stringify({ content: "Nhắc cả nhóm nộp báo cáo tuần" }) });
  add("2", { text: "Thông báo dài", rawJson: JSON.stringify({ content: { title: "Thông báo dài\nnhiều dòng" } }) });
  add("3", { msgType: "chat.recommended", text: LINK.title, rawJson: JSON.stringify({ content: LINK }) });
  add("4", { msgType: "chat.photo", text: "", rawJson: "{}" });
  add("5", { text: "đã thu hồi", rawJson: "{}" });
  db.prepare("UPDATE messages SET recalled_at = ? WHERE msg_id = '5'").run(NOW.toISOString());
  add("6", { threadId: "g-1", threadType: "group", senderId: "u-x", text: "chào nhóm" });
  add("7", { threadId: "u-la", senderId: "u-la", text: "người lạ" });
  replaceFriendDirectory(db, [{ threadId: "u-lan", name: "Lan" }]);
  const idOf = (msgId: string) => (db.prepare("SELECT id FROM messages WHERE msg_id = ?").get(msgId) as { id: number }).id;
  return { db, ctx: { db, env, readOnly: false, now: () => NOW }, idOf };
}

const fwd = (s: ReturnType<typeof setup>, msgId: string, threadIds: string[], note?: string) =>
  enqueueForward(s.ctx, { messageIds: [s.idOf(msgId)], threadIds, note, createdBy: "dashboard", dirs });
const fwdMany = (s: ReturnType<typeof setup>, msgIds: string[], threadIds: string[], note?: string) =>
  enqueueForward(s.ctx, { messageIds: msgIds.map(s.idOf), threadIds, note, createdBy: "dashboard", dirs });

/** Thêm một tin ảnh đã tải về kho; `album` = [mã album, vị trí] */
function addPhoto(s: ReturnType<typeof setup>, msgId: string, o: { caption?: string; album?: [string, number]; sentAt?: string; type?: string; status?: string } = {}) {
  const params = o.album ? JSON.stringify({ is_group_layout: 1, group_layout_id: o.album[0], id_in_group: o.album[1], total_item_in_group: 3 }) : "";
  const caption = o.caption ?? "";
  upsertMessage(
    s.db,
    sampleMessage({ msgId, msgType: o.type ?? "chat.photo", text: caption, rawJson: JSON.stringify({ content: { title: caption, params } }), ...(o.sentAt ? { sentAt: o.sentAt } : {}) }),
    live,
  );
  fs.writeFileSync(path.join(dirs.mediaRoot, `${msgId}.jpg`), `anh-${msgId}`);
  s.db
    .prepare("INSERT INTO attachments (msg_id, kind, remote_url, status, local_path, created_at) VALUES (?, 'photo', ?, ?, ?, ?)")
    .run(msgId, `https://x.zdn.vn/${msgId}.jpg`, o.status ?? "done", `${msgId}.jpg`, NOW.toISOString());
}

describe("chuyển tiếp (Chia sẻ) một tin tới nhiều hội thoại", () => {
  it("mỗi nơi một mục hàng đợi cùng mã nhóm, lời nhắn đi ngay sau tin chuyển tiếp; bạn bè, nhóm, người lạ đều được", () => {
    const s = setup();
    const r = fwd(s, "1", ["u-lan", "g-1", "u-la", "u-lan"], "  nhờ mọi người xem  ");
    assert.equal(r.ok, true);
    const items = listOutbox(s.db, { limit: 20 }).reverse();
    assert.deepEqual(
      items.map((i) => [i.threadId, i.text, i.forwardOf, i.status, i.mode]),
      [
        ["u-lan", "Nhắc cả nhóm nộp báo cáo tuần", s.idOf("1"), "approved", "single"],
        ["u-lan", "nhờ mọi người xem", null, "approved", "single"],
        ["g-1", "Nhắc cả nhóm nộp báo cáo tuần", s.idOf("1"), "approved", "single"],
        ["g-1", "nhờ mọi người xem", null, "approved", "single"],
        ["u-la", "Nhắc cả nhóm nộp báo cáo tuần", s.idOf("1"), "approved", "single"],
        ["u-la", "nhờ mọi người xem", null, "approved", "single"],
      ],
    );
    assert.equal(new Set(items.map((i) => i.batchId)).size, 1);
    assert.equal(items[2]!.threadType, "group");
  });

  it("tin chữ dài lấy đúng chữ gốc; tin link chuyển tiếp chữ của tin (chứa link); không lời nhắn thì chỉ một mục mỗi nơi", () => {
    const s = setup();
    fwd(s, "2", ["g-1"]);
    fwd(s, "3", ["g-1"]);
    assert.deepEqual(
      listOutbox(s.db, { limit: 5 }).map((i) => i.text),
      [LINK.title, "Thông báo dài\nnhiều dòng"],
    );
  });

  it("từ chối và không tạo mục nào: ảnh chưa có trong kho, tin đã thu hồi, quá 100 nơi, hội thoại lạ, chưa chọn ai, nick Chỉ đọc", () => {
    const s = setup();
    const err = (r: ReturnType<typeof fwd>) => (r.ok ? "" : r.error);
    assert.match(err(fwd(s, "4", ["u-lan"])), /chưa có file trong kho/);
    assert.match(err(fwd(s, "5", ["u-lan"])), /thu hồi/);
    const many = Array.from({ length: MAX_FORWARD_TARGETS + 1 }, (_, i) => `u-${i}`);
    assert.match(err(fwd(s, "1", many)), /tối đa 100/);
    assert.match(err(fwd(s, "1", ["u-lan", "u-khong-co"])), /Không thấy hội thoại thread_id=u-khong-co/);
    assert.match(err(fwd(s, "1", [])), /Chưa chọn/);
    const ro = enqueueForward({ ...s.ctx, readOnly: true }, { messageIds: [s.idOf("1")], threadIds: ["u-lan"], createdBy: "dashboard", dirs });
    assert.match(err(ro), /Chỉ đọc/);
    assert.equal(listOutbox(s.db, { limit: 5 }).length, 0);
  });

  it("chọn nhiều tin: mỗi nơi các tin theo thứ tự thời gian (không theo thứ tự chọn), lời nhắn đi cuối; bỏ qua ảnh chưa có trong kho và tin thu hồi", () => {
    const s = setup();
    // Tin "1" gửi sau tin "3": đổi giờ để thứ tự thời gian khác thứ tự id
    s.db.prepare("UPDATE messages SET sent_at = '2026-11-09T05:00:00.000Z' WHERE msg_id = '1'").run();
    s.db.prepare("UPDATE messages SET sent_at = '2026-11-09T04:00:00.000Z' WHERE msg_id = '3'").run();
    const r = fwdMany(s, ["1", "4", "3", "5", "1"], ["u-lan", "g-1"], "xem nhé");
    assert.equal(r.ok, true);
    assert.deepEqual(r.ok && { messages: r.messages, skipped: r.skipped, n: r.ids.length }, { messages: 2, skipped: 2, n: 6 });
    assert.deepEqual(
      listOutbox(s.db, { limit: 20 }).reverse().map((i) => [i.threadId, i.forwardOf ?? i.text]),
      [
        ["u-lan", s.idOf("3")],
        ["u-lan", s.idOf("1")],
        ["u-lan", "xem nhé"],
        ["g-1", s.idOf("3")],
        ["g-1", s.idOf("1")],
        ["g-1", "xem nhé"],
      ],
    );
  });

  it("chọn nhiều tin: không tin nào chuyển được thì từ chối; vượt 300 tin (số tin x số nơi) thì từ chối, không tạo mục nào", () => {
    const s = setup();
    const err = (r: ReturnType<typeof fwdMany>) => (r.ok ? "" : r.error);
    assert.match(err(fwdMany(s, ["4", "5"], ["u-lan"])), /Không tin nào trong 2 tin/);
    assert.match(err(enqueueForward(s.ctx, { messageIds: [], threadIds: ["u-lan"], createdBy: "dashboard", dirs })), /Chưa chọn tin/);
    assert.match(err(enqueueForward(s.ctx, { messageIds: [999999], threadIds: ["u-lan"], createdBy: "dashboard", dirs })), /Không thấy tin #999999/);
    // 3 tin x 100 nơi = 300: vừa đủ; thêm 1 nơi là quá
    const targets = Array.from({ length: MAX_FORWARD_TARGETS }, (_, i) => `u-${i}`);
    for (const t of targets) upsertMessage(s.db, sampleMessage({ msgId: `x-${t}`, threadId: t, senderId: t, text: "hi" }), live);
    assert.equal(MAX_FORWARD_ITEMS, 300);
    const four = Array.from({ length: 4 }, (_, i) => `n-${i}`);
    for (const m of four) upsertMessage(s.db, sampleMessage({ msgId: m, text: `tin ${m}` }), live);
    assert.match(err(fwdMany(s, four, targets)), /4 tin x 100 nơi = 400 tin, quá mức 300/);
    assert.equal(listOutbox(s.db, { limit: 5 }).length, 0);
    const ok = fwdMany(s, four.slice(0, 3), targets);
    assert.equal(ok.ok && ok.ids.length, 300);
  });

  it("daemon: tin chuyển tiếp đi bằng API chuyển tiếp, lời nhắn bằng tin chữ thường; cả hai không giả đang soạn", async () => {
    const s = setup();
    fwd(s, "1", ["g-1"], "xem nhé");
    const calls: string[] = [];
    let clock = NOW;
    const sender = new OutboxSender({
      db: s.db,
      env,
      log: createSilentLogger(),
      sendText: async (threadId, _t, text) => {
        calls.push(`gửi ${threadId}: ${text}`);
        return { msgId: "901" };
      },
      forwardText: async (threadId, _t, text) => {
        calls.push(`chuyển tiếp ${threadId}: ${text}`);
        return { msgId: "900" };
      },
      sendTyping: async (threadId) => void calls.push(`đang soạn ${threadId}`),
      sleep: async () => {},
      isListenerConnected: () => true,
      isReadOnly: () => false,
      now: () => clock,
      random: () => 0,
    });
    await sender.tick();
    clock = new Date(clock.getTime() + 10_000);
    await sender.tick();
    // Lời nhắn do người dùng tự gõ trên dashboard: đi ngay, không giả "đang soạn"
    assert.deepEqual(calls, ["chuyển tiếp g-1: Nhắc cả nhóm nộp báo cáo tuần", "gửi g-1: xem nhé"]);
    assert.deepEqual([getOutboxItem(s.db, 1)!.sentMsgId, getOutboxItem(s.db, 2)!.sentMsgId], ["900", "901"]);
  });

  it("ảnh: mục mang file ảnh trong kho + chú thích, nhớ tin gốc; mỗi nơi một mục; ảnh chưa tải xong, video thì từ chối", () => {
    const s = setup();
    addPhoto(s, "20", { caption: "hợp đồng" });
    const r = fwd(s, "20", ["u-lan", "g-1"], "xem nhé");
    assert.deepEqual(r.ok && { messages: r.messages, skipped: r.skipped }, { messages: 1, skipped: 0 });
    assert.deepEqual(
      listOutbox(s.db, { limit: 9 }).reverse().map((i) => [i.threadId, i.text, i.forwardOf, i.files.map((f) => [f.path, f.kind])]),
      ["u-lan", "g-1"].flatMap((t) => [
        [t, "hợp đồng", s.idOf("20"), [[path.join(dirs.mediaRoot, "20.jpg"), "image"]]],
        [t, "xem nhé", null, []],
      ]),
    );
    addPhoto(s, "21", { status: "pending" });
    addPhoto(s, "22", { type: "chat.video.msg" });
    const err = (x: ReturnType<typeof fwd>) => (x.ok ? "" : x.error);
    assert.match(err(fwd(s, "21", ["u-lan"])), /chưa có file trong kho/);
    assert.match(err(fwd(s, "22", ["u-lan"])), /tin chữ, link và ảnh/);
  });

  it("album: gộp một mục theo vị trí trong album, giữ chỗ giữa các tin khác; quá 10 ảnh thì tách mục", () => {
    const s = setup();
    const at = (m: number) => `2026-11-09T06:${String(m).padStart(2, "0")}:00.000Z`;
    s.db.prepare("UPDATE messages SET sent_at = ? WHERE msg_id = '1'").run(at(0));
    s.db.prepare("UPDATE messages SET sent_at = ? WHERE msg_id = '2'").run(at(30));
    addPhoto(s, "31", { album: ["a1", 1], sentAt: at(1) });
    addPhoto(s, "30", { album: ["a1", 0], sentAt: at(2) });
    addPhoto(s, "32", { album: ["a1", 2], sentAt: at(3) });
    const r = fwdMany(s, ["2", "30", "31", "32", "1"], ["g-1"]);
    assert.deepEqual(r.ok && { messages: r.messages, skipped: r.skipped, n: r.ids.length }, { messages: 5, skipped: 0, n: 3 });
    assert.deepEqual(
      listOutbox(s.db, { limit: 9 }).reverse().map((i) => [i.forwardOf, i.files.map((f) => path.basename(f.path))]),
      [
        [s.idOf("1"), []],
        [s.idOf("30"), ["30.jpg", "31.jpg", "32.jpg"]],
        [s.idOf("2"), []],
      ],
    );

    const big = setup();
    const ids = Array.from({ length: 12 }, (_, i) => `4${String(i).padStart(2, "0")}`);
    ids.forEach((id, i) => addPhoto(big, id, { album: ["a2", i] }));
    assert.equal(fwdMany(big, ids, ["g-1"]).ok, true);
    assert.deepEqual(listOutbox(big.db, { limit: 9 }).reverse().map((i) => i.files.length), [10, 2]);
  });

  it("daemon: ảnh chuyển tiếp đi đường gửi file, không qua API chuyển tiếp chữ", async () => {
    const s = setup();
    addPhoto(s, "20", { caption: "hợp đồng" });
    fwd(s, "20", ["g-1"]);
    const calls: string[] = [];
    const sender = new OutboxSender({
      db: s.db,
      env,
      log: createSilentLogger(),
      sendText: async () => (calls.push("chữ"), { msgId: "1" }),
      forwardText: async () => (calls.push("chuyển tiếp"), { msgId: "2" }),
      sendFiles: async (item) => (calls.push(`file ${item.files.length} + ${item.text}`), { msgId: "903" }),
      isListenerConnected: () => true,
      isReadOnly: () => false,
      now: () => NOW,
      random: () => 0,
    });
    await sender.tick();
    assert.deepEqual(calls, ["file 1 + hợp đồng"]);
    assert.equal(getOutboxItem(s.db, 1)!.sentMsgId, "903");
  });

  it("đọc kết quả API chuyển tiếp: Zalo báo lỗi trong `fail` thì ném lỗi; thành công lấy mã tin", () => {
    assert.deepEqual(forwardedMsgId({ success: [{ clientId: "1", msgId: "8470" }], fail: [] }), { msgId: "8470" });
    assert.throws(() => forwardedMsgId({ success: [], fail: [{ clientId: "1", error_code: "114" }] }), /mã lỗi 114/);
    assert.deepEqual(forwardedMsgId({ success: [], fail: [] }), { msgId: null });
  });

  it("danh sách hội thoại lọc được chỉ nhóm / chỉ bạn bè (tab của hộp Chia sẻ)", () => {
    const s = setup();
    const ids = (kind: "group" | "friend") => listThreadsPage(s.db, { limit: 10, offset: 0, kind }).threads.map((t) => t.threadId);
    assert.deepEqual(ids("group"), ["g-1"]);
    assert.deepEqual(ids("friend"), ["u-lan"]);
  });
});
