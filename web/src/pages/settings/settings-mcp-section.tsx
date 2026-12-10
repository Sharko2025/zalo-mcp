import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { McpCallItem, McpInfoResponse, McpTokenItem } from "../../archive-api-types";
import { api, errorText } from "../../dashboard-api-client";
import { useArchiveTimeZone, useDashboardShell } from "../../layout/dashboard-shell-context";
import { useConfirmDialog } from "../../shared/confirm-dialog";
import { IconWarning } from "../../shared/dashboard-icons";
import { formatDateTime } from "../../shared/format-archive-time";
import { btnClass, ErrorNote, LoadingText } from "../../shared/ui-bits";
import { MCP_CLIENTS, mcpClientSnippet, type McpClientId } from "./mcp-client-snippets";

const OUTCOME: Record<McpCallItem["outcome"], { label: string; cls: string }> = {
  ok: { label: "✓ OK", cls: "bg-zalo-50 text-zalo-700 dark:bg-zalo-500/15" },
  tool_error: { label: "! Tool báo lỗi / từ chối", cls: "bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
  rate_limited: { label: "! Gọi quá nhanh", cls: "bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
  unauthorized: { label: "✕ Token sai", cls: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300" },
  blocked: { label: "✕ IP đang bị chặn", cls: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300" },
  error: { label: "✕ Lỗi máy chủ", cls: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300" },
};

const copy = (text: string) => navigator.clipboard?.writeText(text).catch(() => undefined);

/**
 * Cài đặt › Kết nối AI (MCP): cho Claude Code / Claude.ai / Gemini CLI / Antigravity đọc (và gửi, nếu nick đang Mở gửi tin)
 * qua HTTPS bằng token. Token chỉ hiện MỘT lần lúc tạo, kèm đoạn cấu hình cho từng ứng dụng; sau đó chỉ còn tên + đầu token.
 * Quyền gửi theo nick (Tài khoản Zalo › Chỉ đọc / Mở gửi tin), không có quyền riêng trên token.
 */
export function McpConnectionSection() {
  const tz = useArchiveTimeZone();
  const { openSettings } = useDashboardShell();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [info, setInfo] = useState<McpInfoResponse | null>(null);
  const [tokens, setTokens] = useState<McpTokenItem[]>([]);
  const [calls, setCalls] = useState<McpCallItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const [oauth, setOauth] = useState<{ enabled: boolean; url: string } | null>(null);

  const load = useCallback(() => {
    setError(null);
    Promise.all([api.mcpInfo(), api.mcpTokens(), api.mcpCalls(), api.oauthInfo()])
      .then(([i, t, c, o]) => {
        setInfo(i);
        setTokens(t.tokens);
        setCalls(c.calls);
        setOauth(o);
      })
      .catch((err: unknown) => setError(errorText(err)));
  }, []);
  useEffect(load, [load]);

  const revoke = async (t: McpTokenItem) => {
    const ok = await confirm(
      t.client
        ? {
            title: `Thu hồi kết nối "${t.name}"?`,
            message: `${t.name} sẽ không gọi được nữa. Muốn dùng lại thì bấm Connect lại trong ứng dụng đó (${t.client}).`,
            confirmLabel: "Thu hồi",
          }
        : {
            title: `Thu hồi token "${t.name}"?`,
            message: "Ứng dụng AI đang dùng token này sẽ không gọi được nữa. Không hoàn tác được; muốn dùng lại thì tạo token mới.",
            confirmLabel: "Thu hồi",
          },
    );
    if (!ok) return;
    await api.mcpRevokeToken(t.id).catch((err: unknown) => setError(errorText(err)));
    if (created?.name === t.name) setCreated(null);
    load();
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h2 className="text-[18px] font-semibold text-ink">Kết nối AI (MCP)</h2>
        <p className="text-[13.5px] text-ink-soft">
          Cho Claude.ai / Claude Desktop, ChatGPT (desktop và web), Claude Code, Gemini CLI, Antigravity đọc tin Zalo của bạn qua HTTPS (và gửi tin, nếu
          nick đang Mở gửi tin).
        </p>
      </div>
      {error && <ErrorNote message={error} onRetry={load} />}
      {!info && !error && <LoadingText />}
      {info && (
        <>
          {info.readOnly !== false && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13.5px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              <IconWarning size={18} />
              <span className="min-w-0 flex-1">
                {info.readOnly === null ? (
                  "Chưa có nick Zalo nào: AI chưa đọc được gì. Đăng nhập nick ở Tài khoản Zalo."
                ) : (
                  <>
                    Nick đang <b>Chỉ đọc</b>: mọi token chỉ đọc được. Muốn AI gửi tin: Tài khoản Zalo › Mở gửi tin.
                  </>
                )}
              </span>
              <button type="button" onClick={() => openSettings("account")} className={btnClass("secondary", "sm")}>
                Mở Tài khoản Zalo
              </button>
            </div>
          )}

          <section className="gc-card space-y-3 p-4">
            <AddressRow
              label="Địa chỉ MCP · dùng token"
              apps={oauth ? "Claude Desktop, ChatGPT Desktop, Claude Code, Gemini CLI, Antigravity" : null}
              url={info.url}
            />
            {oauth?.enabled && (
              <div className="border-t border-line pt-3">
                <AddressRow label="Địa chỉ OAuth · đăng nhập Google" isNew apps="ChatGPT web" url={oauth.url} />
                <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
                  ChatGPT web: Plugins › Add › Add custom MCP server › dán địa chỉ này vào Server URL › Authentication chọn <b>OAuth</b> › Connect › đăng
                  nhập Google và bấm <b>Cho phép</b> (ở mạng văn phòng). Không cần tạo token: kết nối tự hiện trong danh sách dưới.
                </p>
              </div>
            )}
          </section>

          {created && <CreatedTokenCard url={info.url} token={created.token} name={created.name} onDone={() => setCreated(null)} />}

          <section className="gc-card p-4">
            <div className="mb-2 flex flex-wrap items-end gap-3">
              <h3 className="mr-auto text-[15px] font-semibold text-ink">Token đang dùng ({tokens.length})</h3>
              <CreateTokenForm
                lifetimes={info.lifetimesDays}
                onCreated={(token, name) => {
                  setCreated({ token, name });
                  load();
                }}
                onError={setError}
              />
            </div>
            {tokens.length === 0 ? (
              <p className="py-3 text-[13.5px] text-ink-soft">Chưa có token nào. Đặt tên (vd "Claude Code - laptop") rồi bấm Tạo token.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-[13.5px]">
                  <thead>
                    <tr className="text-left text-[12px] text-ink-soft">
                      <th className="border-b border-line px-2 py-2 font-semibold">Tên</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">Kiểu</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">Mã</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">Dùng lần cuối</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">Hết hạn</th>
                      <th className="border-b border-line px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.map((t) => (
                      <tr key={t.id} className="border-b border-line/60">
                        <td className="px-2 py-2.5 font-medium text-ink">{t.name}</td>
                        <td className="px-2 py-2.5">
                          {t.client ? (
                            <span className="inline-block whitespace-nowrap rounded-full bg-zalo-50 px-2 py-0.5 text-[12px] font-semibold text-zalo-700 dark:bg-zalo-500/15">
                              OAuth · {t.client}
                            </span>
                          ) : (
                            <span className="text-ink-soft">Token</span>
                          )}
                        </td>
                        <td className="px-2 py-2.5 font-mono text-[12.5px] text-ink-soft">{t.prefix}</td>
                        <td className="px-2 py-2.5 text-ink-soft">{t.lastUsedAt ? formatDateTime(t.lastUsedAt, tz) : "chưa dùng"}</td>
                        <td className="px-2 py-2.5 text-ink-soft">{t.expiresAt ? formatDateTime(t.expiresAt, tz) : "Không hết hạn"}</td>
                        <td className="px-2 py-2.5 text-right">
                          <button type="button" onClick={() => void revoke(t)} className={btnClass("secondary", "sm")}>
                            Thu hồi
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="gc-card p-4">
            <div className="mb-2 flex items-center">
              <h3 className="mr-auto text-[15px] font-semibold text-ink">Nhật ký gọi MCP (gần nhất)</h3>
              <button type="button" onClick={load} className={btnClass("secondary", "sm")}>
                Làm mới
              </button>
            </div>
            {calls.length === 0 ? (
              <p className="py-3 text-[13.5px] text-ink-soft">Chưa có lần gọi nào.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-[13px]">
                  <thead>
                    <tr className="text-left text-[12px] text-ink-soft">
                      <th className="border-b border-line px-2 py-2 font-semibold">Lúc</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">Token</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">Tool</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">Kết quả</th>
                      <th className="border-b border-line px-2 py-2 font-semibold">IP</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calls.map((c, i) => (
                      <tr key={`${c.at}-${i}`} className="border-b border-line/60">
                        <td className="whitespace-nowrap px-2 py-2 text-ink-soft">{formatDateTime(c.at, tz)}</td>
                        <td className="px-2 py-2">{c.tokenName ?? "—"}</td>
                        <td className="px-2 py-2 font-mono text-[12.5px]">{c.tool ?? c.method}</td>
                        <td className="px-2 py-2">
                          <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-semibold ${OUTCOME[c.outcome].cls}`}>
                            {OUTCOME[c.outcome].label}
                          </span>
                        </td>
                        <td className="px-2 py-2 font-mono text-[12.5px] text-ink-soft">{c.ip ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-2 text-[12.5px] text-ink-soft">Chỉ ghi thời điểm, token, tool, kết quả, IP. Không ghi nội dung tin.</p>
          </section>
        </>
      )}
      {confirmDialog}
    </div>
  );
}

function AddressRow({ label, apps, url, isNew }: { label: string; apps: string | null; url: string; isNew?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="basis-full text-[13.5px] text-ink-soft">
        <b className="font-semibold text-ink">{label}</b>
        {isNew && <span className="ml-1.5 rounded-full bg-zalo-500 px-1.5 py-px text-[11px] font-semibold text-white">Mới</span>}
        {apps && <span> ({apps})</span>}
      </span>
      <code className="min-w-0 flex-1 truncate rounded-lg bg-tile px-3 py-2 text-[13px] text-ink">{url}</code>
      <button type="button" onClick={() => void copy(url)} className={btnClass("secondary", "sm")}>
        Chép
      </button>
    </div>
  );
}

function CreateTokenForm({
  lifetimes,
  onCreated,
  onError,
}: {
  lifetimes: number[];
  onCreated: (token: string, name: string) => void;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [days, setDays] = useState(lifetimes.includes(90) ? 90 : (lifetimes[0] ?? 90));
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.mcpCreateToken(name, days);
      setName("");
      onCreated(r.token, r.item.name);
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1 text-[12px] text-ink-soft">
        Tên
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="vd: Claude Code - laptop"
          className="h-9 w-56 rounded-lg border border-line bg-surface px-3 text-[13.5px] text-ink outline-none focus:border-zalo-500"
        />
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-ink-soft">
        Hạn dùng
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="h-9 rounded-lg border border-line bg-surface px-2 text-[13.5px] text-ink outline-none focus:border-zalo-500"
        >
          {lifetimes.map((d) => (
            <option key={d} value={d}>
              {d === 0 ? "Không hết hạn" : d === 365 ? "1 năm" : `${d} ngày`}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" disabled={busy || name.trim() === ""} className={btnClass("primary", "sm")}>
        {busy ? "Đang tạo..." : "Tạo token"}
      </button>
      {days === 0 && (
        <p className="m-0 basis-full text-right text-[12.5px] text-amber-700 dark:text-amber-300">
          Token không tự hết hạn: nhớ thu hồi khi không dùng nữa.
        </p>
      )}
    </form>
  );
}

/** Token vừa tạo: hiện một lần, kèm đoạn cấu hình cho từng ứng dụng AI */
function CreatedTokenCard({ url, token, name, onDone }: { url: string; token: string; name: string; onDone: () => void }) {
  const [client, setClient] = useState<McpClientId>("claude-ai");
  const current = MCP_CLIENTS.find((c) => c.id === client) ?? MCP_CLIENTS[0]!;
  const snippet = mcpClientSnippet(client, url, token);
  return (
    <section className="gc-card border-zalo-500 p-4 ring-2 ring-zalo-100 dark:ring-zalo-500/20">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-[15px] font-semibold text-ink">Token mới: “{name}”</h3>
        <span className="text-[12.5px] font-semibold text-amber-700 dark:text-amber-300">Chỉ hiện một lần. Chép và cất kỹ.</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-ink px-3 py-2 text-[12.5px] text-surface">{token}</code>
        <button type="button" onClick={() => void copy(token)} className={btnClass("primary", "sm")}>
          Chép token
        </button>
      </div>
      <div role="tablist" aria-label="Ứng dụng AI" className="mb-2 mt-4 flex flex-wrap gap-1.5">
        {MCP_CLIENTS.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={c.id === client}
            onClick={() => setClient(c.id)}
            className={c.id === client ? btnClass("primary", "sm") : btnClass("secondary", "sm")}
          >
            {c.label}
          </button>
        ))}
      </div>
      <p className="mb-1.5 whitespace-pre-line text-[12.5px] leading-relaxed text-ink-soft">{current.hint}</p>
      <div className="relative">
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-tile p-3 pr-20 text-[12.5px] leading-relaxed text-ink">{snippet}</pre>
        <button type="button" onClick={() => void copy(snippet)} className={`absolute right-2 top-2 ${btnClass("secondary", "sm")}`}>
          Chép
        </button>
      </div>
      <div className="mt-3 text-right">
        <button type="button" onClick={onDone} className={btnClass("secondary", "sm")}>
          Đã cất token, ẩn đi
        </button>
      </div>
    </section>
  );
}
