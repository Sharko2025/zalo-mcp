import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_SKEW_MS, signGatewayIdentity, verifyGatewayIdentity } from "./gateway-identity.js";

const SECRET = "ab".repeat(32);
const OTHER = "cd".repeat(32);
const opts = { secretHex: SECRET, ownerEmail: "Loi.Nguyen@pebsteel.com", nowMs: 1_000_000 };

describe("danh tính do gateway ký (DEPLOY_MODE=gateway)", () => {
  it("header đúng khóa, đúng chủ, còn hạn thì nhận (email không phân biệt hoa thường)", () => {
    assert.deepEqual(verifyGatewayIdentity(signGatewayIdentity(SECRET, "loi.nguyen@pebsteel.com", 1_000_000), opts), {
      ok: true,
      email: "loi.nguyen@pebsteel.com",
    });
  });

  it("từ chối: thiếu, sai dạng, sai khóa, sửa email, người khác, quá hạn", () => {
    const reason = (h: string | undefined) => {
      const r = verifyGatewayIdentity(h, opts);
      return r.ok ? "ok" : r.reason;
    };
    assert.equal(reason(undefined), "missing");
    assert.equal(reason("loi.nguyen@pebsteel.com"), "malformed");
    assert.equal(reason("a|b|c|d"), "malformed");
    assert.equal(reason(signGatewayIdentity(OTHER, "loi.nguyen@pebsteel.com", 1_000_000)), "bad_signature");
    const good = signGatewayIdentity(SECRET, "loi.nguyen@pebsteel.com", 1_000_000);
    assert.equal(reason(good.replace("loi.nguyen", "an.tran")), "bad_signature", "sửa email trong header thì chữ ký sai");
    assert.equal(reason(signGatewayIdentity(SECRET, "an.tran@pebsteel.com", 1_000_000)), "wrong_user");
    assert.equal(reason(signGatewayIdentity(SECRET, "loi.nguyen@pebsteel.com", 1_000_000 - MAX_SKEW_MS - 1)), "expired");
  });
});

describe("cấu hình chế độ gateway", () => {
  it("DEPLOY_MODE=gateway thiếu email chủ / khóa ký thì không chạy; mặc định là local", async () => {
    const { parseEnv } = await import("../config/env-schema.js");
    assert.equal(parseEnv({}).DEPLOY_MODE, "local");
    assert.throws(() => parseEnv({ DEPLOY_MODE: "gateway" }), /GATEWAY_OWNER_EMAIL/);
    assert.throws(() => parseEnv({ DEPLOY_MODE: "gateway", GATEWAY_OWNER_EMAIL: "a@pebsteel.com", GATEWAY_SHARED_SECRET: "ngan" }), /hex/);
    const env = parseEnv({ DEPLOY_MODE: "gateway", GATEWAY_OWNER_EMAIL: "A@Pebsteel.com", GATEWAY_SHARED_SECRET: SECRET, DASHBOARD_ALLOWED_HOSTS: "ZMCP-u3:3210, x:1" });
    assert.equal(env.GATEWAY_OWNER_EMAIL, "a@pebsteel.com");
    assert.deepEqual(env.DASHBOARD_ALLOWED_HOSTS, ["zmcp-u3:3210", "x:1"]);
  });
});
