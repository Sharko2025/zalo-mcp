import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyReadStateChange } from "./read-state-change";

const rows = [
  { threadId: "a", unreadCount: 3, markedUnread: false },
  { threadId: "b", unreadCount: 0, markedUnread: true },
  { threadId: "c", unreadCount: 0, markedUnread: false },
];

describe("áp đổi trạng thái đọc vào danh sách hội thoại", () => {
  it("đã đọc một hội thoại: bỏ số + chấm của đúng hội thoại đó", () => {
    assert.deepEqual(applyReadStateChange(rows, { kind: "read", threadId: "a" }).map((r) => [r.unreadCount, r.markedUnread]), [
      [0, false],
      [0, true],
      [0, false],
    ]);
  });

  it("chưa đọc: bật chấm, giữ số; dòng không đổi thì giữ nguyên đối tượng", () => {
    const out = applyReadStateChange(rows, { kind: "unread", threadId: "c" });
    assert.deepEqual(out[2], { threadId: "c", unreadCount: 0, markedUnread: true });
    assert.equal(out[0], rows[0]);
  });

  it("tất cả đã đọc: mọi dòng về 0, không chấm", () => {
    assert.ok(applyReadStateChange(rows, { kind: "all-read" }).every((r) => r.unreadCount === 0 && !r.markedUnread));
  });
});
