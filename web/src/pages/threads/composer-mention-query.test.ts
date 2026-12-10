import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mentionQueryAt } from "./composer-mention-query";

describe("đang gõ @ để nhắc tên", () => {
  it("@ ở đầu hoặc sau khoảng trắng; tên có dấu cách", () => {
    assert.deepEqual(mentionQueryAt("@"), { at: 0, query: "" });
    assert.deepEqual(mentionQueryAt("chào @qu"), { at: 5, query: "qu" });
    assert.deepEqual(mentionQueryAt("chào @Le N Q"), { at: 5, query: "Le N Q" });
  });

  it("không phải nhắc tên: email, cách sau @, hai dấu cách, xuống dòng, quá dài / quá nhiều từ", () => {
    assert.equal(mentionQueryAt("gửi a@b"), null);
    assert.equal(mentionQueryAt("@ abc"), null);
    assert.equal(mentionQueryAt("@Le  N"), null);
    assert.equal(mentionQueryAt("@Le\nN"), null);
    assert.equal(mentionQueryAt(`@${"a".repeat(41)}`), null);
    assert.equal(mentionQueryAt("@a b c d e"), null);
    assert.equal(mentionQueryAt("không có"), null);
  });
});
