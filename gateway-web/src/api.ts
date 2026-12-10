import type { UserRow } from "../../src/gateway/gateway-admin-routes";
import type { EmailSettingsView } from "../../src/gateway/gateway-mailer";
import type { AccountRequest, LogEntry, OfficeIp } from "../../src/gateway/gateway-store";

import type { DeniedReason } from "../../src/gateway/gateway-app";
import type { ConsentInfo, OAuthErrorReason } from "../../src/gateway/oauth-routes";

export type { UserRow, EmailSettingsView, AccountRequest, LogEntry, OfficeIp, DeniedReason, ConsentInfo, OAuthErrorReason };

export type Me =
  | { signedIn: false; flash: { reason: DeniedReason; email: string | null } | null }
  | {
      signedIn: true;
      email: string;
      name: string;
      isAdmin: boolean;
      account: { status: "active" | "paused" } | null;
      request: AccountRequest | null;
    };

export type Overview = {
  me: string;
  myIp: string | null;
  version: string;
  users: UserRow[];
  requests: AccountRequest[];
  admins: Array<{ email: string; bootstrap: boolean }>;
  officeIps: OfficeIp[];
  domains: string[];
  host: { memTotalBytes: number; cpus: number } | null;
  provisionerOk: boolean;
  oauth: OAuthAdminView;
};
export type OAuthAdminView = { enabled: boolean; url: string; allowedHosts: string[] };
export type ConsentResult = { redirect: string; tokenName?: string; expiresAt?: string | null };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", ...init.headers } });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Lỗi ${res.status}`);
  return data as T;
}
const post = <T>(path: string, body: unknown = {}) => request<T>(path, { method: "POST", body: JSON.stringify(body) });
const enc = encodeURIComponent;

export const api = {
  me: () => request<Me>("/gw/api/me"),
  requestAccount: (note: string) => post<{ ok: true }>("/gw/api/request", { note }),
  overview: () => request<Overview>("/gw/api/admin/overview"),
  addUser: (email: string, admin: boolean) => post("/gw/api/admin/users", { email, admin }),
  approve: (id: number, admin: boolean) => post(`/gw/api/admin/requests/${id}/approve`, { admin }),
  reject: (id: number, reason: string) => post(`/gw/api/admin/requests/${id}/reject`, { reason }),
  userAction: (email: string, action: "pause" | "resume" | "restart" | "revoke-tokens") => post(`/gw/api/admin/users/${enc(email)}/${action}`),
  deleteUser: (email: string, confirm: string, deleteData: boolean) => post(`/gw/api/admin/users/${enc(email)}/delete`, { confirm, deleteData }),
  addAdmin: (email: string) => post("/gw/api/admin/admins", { email }),
  removeAdmin: (email: string) => post("/gw/api/admin/admins/remove", { email }),
  addIp: (text: string, label: string) => post("/gw/api/admin/office-ips", { text, label }),
  removeIp: (text: string) => post("/gw/api/admin/office-ips/remove", { text }),
  log: (kind: string | null) => request<{ entries: LogEntry[] }>(`/gw/api/admin/log${kind ? `?kind=${kind}` : ""}`),
  email: () => request<EmailSettingsView>("/gw/api/admin/email"),
  saveEmail: (b: { from: string; displayName: string; appPassword?: string; recipients: string[]; notifyRequests: boolean }) =>
    post<EmailSettingsView>("/gw/api/admin/email", b),
  testEmail: () => post<EmailSettingsView>("/gw/api/admin/email/test"),
  clearEmail: () => post<EmailSettingsView>("/gw/api/admin/email/clear"),
  setOauth: (enabled: boolean) => post<OAuthAdminView>("/gw/api/admin/oauth", { enabled }),
  consent: (r: string) => request<ConsentInfo>(`/gw/api/oauth/consent?r=${enc(r)}`),
  answerConsent: (r: string, allow: boolean, days: number) => post<ConsentResult>("/gw/api/oauth/consent", { r, allow, days }),
};

export const fmtBytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1).replace(".", ",")} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.round(b / 1e3)} KB`);
export const fmtTime = (iso: string) => new Date(iso).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
