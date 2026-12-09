import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { faviconBadgeLabel, routeTabLabel, tabTitle, threadBadgeLabel } from "./tab-title-format";

describe("tên + icon tab trình duyệt", () => {
  it("tên tab: số hội thoại chưa đọc, tên hội thoại / trang, tên app", () => {
    assert.equal(tabTitle(0, null), "Zalo MCP");
    assert.equal(tabTitle(3, null), "(3) Zalo MCP");
    assert.equal(tabTitle(3, "PEB IT NTB Bao"), "(3) PEB IT NTB Bao · Zalo MCP");
    assert.equal(tabTitle(0, "PEB IT NTB Bao"), "PEB IT NTB Bao · Zalo MCP");
    assert.equal(tabTitle(1, "   "), "(1) Zalo MCP");
  });

  it("chấm đỏ icon tab: quá 9 ghi 9+; số đỏ trên avatar: quá 5 ghi 5+", () => {
    assert.deepEqual([0, 1, 9, 10, 120].map(faviconBadgeLabel), ["", "1", "9", "9+", "9+"]);
    assert.deepEqual([0, 1, 5, 6, 99].map(threadBadgeLabel), ["", "1", "5", "5+", "5+"]);
  });

  it("tên trang theo đường dẫn", () => {
    assert.equal(routeTabLabel("/outbox"), "Hàng đợi gửi");
    assert.equal(routeTabLabel("/overview"), "Tổng quan");
    assert.equal(routeTabLabel("/threads"), null);
    assert.equal(routeTabLabel("/threads/123"), null);
  });
});
