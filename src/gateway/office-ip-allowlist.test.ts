import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseGatewayEnv } from "./gateway-env.js";
import { ipInRanges, parseIpRange, parseIpRanges } from "./office-ip-allowlist.js";

const ranges = (xs: string[]) => {
  const r = parseIpRanges(xs);
  assert.ok(r.ok);
  return r.ranges;
};

describe("IP văn phòng", () => {
  it("IP lẻ, dải CIDR, IPv6; IPv4 dạng ::ffff: vẫn khớp", () => {
    const r = ranges(["115.78.237.244", "203.0.113.0/24", "2001:db8::/32"]);
    assert.equal(ipInRanges("115.78.237.244", r), true);
    assert.equal(ipInRanges("115.78.237.245", r), false);
    assert.equal(ipInRanges("203.0.113.99", r), true);
    assert.equal(ipInRanges("::ffff:203.0.113.5", r), true);
    assert.equal(ipInRanges("2001:db8::1", r), true);
    assert.equal(ipInRanges("8.8.8.8", r), false);
    assert.equal(ipInRanges(null, r), false);
    assert.equal(ipInRanges("không-phải-ip", r), false);
  });

  it("sai cú pháp bị từ chối", () => {
    for (const bad of ["1.2.3", "1.2.3.4/33", "1.2.3.4/x", "abc", "1.2.3.4/"]) assert.equal(parseIpRange(bad), null, bad);
    const r = parseIpRanges(["1.2.3.4", "sai"]);
    assert.deepEqual(r, { ok: false, bad: ["sai"] });
  });

  it("cấu hình gateway: thiếu IP văn phòng hoặc IP sai thì không chạy", () => {
    const base = {
      PUBLIC_URL: "https://zalo-mcp.dev.pebsteel.com/",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
      SESSION_SECRET: "a".repeat(64),
      PROVISIONER_SECRET: "b".repeat(64),
      BOOTSTRAP_ADMINS: "Loi@Pebsteel.com.vn",
    };
    assert.throws(() => parseGatewayEnv(base), /OFFICE_IPS/);
    assert.throws(() => parseGatewayEnv({ ...base, OFFICE_IPS: "1.2.3.4, sai" }), /OFFICE_IPS/);
    const env = parseGatewayEnv({ ...base, OFFICE_IPS: "1.2.3.4, 10.0.0.0/8" });
    assert.deepEqual(env.officeIps, ["1.2.3.4", "10.0.0.0/8"]);
    assert.equal(env.PUBLIC_URL, "https://zalo-mcp.dev.pebsteel.com");
    assert.deepEqual(env.ALLOWED_EMAIL_DOMAINS, ["pebsteel.com", "pebsteel.com.vn"]);
    assert.deepEqual(env.BOOTSTRAP_ADMINS, ["loi@pebsteel.com.vn"]);
  });
});
