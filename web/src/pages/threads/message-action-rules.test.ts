import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ArchivedMessage } from "../../archive-api-types";
import { canForward, canReact, canReply, copyTextOf, forwardPlan, MENU_W, menuPosition, notForwardableHint } from "./message-action-rules";

const msg = (o: Partial<ArchivedMessage>): ArchivedMessage => ({
  id: 1,
  msgId: "m1",
  threadId: "u-lan",
  threadType: "user",
  senderId: "u-lan",
  senderName: "Lan",
  senderAvatarUrl: null,
  isSelf: false,
  msgType: "webchat",
  text: "nhớ nộp bài nhé",
  quoteMsgId: null,
  sentAt: "2026-11-09T03:00:00.000Z",
  recalledAt: null,
  source: "live",
  textStyles: [],
  call: null,
  album: null,
  link: null, contactCard: null, quote: null, video: null, noticeAvatars: [], noticePeople: 0, poll: null, reminder: null,
  reactions: [],
  attachments: [],
  ...o,
});
const PHOTO: ArchivedMessage["attachments"][number] = {
  id: 7, kind: "photo", status: "done", fileName: null, sizeBytes: 10, url: "/api/media/7", mime: "image/jpeg", renewState: null,
};
const LINK = { url: "https://a.vn/x", text: "xem https://a.vn/x", textStyles: [], title: null, description: null, domain: "a.vn", thumbUrl: null, thumbAspect: null };

describe("thao tác trên tin (thanh nút khi rê chuột)", () => {
  it("chuyển tiếp tin chữ / link / ảnh đã tải về, chưa thu hồi; trả lời mọi tin trừ đã thu hồi và bình chọn", () => {
    assert.equal(canForward(msg({})), true);
    assert.equal(canForward(msg({ msgType: "chat.recommended", text: "", link: LINK })), true);
    const photo = { msgType: "chat.photo", text: "", attachments: [PHOTO] };
    assert.equal(canForward(msg(photo)), true);
    assert.equal(canForward(msg({ ...photo, recalledAt: "2026-11-09T04:00:00.000Z" })), false);
    const loading = msg({ ...photo, attachments: [{ ...PHOTO, status: "pending", url: null }] });
    assert.equal(canForward(loading), false);
    assert.match(notForwardableHint([loading]), /chưa có file trong kho/);
    const video = msg({ msgType: "chat.video.msg", text: "", attachments: [{ ...PHOTO, kind: "video" }] });
    assert.equal(canForward(video), false);
    assert.match(notForwardableHint([video]), /tin chữ, link và ảnh/);
    assert.equal(canForward(msg({ recalledAt: "2026-11-09T04:00:00.000Z" })), false);
    assert.equal(canReply(msg({ msgType: "chat.photo", text: "" })), true);
    assert.equal(canReply(msg({ msgType: "group.poll" })), false);
    assert.equal(canReply(msg({ recalledAt: "2026-11-09T04:00:00.000Z" })), false);
    // Thả cảm xúc cần mã tin thật của Zalo: tin lấy từ điện thoại ("mb_...") thì không
    assert.equal(canReact(msg({ msgId: "8470001" })), true);
    assert.equal(canReact(msg({ msgId: "mb_1600000000101" })), false);
    assert.equal(canReact(msg({ msgId: "8470001", recalledAt: "2026-11-09T04:00:00.000Z" })), false);
  });

  it("Copy: chữ của tin (link: chữ người gửi gõ), album: các chú thích; không có chữ thì không copy được", () => {
    assert.equal(copyTextOf(msg({}), null), "nhớ nộp bài nhé");
    assert.equal(copyTextOf(msg({ link: LINK, text: "khác" }), null), "xem https://a.vn/x");
    assert.equal(copyTextOf(msg({ msgType: "chat.photo", text: "" }), null), null);
    const album = [msg({ id: 1, text: "ảnh 1" }), msg({ id: 2, text: "" }), msg({ id: 3, text: "ảnh 3" })];
    assert.equal(copyTextOf(album[0]!, album), "ảnh 1\nảnh 3");
  });

  it("menu Thêm như Zalo: mép thẳng nút Thêm, mở lên khi phía dưới chật, luôn nằm trong cửa sổ", () => {
    const vp = { width: 1500, height: 800 };
    const btn = (left: number, top: number) => ({ left, right: left + 28, top, bottom: top + 28 });
    // Tin người khác ở cuối khung: mép trái theo nút, đáy menu ngay trên nút
    assert.deepEqual(menuPosition(btn(900, 700), false, vp), { left: 900, bottom: 800 - 700 + 6 });
    // Tin mình: mép phải theo nút; còn nhiều chỗ bên dưới thì mở xuống
    assert.deepEqual(menuPosition(btn(600, 100), true, vp), { left: 628 - MENU_W, top: 134 });
    // Sát mép phải cửa sổ thì dịch vào trong
    assert.equal(menuPosition(btn(1400, 100), false, vp).left, 1500 - MENU_W - 8);
  });
});

describe("chuyển tiếp nhiều tin", () => {
  it("chỉ giữ tin chữ / link chưa thu hồi, theo thứ tự thời gian; đếm tin bỏ qua và tổng số tin (tin x nơi)", () => {
    const later = msg({ id: 1, sentAt: "2026-11-09T05:00:00.000Z" });
    const earlier = msg({ id: 2, sentAt: "2026-11-09T04:00:00.000Z", msgType: "chat.recommended", text: "", link: LINK });
    const photo = msg({ id: 3, msgType: "chat.photo", text: "" });
    const recalled = msg({ id: 4, recalledAt: "2026-11-09T06:00:00.000Z" });
    const p = forwardPlan([later, photo, earlier, recalled], 3);
    assert.deepEqual(p.forwardable.map((m) => m.id), [2, 1]);
    assert.deepEqual([p.skipped, p.total, p.tooMany], [2, 6, false]);
  });

  it("vượt 300 tin một lần thì quá mức; 300 vừa đủ", () => {
    const many = Array.from({ length: 3 }, (_, i) => msg({ id: i + 1 }));
    assert.equal(forwardPlan(many, 100).tooMany, false);
    assert.equal(forwardPlan([...many, msg({ id: 9 })], 100).tooMany, true);
    assert.deepEqual(forwardPlan([msg({ msgType: "chat.photo", text: "" })], 5), { forwardable: [], skipped: 1, total: 0, tooMany: false });
  });
});
