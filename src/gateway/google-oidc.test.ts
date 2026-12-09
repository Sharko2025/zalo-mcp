import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emailDomainAllowed, googleAuthUrl, idTokenClaims, safeNext } from "./google-oidc.js";
import { decryptSecret, encryptSecret, signValue, unsignValue } from "./signed-value.js";

const NOW = 1_800_000_000_000;
const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const good = { aud: "cid", iss: "https://accounts.google.com", exp: NOW / 1000 + 300, nonce: "n1", email_verified: true, email: "Loi@Pebsteel.com.vn", name: "Loi", hd: "pebsteel.com.vn" };

describe("đăng nhập Google (OIDC)", () => {
  it("id_token hợp lệ: email chữ thường, tên, hd", () => {
    assert.deepEqual(idTokenClaims(jwt(good), { clientId: "cid", nonce: "n1", nowMs: NOW }), { email: "loi@pebsteel.com.vn", name: "Loi", hd: "pebsteel.com.vn" });
  });

  it("từ chối: sai aud, sai iss, hết hạn, sai nonce, email chưa xác minh, thiếu email, token hỏng", () => {
    const bad = (patch: Record<string, unknown>) => idTokenClaims(jwt({ ...good, ...patch }), { clientId: "cid", nonce: "n1", nowMs: NOW });
    assert.equal(bad({ aud: "khac" }), null);
    assert.equal(bad({ iss: "https://evil.example" }), null);
    assert.equal(bad({ exp: NOW / 1000 - 1 }), null);
    assert.equal(bad({ nonce: "n2" }), null);
    assert.equal(bad({ email_verified: false }), null);
    assert.equal(bad({ email: undefined }), null);
    assert.equal(idTokenClaims("rác", { clientId: "cid", nonce: "n1", nowMs: NOW }), null);
  });

  it("chỉ tên miền công ty; đường quay lại chỉ nội bộ; URL Google có state + nonce + chọn tài khoản", () => {
    const domains = ["pebsteel.com", "pebsteel.com.vn"];
    assert.equal(emailDomainAllowed("a@pebsteel.com", domains), true);
    assert.equal(emailDomainAllowed("a@pebsteel.com.vn", domains), true);
    assert.equal(emailDomainAllowed("a@gmail.com", domains), false);
    assert.equal(emailDomainAllowed("a@evil-pebsteel.com", domains), false);
    assert.equal(safeNext("/threads/1"), "/threads/1");
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil", null]) assert.equal(safeNext(bad), "/");
    const u = new URL(googleAuthUrl({ clientId: "cid", redirectUri: "https://x/auth/callback", state: "s", nonce: "n" }));
    assert.deepEqual([u.searchParams.get("state"), u.searchParams.get("nonce"), u.searchParams.get("prompt")], ["s", "n", "select_account"]);
  });
});

describe("giá trị có ký + mã hóa bí mật", () => {
  const K = "ab".repeat(32);
  it("ký / đọc lại; sửa một ký tự, sai khóa hoặc hết hạn thì null", () => {
    const v = signValue(K, { e: "a@pebsteel.com", exp: NOW / 1000 + 60 });
    assert.deepEqual(unsignValue(K, v, NOW), { e: "a@pebsteel.com", exp: NOW / 1000 + 60 });
    assert.equal(unsignValue(K, v.slice(0, -1) + (v.endsWith("A") ? "B" : "A"), NOW), null);
    assert.equal(unsignValue("cd".repeat(32), v, NOW), null);
    assert.equal(unsignValue(K, v, NOW + 61_000), null);
    assert.equal(unsignValue(K, undefined, NOW), null);
  });
  it("mã hóa / giải mã AES-256-GCM; sai khóa thì lỗi", () => {
    const box = encryptSecret(K, "app password");
    assert.notEqual(box.includes("app password"), true);
    assert.equal(decryptSecret(K, box), "app password");
    assert.throws(() => decryptSecret("cd".repeat(32), box));
  });
});
