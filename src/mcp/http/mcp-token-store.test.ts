import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  createMcpToken,
  listMcpCalls,
  listMcpTokens,
  MAX_ACTIVE_TOKENS,
  MAX_CALL_LOG,
  NEVER_EXPIRES,
  openInstanceDb,
  recordMcpCall,
  revokeMcpToken,
  tokenInstanceId,
  verifyMcpToken,
} from "./mcp-token-store.js";

const NOW = new Date("2026-12-09T08:00:00.000Z");
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

describe("token MCP", () => {
  it("tạo: đúng dạng, chỉ lưu bản băm, trả token một lần; kiểm đúng thì ghi lần dùng cuối", () => {
    const db = openInstanceDb(":memory:");
    const r = createMcpToken(db, { instanceId: "u3", name: " Claude  Code ", days: 90, now: NOW });
    assert.ok(r.ok);
    assert.match(r.token, /^zmcp_u3_[A-Za-z0-9_-]{43}$/);
    assert.equal(tokenInstanceId(r.token), "u3");
    assert.equal(r.record.name, "Claude Code");
    assert.equal(r.record.expiresAt, later(90).toISOString());
    const stored = JSON.stringify(db.prepare("SELECT * FROM mcp_tokens").all());
    assert.ok(!stored.includes(r.token.slice(8)), "DB không chứa token gốc");

    const ok = verifyMcpToken(db, r.token, "u3", later(1));
    assert.ok(ok.ok && ok.record.lastUsedAt === later(1).toISOString());
    assert.equal(listMcpTokens(db, later(1))[0]?.lastUsedAt, later(1).toISOString());
  });

  it("từ chối: sai dạng, sai người dùng, token lạ, đã thu hồi, hết hạn", () => {
    const db = openInstanceDb(":memory:");
    const r = createMcpToken(db, { instanceId: "u3", name: "a", days: 30, now: NOW });
    assert.ok(r.ok);
    const reason = (t: string, inst = "u3", at = later(1)) => {
      const c = verifyMcpToken(db, t, inst, at);
      return c.ok ? "ok" : c.reason;
    };
    assert.equal(reason("abc"), "malformed");
    assert.equal(reason(r.token, "u4"), "malformed", "token của người khác gửi nhầm container");
    assert.equal(reason(r.token.slice(0, -1) + (r.token.endsWith("A") ? "B" : "A")), "unknown");
    assert.equal(reason(r.token, "u3", later(31)), "expired");
    assert.equal(revokeMcpToken(db, r.record.id, later(2))?.name, "a");
    assert.equal(revokeMcpToken(db, r.record.id, later(2)), null);
    assert.equal(reason(r.token), "revoked");
    assert.deepEqual(listMcpTokens(db, later(3)), []);
  });

  it("không bao giờ hết hạn: vẫn dùng được sau nhiều năm; thu hồi thì hết", () => {
    const db = openInstanceDb(":memory:");
    const r = createMcpToken(db, { instanceId: "u3", name: "Claude.ai", days: 0, now: NOW });
    assert.ok(r.ok);
    assert.equal(r.record.expiresAt, NEVER_EXPIRES);
    assert.equal(verifyMcpToken(db, r.token, "u3", later(365 * 50)).ok, true);
    assert.equal(listMcpTokens(db, later(365 * 50)).length, 1);
    revokeMcpToken(db, r.record.id, later(1));
    assert.equal(verifyMcpToken(db, r.token, "u3", later(2)).ok, false);
  });

  it("token OAuth chỉ dùng ở /mcp-oauth, token thường chỉ dùng ở /mcp", () => {
    const db = openInstanceDb(":memory:");
    const manual = createMcpToken(db, { instanceId: "u3", name: "Claude Desktop", days: 90, now: NOW });
    const oauth = createMcpToken(db, { instanceId: "u3", name: "ChatGPT web", days: 90, now: NOW, client: "ChatGPT.com" });
    assert.ok(manual.ok && oauth.ok);
    assert.equal(oauth.record.client, "chatgpt.com");
    assert.equal(manual.record.client, null);
    const reason = (t: string, via: "token" | "oauth") => {
      const c = verifyMcpToken(db, t, "u3", later(1), via);
      return c.ok ? "ok" : c.reason;
    };
    assert.equal(reason(manual.token, "token"), "ok");
    assert.equal(reason(manual.token, "oauth"), "wrong_address");
    assert.equal(reason(oauth.token, "oauth"), "ok");
    assert.equal(reason(oauth.token, "token"), "wrong_address");
    assert.equal(listMcpTokens(db, later(1)).find((t) => t.id === oauth.record.id)?.client, "chatgpt.com");
    assert.equal(createMcpToken(db, { instanceId: "u3", name: "x", days: 90, now: NOW, client: "evil host/" }).ok, false);
  });

  it("kho cũ chưa có cột client: tự thêm, token cũ thành token thường", () => {
    const file = `${process.env.TMPDIR ?? "/tmp"}/mcp-token-migrate-${process.pid}-${Date.now()}.db`;
    const old = new DatabaseSync(file);
    old.exec(
      "CREATE TABLE mcp_tokens (id INTEGER PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)",
    );
    old.prepare("INSERT INTO mcp_tokens (name, prefix, hash, created_at, expires_at) VALUES ('cũ', 'zmcp_u3_abcd…', 'h', ?, ?)").run(NOW.toISOString(), later(9).toISOString());
    old.close();
    const db = openInstanceDb(file);
    assert.equal(listMcpTokens(db, later(1))[0]?.client, null);
    db.close();
    fs.rmSync(file, { force: true });
    fs.rmSync(`${file}-wal`, { force: true });
    fs.rmSync(`${file}-shm`, { force: true });
  });

  it(`kiểm đầu vào: tên, hạn dùng; tối đa ${MAX_ACTIVE_TOKENS} token đang dùng`, () => {
    const db = openInstanceDb(":memory:");
    assert.equal(createMcpToken(db, { instanceId: "u3", name: "  ", days: 90, now: NOW }).ok, false);
    assert.equal(createMcpToken(db, { instanceId: "u3", name: "x", days: 7, now: NOW }).ok, false);
    for (let i = 0; i < MAX_ACTIVE_TOKENS; i += 1) assert.ok(createMcpToken(db, { instanceId: "u3", name: `t${i}`, days: 30, now: NOW }).ok);
    assert.equal(createMcpToken(db, { instanceId: "u3", name: "quá", days: 30, now: NOW }).ok, false);
  });

  it(`nhật ký gọi: mới nhất trước, chỉ giữ ${MAX_CALL_LOG} dòng`, () => {
    const db = openInstanceDb(":memory:");
    for (let i = 0; i < MAX_CALL_LOG + 5; i += 1) {
      recordMcpCall(db, { at: `t${i}`, tokenId: 1, tokenName: "a", method: "tools/call", tool: `tool${i}`, outcome: "ok", ip: "1.2.3.4", via: i % 2 ? "oauth" : "token" });
    }
    const calls = listMcpCalls(db, 3);
    assert.deepEqual(calls.map((c) => c.tool), [`tool${MAX_CALL_LOG + 4}`, `tool${MAX_CALL_LOG + 3}`, `tool${MAX_CALL_LOG + 2}`]);
    assert.deepEqual(calls.map((c) => c.via), ["token", "oauth", "token"]);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM mcp_calls").get() as { n: number }).n, MAX_CALL_LOG);
  });
});
