import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { MessageSource } from "../archive/archived-message-types.js";
import { ARCHIVE_MIGRATIONS } from "./archive-schema-migrations.js";
import { sampleMessage } from "./archive-store-test-helpers.js";
import { upsertMessage } from "./message-write-store.js";
import { openArchiveDatabase } from "./open-archive-database.js";
import {
  markAllThreadsRead,
  markThreadRead,
  markThreadUnread,
  threadReadState,
  threadUnreadCount,
  unreadThreadCount,
  UNREAD_COUNT_CAP,
} from "./thread-read-state-store.js";

let n = 0;
const put = (
  db: DatabaseSync,
  o: { thread?: string; type?: "user" | "group"; self?: boolean; at: string; msgType?: string; source?: MessageSource },
) => {
  n += 1;
  const thread = o.thread ?? "u-lan";
  upsertMessage(
    db,
    sampleMessage({
      msgId: `m${n}`,
      threadId: thread,
      threadType: o.type ?? "user",
      senderId: o.self ? "me" : thread,
      isSelf: o.self ?? false,
      msgType: o.msgType ?? "webchat",
      sentAt: o.at,
    }),
    { source: o.source ?? "live", receivedAt: o.at },
  );
};
const t = (min: number) => new Date(Date.UTC(2026, 11, 9, 1, min)).toISOString();

describe("tin chưa đọc trên dashboard", () => {
  it("hội thoại mới: đếm tin người khác; mở ra (đánh dấu đã đọc) thì về 0; tin mới sau đó đếm lại", () => {
    const db = openArchiveDatabase(":memory:");
    put(db, { at: t(1) });
    put(db, { at: t(2) });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 2);
    assert.equal(unreadThreadCount(db), 1);

    assert.equal(markThreadRead(db, "u-lan", t(59)), true);
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 0);
    assert.equal(unreadThreadCount(db), 0);

    put(db, { at: t(3) });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 1);
    assert.equal(markThreadRead(db, "khong-co", t(59)), false);
  });

  it("mình trả lời (kể cả từ điện thoại) là đã đọc các tin trước đó", () => {
    const db = openArchiveDatabase(":memory:");
    put(db, { at: t(1) });
    put(db, { at: t(2) });
    put(db, { self: true, at: t(3) });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 0);
    put(db, { at: t(4) });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 1);
  });

  it("không đếm thông báo nhóm, và tin cũ lấy về khi đồng bộ điện thoại / chạy lại nhật ký", () => {
    const db = openArchiveDatabase(":memory:");
    put(db, { thread: "g-1", type: "group", at: t(1), msgType: "group_event" });
    put(db, { thread: "g-1", type: "group", at: t(2), source: "mobile_sync" });
    put(db, { thread: "g-1", type: "group", at: t(3), source: "journal_replay" });
    assert.equal(threadUnreadCount(db, "g-1", "group"), 0);
    // Tin Zalo gửi bù lúc máy tắt vẫn là tin mới
    put(db, { thread: "g-1", type: "group", at: t(4), source: "old_messages" });
    assert.equal(threadUnreadCount(db, "g-1", "group"), 1);
  });

  it("tin cũ (giờ gửi trước mốc đã đọc) tới muộn không bật số; mốc đã đọc không lùi", () => {
    const db = openArchiveDatabase(":memory:");
    put(db, { at: t(10) });
    markThreadRead(db, "u-lan", t(59));
    put(db, { at: t(5), source: "old_messages" });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 0);
    markThreadRead(db, "u-lan", t(59));
    put(db, { at: t(8) });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 0);
  });

  it(`đếm tối đa ${UNREAD_COUNT_CAP}; số hội thoại chưa đọc đếm từng hội thoại một lần`, () => {
    const db = openArchiveDatabase(":memory:");
    for (let i = 0; i < UNREAD_COUNT_CAP + 5; i += 1) put(db, { at: new Date(Date.UTC(2026, 11, 9, 2, 0, i)).toISOString() });
    put(db, { thread: "u-binh", at: t(1) });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), UNREAD_COUNT_CAP);
    assert.equal(unreadThreadCount(db), 2);
  });
});

describe("tự đánh dấu chưa đọc / đã đọc / tất cả đã đọc", () => {
  it("đánh dấu chưa đọc: chấm đỏ không số, tính vào số hội thoại chưa đọc; đánh dấu đã đọc thì mất", () => {
    const db = openArchiveDatabase(":memory:");
    put(db, { at: t(1) });
    markThreadRead(db, "u-lan", t(59));
    assert.deepEqual(threadReadState(db, "u-lan", "user"), { unreadCount: 0, markedUnread: false });

    assert.equal(markThreadUnread(db, "u-lan", t(10)), true);
    assert.deepEqual(threadReadState(db, "u-lan", "user"), { unreadCount: 0, markedUnread: true });
    assert.equal(unreadThreadCount(db), 1);

    markThreadRead(db, "u-lan", t(59));
    assert.deepEqual(threadReadState(db, "u-lan", "user"), { unreadCount: 0, markedUnread: false });
    assert.equal(unreadThreadCount(db), 0);
    assert.equal(markThreadUnread(db, "khong-co", t(10)), false);
  });

  it("mình nhắn trong hội thoại SAU lúc đánh dấu thì chấm mất; tin mới tới vẫn đếm số như thường", () => {
    const db = openArchiveDatabase(":memory:");
    put(db, { self: true, at: t(1) });
    markThreadUnread(db, "u-lan", t(5));
    assert.equal(threadReadState(db, "u-lan", "user").markedUnread, true, "tin của mình TRƯỚC lúc đánh dấu không tính");
    put(db, { at: t(6) });
    assert.deepEqual(threadReadState(db, "u-lan", "user"), { unreadCount: 1, markedUnread: true });
    put(db, { self: true, at: t(7) });
    assert.deepEqual(threadReadState(db, "u-lan", "user"), { unreadCount: 0, markedUnread: false });
  });

  it("tất cả đã đọc: xóa cả số lẫn chấm ở mọi hội thoại, trả số hội thoại vừa đánh dấu", () => {
    const db = openArchiveDatabase(":memory:");
    put(db, { thread: "u-a", at: t(1) });
    put(db, { thread: "u-b", at: t(2) });
    put(db, { thread: "u-c", at: t(3) });
    markThreadRead(db, "u-c", t(59));
    markThreadUnread(db, "u-c", t(59));
    put(db, { thread: "u-d", self: true, at: t(4) });
    assert.equal(unreadThreadCount(db), 3);
    assert.equal(markAllThreadsRead(db, t(59)), 3);
    assert.equal(unreadThreadCount(db), 0);
    assert.deepEqual(threadReadState(db, "u-c", "user"), { unreadCount: 0, markedUnread: false });
    assert.equal(markAllThreadsRead(db, t(59)), 0);
  });
});

describe("nâng kho lên bản có tin chưa đọc", () => {
  it("hội thoại đang có coi như đã đọc hết (không bật số đỏ hàng loạt); tin tới sau đó mới đếm", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zam-unread-"));
    const file = path.join(dir, "archive.db");
    const old = new DatabaseSync(file);
    ARCHIVE_MIGRATIONS.slice(0, 36).forEach((sql) => old.exec(sql));
    old.exec("PRAGMA user_version = 36");
    old.close();
    // Kho bản cũ: ghi tay một tin + một hội thoại
    const raw = new DatabaseSync(file);
    raw.exec(
      `INSERT INTO messages (msg_id, thread_id, thread_type, sender_id, is_self, msg_type, text, sent_at, received_at, source, raw_json)
       VALUES ('a1', 'u-lan', 'user', 'u-lan', 0, 'webchat', 'chào', '${t(1)}', '${t(1)}', 'live', '{}')`,
    );
    raw.exec(`INSERT INTO threads (thread_id, thread_type, last_message_at, updated_at) VALUES ('u-lan', 'user', '${t(1)}', '${t(1)}')`);
    raw.close();

    const db = openArchiveDatabase(file);
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 0);
    assert.equal(unreadThreadCount(db), 0);
    put(db, { at: t(2) });
    assert.equal(threadUnreadCount(db, "u-lan", "user"), 1);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
