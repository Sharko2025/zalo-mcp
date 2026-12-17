import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { ReactionSender } from "../outbox/reaction-sender-loop.js";
import { createSilentLogger } from "../shared/logger.js";
import { sampleMessage } from "../storage/archive-store-test-helpers.js";
import { markAttachmentDone } from "../storage/attachment-queue-store.js";
import { saveZaloSeenStatus } from "../storage/seen-sync-setting-store.js";
import { upsertMessage } from "../storage/message-write-store.js";
import { getOutboxItem } from "../storage/outbox-store.js";
import { getKillSwitch } from "../storage/send-control-store.js";
import { createDashboardHarness } from "./dashboard-test-harness.js";

/** Dashboard có mật khẩu, một nick "test" đang dùng, kho có một tin kèm ảnh */
async function setup() {
  const h = await createDashboardHarness();
  const { db, paths } = h.nick("test");
  upsertMessage(
    db,
    sampleMessage({ attachments: [{ kind: "photo", remoteUrl: "https://f1.zdn.vn/a.jpg", fileName: null, declaredSize: null }] }),
    { source: "live", receivedAt: "2026-10-28T03:00:00.000Z" },
  );
  return { ...h, db, paths };
}

async function login(s: Awaited<ReturnType<typeof setup>>): Promise<string> {
  return s.login();
}

describe("dashboard API", () => {
  it("sai mật khẩu 401; chưa đăng nhập thì mọi route khác 401; đăng nhập rồi thì vào được", async () => {
    const s = await setup();
    assert.equal((await s.call("/api/auth/login", s.json({ password: "sai" }))).status, 401);
    assert.equal((await s.call("/api/threads")).status, 401);
    const cookie = await login(s);
    assert.match(cookie, /HttpOnly|zam_session=/);
    const res = await s.call("/api/threads", { cookie });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { total: number }).total, 1);
    assert.equal((await s.call("/api/auth/me", { cookie })).status, 200);
  });

  it("Host lạ bị chặn (chống DNS rebinding); route ghi không phải JSON bị chặn", async () => {
    const s = await setup();
    assert.equal((await s.call("/api/auth/me", { host: "evil.example:3210" })).status, 403);
    const cookie = await login(s);
    const form = await s.call("/api/kill-switch", { method: "POST", cookie, body: "killed=true", headers: { "content-type": "application/x-www-form-urlencoded" } });
    assert.equal(form.status, 415);
  });

  it("gửi ngay từ dashboard: tạo tin lẻ đã duyệt; nội dung trống bị 400", async () => {
    const s = await setup();
    const cookie = await login(s);
    const ok = await s.call("/api/outbox", { ...s.json({ threadId: "u-lan", text: "Chào", when: "now" }), cookie });
    assert.equal(ok.status, 200);
    const item = (await ok.json()) as { status: string; mode: string; createdBy: string };
    assert.deepEqual([item.status, item.mode, item.createdBy], ["approved", "single", "dashboard"]);
    assert.equal((await s.call("/api/outbox", { ...s.json({ threadId: "u-lan", text: " ", when: "now" }), cookie })).status, 400);
    // Trả lời một tin: số tin phải là số nguyên dương và thuộc đúng hội thoại
    const msgId = (s.db.prepare("SELECT id FROM messages WHERE thread_id = 'u-lan' LIMIT 1").get() as { id: number }).id;
    const reply = await s.call("/api/outbox", { ...s.json({ threadId: "u-lan", text: "Ok luôn nhé", when: "draft", replyToMessageId: msgId }), cookie });
    assert.equal(reply.status, 200);
    assert.equal(((await reply.json()) as { id: number }).id > 0, true);
    assert.equal((await s.call("/api/outbox", { ...s.json({ threadId: "u-lan", text: "x", when: "draft", replyToMessageId: "1" }), cookie })).status, 400);
    assert.equal((await s.call("/api/outbox", { ...s.json({ threadId: "u-lan", text: "y", when: "draft", replyToMessageId: 999999 }), cookie })).status, 400);
  });

  it("nhắc tên (@): gợi ý người trong nhóm; gửi tin kèm mentions thì lưu đúng vị trí; sai dạng / tin 1-1 thì 400", async () => {
    const s = await setup();
    const cookie = await login(s);
    const live = { source: "live" as const, receivedAt: "2026-12-10T03:00:00.000Z" };
    upsertMessage(s.db, sampleMessage({ msgId: "g1", cliMsgId: "cg1", threadId: "700", threadType: "group", senderId: "701", senderName: "Lê Quân" }), live);
    const cands = await (await s.call("/api/threads/700/mention-candidates?q=quan", { cookie })).json();
    assert.deepEqual(cands, { candidates: [{ userId: "701", name: "Lê Quân", alias: null, avatarUrl: null }] });
    assert.deepEqual(await (await s.call("/api/threads/u-lan/mention-candidates?q=", { cookie })).json(), { candidates: [] });
    const send = (body: object) => s.call("/api/outbox", { ...s.json({ when: "draft", ...body }), cookie });
    const ok = await send({ threadId: "700", text: "Chào @Lê Quân nhé", mentions: [{ userId: "701", text: "@Lê Quân" }] });
    assert.equal(ok.status, 200);
    const id = ((await ok.json()) as { id: number }).id;
    assert.deepEqual(getOutboxItem(s.db, id)!.mentions, [{ uid: "701", pos: 5, len: 8 }]);
    assert.equal((await send({ threadId: "700", text: "x", mentions: "701" })).status, 400);
    assert.equal((await send({ threadId: "u-lan", text: "Chào @Lan", mentions: [{ userId: "701", text: "@Lan" }] })).status, 400);
  });

  it("xóa tin khỏi kho: xem trước rồi xóa; danh sách rỗng, số sai thì 400", async () => {
    const s = await setup();
    const cookie = await login(s);
    const post = (p: string, body: unknown) => s.call(p, { ...s.json(body), cookie });
    const id = (s.db.prepare("SELECT id FROM messages LIMIT 1").get() as { id: number }).id;
    assert.equal((await post("/api/messages/delete-preview", { ids: [] })).status, 400);
    assert.equal((await post("/api/messages/delete", { ids: ["1"] })).status, 400);
    assert.deepEqual(await (await post("/api/messages/delete-preview", { ids: [id] })).json(), { messages: 1, files: 0, bytes: 0 });
    assert.deepEqual(await (await post("/api/messages/delete", { ids: [id] })).json(), { deleted: 1, filesRemoved: 0, bytes: 0 });
    assert.equal(s.db.prepare("SELECT 1 FROM messages WHERE id = ?").get(id), undefined);
  });

  it("chuyển tiếp: xếp mỗi nơi một mục hàng đợi; thiếu danh sách tin / hội thoại thì 400", async () => {
    const s = await setup();
    const cookie = await login(s);
    const id = (s.db.prepare("SELECT id FROM messages WHERE msg_type = 'webchat' LIMIT 1").get() as { id: number }).id;
    const post = (body: unknown) => s.call("/api/messages/forward", { ...s.json(body), cookie });
    assert.equal((await post({ messageIds: [id], note: "x" })).status, 400);
    assert.equal((await post({ messageIds: ["1"], threadIds: ["u-lan"] })).status, 400);
    assert.equal((await post({ threadIds: ["u-lan"] })).status, 400);
    const ok = await post({ messageIds: [id], threadIds: ["u-lan"], note: "xem nhé" });
    assert.equal(ok.status, 200);
    assert.deepEqual(
      (({ ids, messages, skipped }) => ({ n: ids.length, messages, skipped }))((await ok.json()) as { ids: number[]; messages: number; skipped: number }),
      { n: 2, messages: 1, skipped: 0 },
    );
  });

  it("thả cảm xúc: cảm xúc lạ / tin không có mã Zalo thì 400; daemon thả xong thì 200", async () => {
    const s = await setup();
    const cookie = await login(s);
    const react = (id: number, icon: string) => s.call(`/api/messages/${id}/react`, { ...s.json({ icon }), cookie });
    // Tin mẫu có mã tin phía client kiểu chữ (như tin lấy từ điện thoại): không có mã Zalo thật
    const sample = (s.db.prepare("SELECT id FROM messages LIMIT 1").get() as { id: number }).id;
    assert.equal((await react(sample, "/-rose")).status, 400);
    assert.match(((await (await react(sample, "/-heart")).json()) as { error: string }).error, /mã Zalo/);
    upsertMessage(s.db, sampleMessage({ msgId: "8470001", cliMsgId: "1773030000000" }), { source: "live", receivedAt: "2026-03-09T03:30:00.000Z" });
    const real = (s.db.prepare("SELECT id FROM messages WHERE msg_id = '8470001'").get() as { id: number }).id;
    const sender = new ReactionSender({ db: s.db, log: createSilentLogger(), react: async () => {}, isReadOnly: () => false, isListenerConnected: () => true });
    sender.start();
    try {
      assert.equal((await react(real, "/-heart")).status, 200);
    } finally {
      sender.stop();
    }
  });

  it("cài đặt: lưu được, sai thì 400; khóa khẩn cấp bật/tắt", async () => {
    const s = await setup();
    const cookie = await login(s);
    const put = (body: unknown) => s.call("/api/settings", { ...s.json(body), method: "PUT", cookie });
    assert.equal((await put({ singleMinGapSeconds: 10 })).status, 200);
    assert.equal((await put({ batchMinGapSeconds: 300, batchMaxGapSeconds: 100 })).status, 400);
    await s.call("/api/kill-switch", { ...s.json({ killed: true, reason: "thử" }), cookie });
    assert.equal(getKillSwitch(s.db).killed, true);
  });

  it("route /api lạ trả 404 JSON (không rơi xuống trang SPA), URL hỏng trả 400, limit lẻ không lỗi", async () => {
    const s2 = await setup();
    const cookie = await login(s2);
    const nope = await s2.call("/api/khong-co", { cookie });
    assert.equal(nope.status, 404);
    assert.match(nope.headers.get("content-type") ?? "", /json/);
    assert.equal((await s2.call("/%E0%A4%A")).status, 400);
    assert.equal((await s2.call("/api/outbox?limit=1.5", { cookie })).status, 200);
  });

  it("media: chỉ phục vụ file đã tải trong thư mục media, kèm header chống chạy script", async () => {
    const s = await setup();
    const cookie = await login(s);
    assert.equal((await s.call("/api/media/1", { cookie })).status, 404);
    fs.mkdirSync(path.join(s.paths.mediaDir, "ab"), { recursive: true });
    fs.writeFileSync(path.join(s.paths.mediaDir, "ab", "abc.jpg"), "anh");
    markAttachmentDone(s.db, 1, { localPath: "ab/abc.jpg", sha256: "abc", sizeBytes: 3, mime: "image/jpeg" });
    const res = await s.call("/api/media/1", { cookie });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "anh");
    assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/);
    // Range cho trình phát video tua được
    const part = await s.call("/api/media/1", { cookie, headers: { range: "bytes=1-" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 1-2/3");
    assert.equal(await part.text(), "nh");
    assert.equal((await s.call("/api/media/1", { cookie, headers: { range: "bytes=9-" } })).status, 416);
    // Link ảnh kèm dấu nội dung file: hai nick (kho riêng, số đính kèm trùng nhau) hay file tải lại
    // không bao giờ dùng chung một link - trình duyệt không lấy nhầm ảnh cũ trong bộ nhớ đệm
    const thread = (await (await s.call("/api/threads/u-lan/messages", { cookie })).json()) as {
      messages: Array<{ attachments: Array<{ url: string | null }> }>;
    };
    assert.equal(thread.messages[0]!.attachments[0]!.url, "/api/media/1?v=abc");
    assert.equal((await s.call("/api/media/1?v=abc", { cookie })).status, 200);
    // File không mang kiểu (lấy từ Zalo PC / điện thoại): PDF đoán theo đuôi để mở trong tab; HTML vẫn tải về
    s.db.prepare("UPDATE attachments SET mime = NULL, file_name = 'TAI LIEU MAU.pdf' WHERE id = 1").run();
    assert.equal((await s.call("/api/media/1", { cookie })).headers.get("content-type"), "application/pdf");
    s.db.prepare("UPDATE attachments SET file_name = 'trang.html' WHERE id = 1").run();
    assert.equal((await s.call("/api/media/1", { cookie })).headers.get("content-type"), "application/octet-stream");
    s.db.prepare("UPDATE attachments SET local_path = '../../credentials.enc' WHERE id = 1").run();
    assert.equal((await s.call("/api/media/1", { cookie })).status, 404, "không thoát khỏi thư mục media");
  });

  it("Thử lại file tải hỏng: đưa vào hàng xin lại link; file chưa hỏng 409, file lạ 404", async () => {
    const s = await setup();
    const cookie = await login(s);
    const retry = (id: number) => s.call(`/api/attachments/${id}/retry`, { ...s.json({}), cookie });
    assert.equal((await retry(1)).status, 409, "file đang chờ tải thì không cần thử lại");
    assert.equal((await retry(99)).status, 404);
    s.db.prepare("UPDATE attachments SET status = 'failed', last_error = 'HTTP 404', renewed_at = '2026-10-28T04:00:00.000Z'").run();
    const thread = async () =>
      ((await (await s.call("/api/threads/u-lan/messages", { cookie })).json()) as { messages: Array<{ attachments: unknown[] }> })
        .messages[0]!.attachments[0] as { status: string; renewState: string | null };
    assert.deepEqual(await thread().then((a) => [a.status, a.renewState]), ["failed", "gave_up"]);
    assert.equal((await retry(1)).status, 200);
    assert.deepEqual(await thread().then((a) => [a.status, a.renewState]), ["pending", "waiting"]);
  });

  it("ảnh/file của hội thoại cho bảng thông tin: ảnh có giờ gửi; hội thoại lạ 404", async () => {
    const s = await setup();
    const cookie = await login(s);
    const visual = (await (await s.call("/api/threads/u-lan/shared?kind=visual", { cookie })).json()) as {
      items: Array<{ kind: string; sentAt: string; messageId: number; senderName: string | null; reactions: unknown[] }>;
      total: number;
    };
    assert.deepEqual([visual.total, visual.items[0]!.kind, visual.items[0]!.sentAt], [1, "photo", "2026-10-28T03:00:00.000Z"]);
    // Cửa sổ xem ảnh cần tin gốc, người gửi, cảm xúc
    assert.deepEqual([typeof visual.items[0]!.messageId, visual.items[0]!.senderName, visual.items[0]!.reactions], ["number", "Lan", []]);
    const files = (await (await s.call("/api/threads/u-lan/shared?kind=file", { cookie })).json()) as { total: number };
    assert.equal(files.total, 0);
    assert.equal((await s.call("/api/threads/khong-co/shared", { cookie })).status, 404);
  });

  it("tự cập nhật (SSE): báo sẵn sàng, có tin mới thì gửi sự kiện change kèm hội thoại", async () => {
    const s = await setup();
    const cookie = await login(s);
    const res = await s.call("/api/events", { cookie });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let seen = "";
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 4_000;
      while (!seen.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += dec.decode(value);
      }
      return seen.includes(needle);
    };
    assert.ok(await readUntil("event: ready"));
    upsertMessage(s.db, sampleMessage({ msgId: "9", threadId: "u-binh", senderId: "u-binh" }), { source: "live", receivedAt: "2026-10-30T01:00:00.000Z" });
    assert.ok(await readUntil("event: change"), "có tin mới thì báo");
    assert.match(seen, /"threadIds":\["u-binh"\]/);
    await reader.cancel();
  });

  it("ghim hội thoại: lên đầu danh sách, có cờ pinned; sai kiểu 400, hội thoại lạ 404", async () => {
    const s = await setup();
    const cookie = await login(s);
    const pin = (id: string, body: unknown) => s.call(`/api/threads/${id}/pin`, { ...s.json(body), cookie });
    assert.equal((await pin("u-lan", { pinned: "có" })).status, 400);
    assert.equal((await pin("khong-co", { pinned: true })).status, 404);
    assert.equal((await pin("u-lan", { pinned: true })).status, 200);
    const list = (await (await s.call("/api/threads", { cookie })).json()) as { threads: Array<{ threadId: string; pinned: boolean }> };
    assert.deepEqual(list.threads.map((t) => [t.threadId, t.pinned]), [["u-lan", true]]);
  });

  it("tin chưa đọc: danh sách có unreadCount, /api/unread đếm hội thoại; đánh dấu đã đọc thì về 0; hội thoại lạ 404", async () => {
    const s = await setup();
    const cookie = await login(s);
    const unread = async () => ((await (await s.call("/api/unread", { cookie })).json()) as { unreadThreads: number }).unreadThreads;
    const counts = async () =>
      ((await (await s.call("/api/threads", { cookie })).json()) as { threads: Array<{ threadId: string; unreadCount: number }> }).threads.map(
        (t) => [t.threadId, t.unreadCount],
      );
    assert.deepEqual(await counts(), [["u-lan", 1]]);
    assert.equal(await unread(), 1);

    const read = (id: string) => s.call(`/api/threads/${id}/read`, { ...s.json({}), cookie });
    assert.equal((await read("khong-co")).status, 404);
    const r = await read("u-lan");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { unreadThreads: 0 });
    assert.deepEqual(await counts(), [["u-lan", 0]]);
  });

  it("tự đánh dấu chưa đọc (chấm đỏ) + tất cả đã đọc; hội thoại lạ 404", async () => {
    const s = await setup();
    const cookie = await login(s);
    const rows = async () =>
      ((await (await s.call("/api/threads", { cookie })).json()) as { threads: Array<{ threadId: string; unreadCount: number; markedUnread: boolean }> }).threads.map(
        (t) => [t.threadId, t.unreadCount, t.markedUnread],
      );
    await s.call("/api/threads/u-lan/read", { ...s.json({}), cookie });
    assert.equal((await s.call("/api/threads/khong-co/unread", { ...s.json({}), cookie })).status, 404);
    const un = await s.call("/api/threads/u-lan/unread", { ...s.json({}), cookie });
    assert.deepEqual(await un.json(), { unreadThreads: 1 });
    assert.deepEqual(await rows(), [["u-lan", 0, true]]);

    const all = await s.call("/api/threads/read-all", { ...s.json({}), cookie });
    assert.deepEqual(await all.json(), { marked: 1, unreadThreads: 0 });
    assert.deepEqual(await rows(), [["u-lan", 0, false]]);
  });

  it("đồng bộ đã đọc: bật mặc định, tắt / bật được, sai dạng 400; nhờ daemon xem cài đặt Đã xem của Zalo", async () => {
    const s = await setup();
    const cookie = await login(s);
    const put = (body: unknown) => s.call("/api/seen-sync", { ...s.json(body), method: "PUT", cookie });
    const get = async () => (await s.call("/api/seen-sync", { cookie })).json();
    assert.deepEqual(await get(), { enabled: true, zaloShowsSeen: null, checking: false });
    assert.equal((await put({ enabled: "1" })).status, 400);
    assert.equal((await put({ enabled: false })).status, 200);
    assert.deepEqual(await get(), { enabled: false, zaloShowsSeen: null, checking: false });
    assert.equal((await put({ enabled: true })).status, 200);
    assert.equal((await s.call("/api/seen-sync/check", { ...s.json({}), cookie })).status, 200);
    assert.deepEqual(await get(), { enabled: true, zaloShowsSeen: null, checking: true });
    saveZaloSeenStatus(s.db, { shown: true, checkedAt: "2026-12-17T04:00:00.000Z" });
    assert.deepEqual(await get(), { enabled: true, zaloShowsSeen: true, checking: false });
  });
});
