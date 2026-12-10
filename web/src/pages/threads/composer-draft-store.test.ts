import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { draftPreviewText, MAX_DRAFTS, parseDrafts, withDraft } from "./composer-draft-store";

const bold = [{ start: 0, len: 3, st: "b" }] as never;

describe("chữ đang gõ dở theo hội thoại", () => {
  it("ghi, ghi đè, xóa khi chữ rỗng; giữ định dạng", () => {
    let m = withDraft({}, "t1", { text: "chào", styles: bold }, 1);
    m = withDraft(m, "t2", { text: "hi", styles: [] }, 2);
    assert.deepEqual(m.t1, { text: "chào", styles: bold, at: 1 });
    m = withDraft(m, "t1", { text: "chào anh", styles: [] }, 3);
    assert.equal(m.t1?.text, "chào anh");
    m = withDraft(m, "t1", { text: "  \n ", styles: [] }, 4);
    assert.equal(m.t1, undefined);
    assert.deepEqual(Object.keys(m), ["t2"]);
  });

  it(`quá ${MAX_DRAFTS} hội thoại thì bỏ bản cũ nhất`, () => {
    let m = {};
    for (let i = 0; i <= MAX_DRAFTS; i += 1) m = withDraft(m, `t${i}`, { text: "x", styles: [] }, i);
    assert.equal(Object.keys(m).length, MAX_DRAFTS);
    assert.equal((m as Record<string, unknown>).t0, undefined);
    assert.ok((m as Record<string, unknown>)[`t${MAX_DRAFTS}`]);
  });

  it("giữ khối nhắc tên (@) qua lần lưu / đọc lại; mục nhắc tên hỏng thì bỏ", () => {
    const mentions = [{ userId: "701", text: "@Quân", start: 5 }];
    const m = withDraft({}, "g1", { text: "Chào @Quân", styles: [], mentions }, 1);
    assert.deepEqual(m.g1, { text: "Chào @Quân", styles: [], mentions, at: 1 });
    const raw = JSON.stringify({ g1: { ...m.g1, mentions: [...mentions, { userId: 7 }] } });
    assert.deepEqual(parseDrafts(raw).g1?.mentions, mentions);
  });

  it("đọc bản lưu: bỏ mục hỏng, chuỗi hỏng thì rỗng", () => {
    assert.deepEqual(parseDrafts(null), {});
    assert.deepEqual(parseDrafts("{hỏng"), {});
    assert.deepEqual(parseDrafts("[1,2]"), {});
    const raw = JSON.stringify({ ok: { text: "a", styles: [], at: 1 }, rong: { text: "", styles: [], at: 1 }, thieu: { text: "b" }, nul: null });
    assert.deepEqual(parseDrafts(raw), { ok: { text: "a", styles: [], at: 1 } });
  });

  it("dòng xem trước: một dòng, gọn khoảng trắng", () => {
    assert.equal(draftPreviewText("  line 124\n\n em  check  "), "line 124 em check");
  });
});
