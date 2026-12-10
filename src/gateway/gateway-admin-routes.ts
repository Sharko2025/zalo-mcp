import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import type { HostStats, InstanceStats } from "../provisioner/provisioner-core.js";
import type { InstanceCall } from "./gateway-app.js";
import type { GatewayEnv } from "./gateway-env.js";
import { clearEmailSettings, emailSettingsView, markTested, saveEmailSettings, type SendMail } from "./gateway-mailer.js";
import {
  addAdmin,
  addOfficeIp,
  deleteUser,
  getUser,
  insertUser,
  isAdmin,
  listAdmins,
  listLog,
  listOfficeIps,
  listUsers,
  log,
  LOG_KINDS,
  nextInstanceId,
  oauthEnabled,
  setOauthEnabled,
  pendingRequests,
  rejectRequest,
  removeAdmin,
  removeOfficeIp,
  setUserStatus,
  type GatewayUser,
  type LogKind,
} from "./gateway-store.js";
import type { ProvisionerClient } from "./provisioner-client.js";
import { encryptSecret } from "./signed-value.js";

/**
 * API của trang Quản trị (/gw/api/admin/*). Chỉ admin; mọi thao tác ghi nhật ký. Admin quản lý tài khoản + container,
 * không có đường nào đọc tin nhắn của người dùng (chỉ tên nick, Chỉ đọc / Mở gửi tin, số token - lấy qua API của container).
 */
export type UserRow = {
  email: string;
  instanceId: string;
  status: "active" | "paused";
  isAdmin: boolean;
  nick: string | null;
  readOnly: boolean | null;
  tokens: number | null;
  /** Trong số token đang dùng: bao nhiêu là kết nối OAuth (ChatGPT web...) */
  oauthTokens: number | null;
  stats: InstanceStats | null;
  createdAt: string;
};

export function adminRoutes(o: {
  env: GatewayEnv;
  db: DatabaseSync;
  keyHex: string;
  provisioner: ProvisionerClient;
  sendMail: SendMail;
  /** Email admin đang thao tác; null = không phải admin */
  actor: (c: Context) => string | null;
  clientIp: (c: Context) => string | null;
  instanceCall: InstanceCall;
  version: string;
}): Hono {
  const { db, env } = o;
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (!o.actor(c)) return c.json({ error: "Chỉ admin" }, 403);
    await next();
  });
  /** Admin đang thao tác (middleware trên đã bảo đảm có) */
  const me = (c: Context) => o.actor(c) ?? "?";
  const body = async (c: Context) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const audit = (c: Context, text: string) => log(db, "admin", me(c), text);
  const fail = (c: Context, error: string, status: 400 | 404 | 409 | 502 = 400) => c.json({ error }, status);

  /** Tên nick, Chỉ đọc, số token của một người (hỏi container; container tắt thì null) */
  async function instanceSummary(u: GatewayUser): Promise<Pick<UserRow, "nick" | "readOnly" | "tokens" | "oauthTokens">> {
    if (u.status !== "active") return { nick: null, readOnly: null, tokens: null, oauthTokens: null };
    try {
      const [session, tokens] = await Promise.all([
        o.instanceCall<{ account: { displayName: string | null; readOnly: boolean } | null }>(u, "/api/session"),
        o.instanceCall<{ tokens: Array<{ client?: string | null }> }>(u, "/api/mcp/tokens"),
      ]);
      return {
        nick: session.account?.displayName ?? null,
        readOnly: session.account ? session.account.readOnly : null,
        tokens: tokens.tokens.length,
        oauthTokens: tokens.tokens.filter((t) => t.client).length,
      };
    } catch {
      return { nick: null, readOnly: null, tokens: null, oauthTokens: null };
    }
  }

  app.get("/overview", async (c) => {
    let host: HostStats | null = null;
    try {
      host = await o.provisioner.stats();
    } catch {
      host = null;
    }
    const users = listUsers(db);
    const rows: UserRow[] = await Promise.all(
      users.map(async (u) => ({
        email: u.email,
        instanceId: u.instanceId,
        status: u.status,
        isAdmin: isAdmin(db, u.email, env.BOOTSTRAP_ADMINS),
        ...(await instanceSummary(u)),
        stats: host?.instances.find((i) => i.id === u.instanceId) ?? null,
        createdAt: u.createdAt,
      })),
    );
    return c.json({
      me: me(c),
      myIp: o.clientIp(c),
      version: o.version,
      users: rows,
      requests: pendingRequests(db),
      admins: listAdmins(db, env.BOOTSTRAP_ADMINS),
      officeIps: listOfficeIps(db),
      domains: env.ALLOWED_EMAIL_DOMAINS,
      host: host ? { memTotalBytes: host.memTotalBytes, cpus: host.cpus } : null,
      provisionerOk: host !== null,
      oauth: oauthView(),
    });
  });

  // ---------- Kết nối OAuth (ChatGPT web) ----------
  const oauthView = () => ({ enabled: oauthEnabled(db), url: `${env.PUBLIC_URL}/mcp-oauth`, allowedHosts: env.OAUTH_ALLOWED_HOSTS });
  app.post("/oauth", async (c) => {
    const b = await body(c);
    if (typeof b.enabled !== "boolean") return fail(c, "Cần enabled: true/false");
    setOauthEnabled(db, b.enabled);
    audit(c, b.enabled ? "Bật kết nối OAuth (ChatGPT web)" : "Tắt kết nối OAuth (ChatGPT web): token OAuth đang có thôi dùng được");
    return c.json(oauthView());
  });

  /** Tạo tài khoản: provisioner tạo container, gateway cất khóa ký (mã hóa) */
  async function createAccount(c: Context, rawEmail: string, makeAdmin: boolean) {
    const email = rawEmail.trim().toLowerCase();
    const domain = email.split("@")[1] ?? "";
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || !env.ALLOWED_EMAIL_DOMAINS.includes(domain)) return fail(c, "Chỉ tạo tài khoản cho email công ty");
    if (getUser(db, email)) return fail(c, "Email này đã có tài khoản", 409);
    const instanceId = nextInstanceId(db);
    try {
      const { secretHex } = await o.provisioner.create(instanceId, email);
      insertUser(db, { email, instanceId, secretBox: encryptSecret(o.keyHex, secretHex) });
    } catch (err) {
      return fail(c, `Không tạo được container: ${err instanceof Error ? err.message : "lỗi"}`, 502);
    }
    if (makeAdmin) addAdmin(db, email, env.ALLOWED_EMAIL_DOMAINS);
    audit(c, `Tạo tài khoản ${email} (${instanceId})${makeAdmin ? ", cấp quyền admin" : ""}`);
    return c.json({ ok: true, instanceId });
  }

  app.post("/users", async (c) => {
    const b = await body(c);
    return createAccount(c, str(b.email), b.admin === true);
  });

  app.post("/requests/:id/approve", async (c) => {
    const b = await body(c);
    const req = pendingRequests(db).find((r) => r.id === Number(c.req.param("id")));
    if (!req) return fail(c, "Không có yêu cầu này", 404);
    return createAccount(c, req.email, b.admin === true);
  });

  app.post("/requests/:id/reject", async (c) => {
    const b = await body(c);
    const req = rejectRequest(db, Number(c.req.param("id")), str(b.reason));
    if (!req) return fail(c, "Không có yêu cầu này", 404);
    audit(c, `Từ chối yêu cầu của ${req.email}`);
    return c.json({ ok: true });
  });

  const withUser = (handler: (c: Context, u: GatewayUser) => Promise<Response>) => async (c: Context) => {
    const u = getUser(db, decodeURIComponent(c.req.param("email") ?? ""));
    return u ? handler(c, u) : fail(c, "Không có người dùng này", 404);
  };
  const provisionAction = async (c: Context, label: string, f: () => Promise<void>) => {
    try {
      await f();
    } catch (err) {
      return fail(c, `${label} lỗi: ${err instanceof Error ? err.message : "lỗi"}`, 502);
    }
    audit(c, label);
    return c.json({ ok: true });
  };

  app.post(
    "/users/:email/pause",
    withUser((c, u) =>
      provisionAction(c, `Tạm dừng ${u.email}`, async () => {
        await o.provisioner.stop(u.instanceId);
        setUserStatus(db, u.email, "paused");
      }),
    ),
  );
  app.post(
    "/users/:email/resume",
    withUser((c, u) =>
      provisionAction(c, `Chạy lại ${u.email}`, async () => {
        await o.provisioner.start(u.instanceId);
        setUserStatus(db, u.email, "active");
      }),
    ),
  );
  app.post("/users/:email/restart", withUser((c, u) => provisionAction(c, `Khởi động lại ${u.email}`, () => o.provisioner.restart(u.instanceId))));
  app.post(
    "/users/:email/revoke-tokens",
    withUser((c, u) =>
      provisionAction(c, `Thu hồi mọi token MCP của ${u.email}`, async () => {
        const { tokens } = await o.instanceCall<{ tokens: Array<{ id: number }> }>(u, "/api/mcp/tokens");
        for (const t of tokens) await o.instanceCall(u, `/api/mcp/tokens/${t.id}/revoke`, { method: "POST", body: {} });
      }),
    ),
  );
  app.post(
    "/users/:email/delete",
    withUser(async (c, u) => {
      const b = await body(c);
      if (str(b.confirm).trim().toLowerCase() !== u.email) return fail(c, "Gõ lại đúng email để xác nhận");
      const deleteData = b.deleteData === true;
      return provisionAction(c, `Xóa người dùng ${u.email}${deleteData ? " và XÓA DỮ LIỆU" : " (giữ dữ liệu)"}`, async () => {
        await o.provisioner.remove(u.instanceId, deleteData);
        deleteUser(db, u.email);
      });
    }),
  );

  // ---------- Admin ----------
  app.post("/admins", async (c) => {
    const email = str((await body(c)).email);
    const r = addAdmin(db, email, env.ALLOWED_EMAIL_DOMAINS);
    if (!r.ok) return fail(c, r.error);
    audit(c, `Cấp quyền admin cho ${email.trim().toLowerCase()}`);
    return c.json({ ok: true });
  });
  app.post("/admins/remove", async (c) => {
    const email = str((await body(c)).email);
    const r = removeAdmin(db, email, me(c), env.BOOTSTRAP_ADMINS);
    if (!r.ok) return fail(c, r.error);
    audit(c, `Bỏ quyền admin của ${email.toLowerCase()}`);
    return c.json({ ok: true });
  });

  // ---------- IP văn phòng ----------
  app.post("/office-ips", async (c) => {
    const b = await body(c);
    const r = addOfficeIp(db, str(b.text), str(b.label));
    if (!r.ok) return fail(c, r.error);
    audit(c, `Thêm IP văn phòng ${str(b.text).trim()}${str(b.label) ? ` (${str(b.label).trim()})` : ""}`);
    return c.json({ ok: true });
  });
  app.post("/office-ips/remove", async (c) => {
    const text = str((await body(c)).text);
    const r = removeOfficeIp(db, text, o.clientIp(c));
    if (!r.ok) return fail(c, r.error);
    audit(c, `Xóa IP văn phòng ${text}`);
    return c.json({ ok: true });
  });

  // ---------- Nhật ký ----------
  app.get("/log", (c) => {
    const k = c.req.query("kind");
    const kind = LOG_KINDS.includes(k as LogKind) ? (k as LogKind) : null;
    return c.json({ entries: listLog(db, kind, 200) });
  });

  // ---------- Email thông báo ----------
  app.get("/email", (c) => c.json(emailSettingsView(db)));
  app.post("/email", async (c) => {
    const b = await body(c);
    const r = saveEmailSettings(db, o.keyHex, {
      from: str(b.from),
      displayName: str(b.displayName),
      appPassword: str(b.appPassword) || undefined,
      recipients: Array.isArray(b.recipients) ? b.recipients.map(String) : [],
      notifyRequests: b.notifyRequests !== false,
    });
    if (!r.ok) return fail(c, r.error);
    audit(c, str(b.appPassword) ? "Lưu cài đặt email (đổi app password)" : "Lưu cài đặt email");
    return c.json(emailSettingsView(db));
  });
  app.post("/email/test", async (c) => {
    const to = me(c);
    try {
      await o.sendMail({ to: [to], subject: "Zalo MCP: thư thử", text: "Cài đặt email thông báo của Zalo MCP hoạt động." });
    } catch (err) {
      markTested(db, `✕ ${new Date().toISOString()} lỗi`);
      return fail(c, `Gửi thử lỗi: ${err instanceof Error ? err.message : "lỗi"}`, 502);
    }
    markTested(db, `✓ ${new Date().toISOString()} tới ${to}`);
    return c.json(emailSettingsView(db));
  });
  app.post("/email/clear", (c) => {
    clearEmailSettings(db);
    audit(c, "Xóa cài đặt email");
    return c.json(emailSettingsView(db));
  });

  app.all("*", (c) => fail(c, "Không có route này", 404));
  return app;
}
