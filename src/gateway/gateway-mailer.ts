import type { DatabaseSync } from "node:sqlite";
import nodemailer from "nodemailer";
import { getSetting, setSetting } from "./gateway-store.js";
import { decryptSecret, encryptSecret } from "./signed-value.js";

/**
 * Email thông báo của gateway: Gmail SMTP (smtp.gmail.com:465) bằng app password của hộp thư helpdesk, người nhận thấy
 * tên hiển thị "Zalo MCP". App password nhập trên trang Quản trị, lưu MÃ HÓA trong gateway.db, không bao giờ trả về
 * trang (chỉ "đã lưu lúc ..."). Không ghi địa chỉ hay nội dung thư vào log.
 */
export type EmailSettingsView = {
  from: string;
  displayName: string;
  hasPassword: boolean;
  savedAt: string | null;
  recipients: string[];
  notifyRequests: boolean;
  lastTest: string | null;
};

const KEY = "email";
type Stored = Omit<EmailSettingsView, "hasPassword"> & { passwordBox: string | null };

function read(db: DatabaseSync): Stored {
  const raw = getSetting(db, KEY);
  const d: Stored = { from: "", displayName: "Zalo MCP", passwordBox: null, savedAt: null, recipients: [], notifyRequests: true, lastTest: null };
  if (!raw) return d;
  try {
    return { ...d, ...(JSON.parse(raw) as Partial<Stored>) };
  } catch {
    return d;
  }
}

export function emailSettingsView(db: DatabaseSync): EmailSettingsView {
  const { passwordBox, ...rest } = read(db);
  return { ...rest, hasPassword: passwordBox !== null };
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function saveEmailSettings(
  db: DatabaseSync,
  keyHex: string,
  input: { from: string; displayName: string; appPassword?: string; recipients: string[]; notifyRequests: boolean },
): { ok: true } | { ok: false; error: string } {
  const from = input.from.trim().toLowerCase();
  if (!EMAIL.test(from)) return { ok: false, error: "Địa chỉ gửi sai dạng" };
  const recipients = [...new Set(input.recipients.map((r) => r.trim().toLowerCase()).filter(Boolean))];
  if (recipients.some((r) => !EMAIL.test(r))) return { ok: false, error: "Có địa chỉ nhận sai dạng" };
  const cur = read(db);
  const pw = input.appPassword?.replace(/\s+/g, "");
  setSetting(
    db,
    KEY,
    JSON.stringify({
      ...cur,
      from,
      displayName: input.displayName.trim().slice(0, 60) || "Zalo MCP",
      recipients,
      notifyRequests: input.notifyRequests,
      passwordBox: pw ? encryptSecret(keyHex, pw) : cur.passwordBox,
      savedAt: pw ? new Date().toISOString() : cur.savedAt,
    } satisfies Stored),
  );
  return { ok: true };
}

export function clearEmailSettings(db: DatabaseSync): void {
  setSetting(db, KEY, null);
}

export type Mail = { to: string[]; subject: string; text: string };
export type SendMail = (m: Mail) => Promise<void>;

/** Gửi qua Gmail SMTP theo cài đặt hiện tại; chưa cài thì ném lỗi */
export function gmailSender(db: DatabaseSync, keyHex: string): SendMail {
  return async (m) => {
    const s = read(db);
    if (!s.from || !s.passwordBox) throw new Error("Chưa cài email thông báo");
    const transport = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: s.from, pass: decryptSecret(keyHex, s.passwordBox) },
    });
    await transport.sendMail({ from: { name: s.displayName, address: s.from }, to: m.to, subject: m.subject, text: m.text });
  };
}

export function markTested(db: DatabaseSync, summary: string): void {
  const cur = read(db);
  setSetting(db, KEY, JSON.stringify({ ...cur, lastTest: summary }));
}
