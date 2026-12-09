import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IpFailureLimiter, PerKeyRateLimiter } from "./mcp-request-limiters.js";

describe("chặn dò token / giới hạn gọi /mcp", () => {
  it("3 lần sai trong cửa sổ thì chặn IP; hết thời gian chặn thì mở; đúng thì xóa đếm", () => {
    const l = new IpFailureLimiter({ maxFailures: 3, windowMs: 600_000, blockMs: 600_000 });
    l.recordFailure("1.1.1.1", 0);
    l.recordFailure("1.1.1.1", 1000);
    assert.equal(l.blockedMs("1.1.1.1", 1000), 0);
    l.recordFailure("1.1.1.1", 2000);
    assert.equal(l.blockedMs("1.1.1.1", 2000), 600_000);
    assert.equal(l.blockedMs("2.2.2.2", 2000), 0, "IP khác không bị ảnh hưởng");
    assert.equal(l.blockedMs("1.1.1.1", 602_001), 0);
    l.recordFailure("3.3.3.3", 0);
    l.recordFailure("3.3.3.3", 1);
    l.recordSuccess("3.3.3.3");
    l.recordFailure("3.3.3.3", 2);
    assert.equal(l.blockedMs("3.3.3.3", 2), 0);
    l.recordFailure("4.4.4.4", 0);
    l.recordFailure("4.4.4.4", 1);
    l.recordFailure("4.4.4.4", 700_000);
    assert.equal(l.blockedMs("4.4.4.4", 700_000), 0, "lần sai ngoài cửa sổ thì đếm lại từ đầu");
  });

  it("mỗi token tối đa N lần mỗi cửa sổ; qua cửa sổ thì gọi tiếp được", () => {
    const r = new PerKeyRateLimiter({ limit: 2, windowMs: 60_000 });
    assert.equal(r.allow(1, 0), true);
    assert.equal(r.allow(1, 10), true);
    assert.equal(r.allow(1, 20), false);
    assert.equal(r.allow(2, 20), true, "token khác đếm riêng");
    assert.equal(r.allow(1, 60_001), true);
  });
});
