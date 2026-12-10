import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import {
  appIdentity,
  checkRedirectUri,
  ClientResolver,
  CODE_TTL_MS,
  CodeStore,
  CONSENT_TTL_SEC,
  pkceMatches,
  readConsent,
  registerClient,
  signConsent,
  uniqueTokenName,
} from "./oauth-provider.js";

const SECRET = "11".repeat(32);
const ALLOWED = ["chatgpt.com", "openai.com", "claude.ai", "claude.com"];

describe("OAuth: địa chỉ trả về + tên ứng dụng", () => {
  it("chỉ https trên tên miền cho phép (kể cả tên miền con); không user:pass, không #", () => {
    assert.deepEqual(checkRedirectUri("https://chatgpt.com/connector_platform_oauth_redirect", ALLOWED), { ok: true, host: "chatgpt.com" });
    assert.equal(checkRedirectUri("https://auth.openai.com/cb", ALLOWED).ok, true);
    for (const bad of ["http://chatgpt.com/cb", "https://chatgpt.com.evil.example/cb", "https://evilchatgpt.com/cb", "https://a:b@chatgpt.com/cb", "https://chatgpt.com/cb#x", "javascript:alert(1)", 42]) {
      assert.equal(checkRedirectUri(bad, ALLOWED).ok, false, String(bad));
    }
  });

  it("tên hiện theo tên miền trả về, không theo tên ứng dụng tự khai", () => {
    assert.deepEqual(appIdentity("chatgpt.com"), { name: "ChatGPT", host: "chatgpt.com" });
    assert.equal(appIdentity("claude.ai").name, "Claude");
  });
});

describe("OAuth: đăng ký ứng dụng (client_id có ký, không lưu)", () => {
  it("client_id đọc lại được; sửa một ký tự là hỏng; danh sách cho phép thu hẹp thì client cũ hết dùng", async () => {
    const r = registerClient(SECRET, { redirect_uris: ["https://chatgpt.com/cb"], client_name: "ChatGPT" }, ALLOWED);
    assert.ok(r.ok);
    const id = String(r.body.client_id);
    const resolver = new ClientResolver(SECRET, () => ALLOWED);
    assert.deepEqual(await resolver.resolve(id), { clientId: id, name: "ChatGPT", redirectUris: ["https://chatgpt.com/cb"], authMethod: "none" });
    assert.equal(await resolver.resolve(`${id.slice(0, -2)}xx`), null);
    assert.equal(await new ClientResolver("22".repeat(32), () => ALLOWED).resolve(id), null, "khóa khác");
    assert.equal(await new ClientResolver(SECRET, () => ["claude.ai"]).resolve(id), null);
  });

  it("từ chối: không có / quá nhiều địa chỉ trả về, grant không phải authorization_code", () => {
    assert.equal(registerClient(SECRET, {}, ALLOWED).ok, false);
    assert.equal(registerClient(SECRET, { redirect_uris: Array(6).fill("https://chatgpt.com/cb") }, ALLOWED).ok, false);
    assert.equal(registerClient(SECRET, { redirect_uris: ["https://chatgpt.com/cb"], grant_types: ["client_credentials"] }, ALLOWED).ok, false);
    assert.equal(registerClient(SECRET, null, ALLOWED).ok, false);
  });

  it("CIMD: tài liệu phải tự khai đúng client_id; không theo chuyển hướng; nhớ kết quả 10 phút", async () => {
    const url = "https://chatgpt.com/client.json";
    let calls = 0;
    let doc: Record<string, unknown> = { client_id: url, redirect_uris: ["https://chatgpt.com/cb"] };
    const resolver = new ClientResolver(SECRET, () => ALLOWED, async (_u, init) => {
      calls += 1;
      assert.equal(init.redirect, "error");
      return Response.json(doc);
    });
    assert.equal((await resolver.resolve(url, 0))?.redirectUris[0], "https://chatgpt.com/cb");
    doc = { client_id: "https://chatgpt.com/khac.json", redirect_uris: ["https://chatgpt.com/cb"] };
    assert.ok(await resolver.resolve(url, 1000), "còn trong bộ nhớ");
    assert.equal(calls, 1);
    assert.equal(await resolver.resolve(url, 11 * 60_000), null, "tải lại: client_id không khớp");
    assert.equal(await resolver.resolve("https://chatgpt.com:8443/client.json"), null, "không cổng lạ");
  });
});

describe("OAuth: PKCE, mã cấp quyền, trang đồng ý", () => {
  it("PKCE S256", () => {
    const v = "a".repeat(50);
    const c = createHash("sha256").update(v).digest("base64url");
    assert.equal(pkceMatches(v, c), true);
    assert.equal(pkceMatches("b".repeat(50), c), false);
    assert.equal(pkceMatches("ngắn", c), false);
    assert.equal(pkceMatches(undefined, c), false);
  });

  it("mã dùng một lần, hết hạn sau 60 giây", () => {
    const store = new CodeStore();
    const g = { email: "a@pebsteel.com", clientId: "c", redirectUri: "https://chatgpt.com/cb", challenge: "x", days: 90, tokenName: "ChatGPT web", appHost: "chatgpt.com", appName: "ChatGPT" };
    const code = store.issue(g, 0);
    assert.equal(store.take(code, 10)?.email, "a@pebsteel.com");
    assert.equal(store.take(code, 10), null);
    assert.equal(store.take(store.issue(g, 0), CODE_TTL_MS + 1), null);
  });

  it("liên kết trang đồng ý có ký, hết hạn sau 10 phút", () => {
    const raw = signConsent(SECRET, { e: "a@pebsteel.com", c: "c", ru: "https://chatgpt.com/cb", cc: "x", st: null, an: "ChatGPT", ah: "chatgpt.com" }, 0);
    assert.equal(readConsent(SECRET, raw, 1000)?.an, "ChatGPT");
    assert.equal(readConsent(SECRET, raw, (CONSENT_TTL_SEC + 1) * 1000), null);
    assert.equal(readConsent("22".repeat(32), raw, 1000), null);
  });

  it("tên kết nối không trùng", () => {
    assert.equal(uniqueTokenName("ChatGPT web", ["Claude Desktop"]), "ChatGPT web");
    assert.equal(uniqueTokenName("ChatGPT web", ["chatgpt web", "ChatGPT web 2"]), "ChatGPT web 3");
  });
});
