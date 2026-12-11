import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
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

/** Màu của hai cách kết nối: ① OAuth xanh lá, ② Token xanh dương (khác cả độ sáng, không chỉ sắc); off = IT đang tắt */
const TONE = {
  oauth: {
    border: "border-emerald-200 dark:border-emerald-500/30",
    head: "border-emerald-100 bg-emerald-50 dark:border-emerald-500/20 dark:bg-emerald-500/10",
    card: "bg-emerald-50 dark:bg-emerald-500/10",
    dot: "bg-emerald-700",
    chip: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
    text: "text-emerald-800 dark:text-emerald-300",
  },
  token: {
    border: "border-zalo-200 dark:border-zalo-500/30",
    head: "border-zalo-100 bg-zalo-50 dark:border-zalo-500/20 dark:bg-zalo-500/10",
    card: "bg-zalo-50 dark:bg-zalo-500/10",
    dot: "bg-zalo-600",
    chip: "bg-zalo-100 text-zalo-700 dark:bg-zalo-500/20 dark:text-zalo-200",
    text: "text-zalo-700 dark:text-zalo-200",
  },
  off: {
    border: "border-line",
    head: "border-line bg-tile",
    card: "bg-tile",
    dot: "bg-slate-500",
    chip: "bg-tile text-ink-soft",
    text: "text-ink-soft",
  },
} as const;
type Tone = keyof typeof TONE;

const TOKEN_APPS = ["Claude Desktop", "ChatGPT Desktop", "Claude Code", "Gemini CLI", "Antigravity"];

const copy = (text: string) => navigator.clipboard?.writeText(text).catch(() => undefined);

/**
 * Cài đặt › Kết nối AI (MCP), theo mockup đã duyệt: hai cách kết nối tách hẳn nhau.
 * - ① Đăng nhập (OAuth) cho ChatGPT web: địa chỉ /mcp-oauth, các bước trong ChatGPT, bảng kết nối (không có nút tạo: kết
 *   nối do ChatGPT tạo khi người dùng bấm Cho phép). Chỉ có khi chạy sau gateway; IT tắt thì phần này mờ đi.
 * - ② Token cho app trên máy / dòng lệnh: địa chỉ /mcp, tạo token (hiện MỘT lần kèm hướng dẫn từng app), bảng token.
 * - Nhật ký gọi dùng chung, lọc theo ① / ②. Quyền gửi theo nick (Chỉ đọc / Mở gửi tin), áp cho cả hai.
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
  const oauthRef = useRef<HTMLElement>(null);
  const tokenRef = useRef<HTMLElement>(null);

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
            message: `${t.name} (${t.client}) sẽ không gọi được nữa. Muốn dùng lại: bấm Connect lại trong ứng dụng đó và Cho phép.`,
            confirmLabel: "Thu hồi",
          }
        : {
            title: `Thu hồi token "${t.name}"?`,
            message: "App đang dùng token này sẽ không gọi được nữa. Không hoàn tác được; muốn dùng lại thì tạo token mới và dán lại vào app.",
            confirmLabel: "Thu hồi",
          },
    );
    if (!ok) return;
    await api.mcpRevokeToken(t.id).catch((err: unknown) => setError(errorText(err)));
    if (created?.name === t.name) setCreated(null);
    load();
  };

  const oauthTokens = tokens.filter((t) => t.client);
  const plainTokens = tokens.filter((t) => !t.client);
  /** Chạy sau gateway (có OAuth) thì hiện đủ hai cách; chạy riêng trên máy chỉ có token */
  const twoWays = oauth !== null;
  const goTo = (ref: RefObject<HTMLElement | null>) => ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h2 className="text-[18px] font-semibold text-ink">Kết nối AI (MCP)</h2>
        <p className="text-[13.5px] text-ink-soft">
          Cho ứng dụng AI đọc tin Zalo của bạn (và gửi tin, nếu nick đang Mở gửi tin).{twoWays ? " Có hai cách kết nối, tùy ứng dụng bạn dùng." : ""}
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
                    Nick đang <b>Chỉ đọc</b>: {twoWays ? <>cả <N n={1} /> và <N n={2} /></> : "mọi token"} chỉ đọc được, không gửi tin. Muốn AI gửi tin: Tài khoản Zalo › Mở gửi tin.
                  </>
                )}
              </span>
              <button type="button" onClick={() => openSettings("account")} className={btnClass("secondary", "sm")}>
                Mở Tài khoản Zalo
              </button>
            </div>
          )}

          {oauth && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <WayCard
                  tone={oauth.enabled ? "oauth" : "off"}
                  num={1}
                  title="Đăng nhập (OAuth)"
                  count={oauth.enabled ? `${oauthTokens.length} kết nối` : "Đang tắt"}
                  forWhom="Cho ChatGPT trên web (chatgpt.com)"
                  desc="Không cần token. Bấm Connect trong ChatGPT, đăng nhập Google, bấm Cho phép."
                  onClick={() => goTo(oauthRef)}
                />
                <WayCard
                  tone="token"
                  num={2}
                  title="Token"
                  count={`${plainTokens.length} token`}
                  forWhom="Cho app cài trên máy và dòng lệnh"
                  desc={`${TOKEN_APPS.join(", ")}. Tạo token rồi dán vào app.`}
                  onClick={() => goTo(tokenRef)}
                />
              </div>
              <p className="-mt-1 text-[12.5px] text-ink-soft">
                Chưa biết chọn cách nào? Dùng ChatGPT trong trình duyệt: cách <N n={1} />. Mọi ứng dụng khác: cách <N n={2} />.
              </p>
              <OAuthPart sectionRef={oauthRef} oauth={oauth} tokens={oauthTokens} tz={tz} onRevoke={(t) => void revoke(t)} onGoToken={() => goTo(tokenRef)} />
            </>
          )}

          <Part
            sectionRef={tokenRef}
            tone="token"
            num={twoWays ? 2 : null}
            title="Kết nối bằng token"
            chips={TOKEN_APPS}
            sub="Mỗi app một token. Token chỉ hiện một lần lúc tạo, kèm hướng dẫn dán cho từng app."
          >
            {created && (
              <CreatedTokenCard url={info.url} token={created.token} name={created.name} pointToOauth={twoWays} onDone={() => setCreated(null)} />
            )}
            <AddressRow label="Địa chỉ MCP" url={info.url} />
            <CreateTokenForm
              lifetimes={info.lifetimesDays}
              onCreated={(token, name) => {
                setCreated({ token, name });
                load();
              }}
              onError={setError}
            />
            <div className="space-y-1.5">
              <h4 className="text-[13.5px] font-semibold text-ink">Token đang dùng ({plainTokens.length})</h4>
              {plainTokens.length === 0 ? (
                <Empty title="Chưa có token nào" text='Đặt tên theo app và máy (vd "Claude Desktop - laptop"), chọn hạn dùng, bấm Tạo token.' />
              ) : (
                <TokenTable kind="token" rows={plainTokens} tz={tz} onRevoke={(t) => void revoke(t)} />
              )}
              <p className="text-[12.5px] text-ink-soft">Mất token: thu hồi token cũ rồi tạo token mới. Token không tự hết hạn thì nhớ thu hồi khi thôi dùng.</p>
            </div>
          </Part>

          <CallLog calls={calls} tz={tz} filterable={twoWays} onRefresh={load} />
        </>
      )}
      {confirmDialog}
    </div>
  );
}

function WayCard(p: { tone: Tone; num: number; title: string; count: string; forWhom: string; desc: string; onClick: () => void }) {
  const t = TONE[p.tone];
  return (
    <button type="button" onClick={p.onClick} className={`flex flex-col gap-1.5 rounded-xl border p-4 text-left transition-shadow hover:shadow-sm ${t.border} ${t.card}`}>
      <span className="flex w-full items-center gap-2.5">
        <Dot tone={p.tone} num={p.num} />
        <b className="text-[15.5px] text-ink">{p.title}</b>
        <span className={`ml-auto text-[12.5px] font-semibold ${t.text}`}>{p.count}</span>
      </span>
      <span className="text-[13.5px] font-semibold text-ink">{p.forWhom}</span>
      <span className="text-[13px] leading-relaxed text-ink-soft">{p.desc}</span>
      <span className={`text-[13px] font-semibold ${t.text}`}>
        Xem phần <N n={p.num} tone={p.tone} /> ↓
      </span>
    </button>
  );
}

/** Số cách kết nối nhỏ, nằm trong dòng chữ (thay ký tự ① ②: nhiều font vẽ quá nhỏ) */
function N({ n, tone }: { n: number; tone?: Tone }) {
  const t = tone ?? (n === 1 ? "oauth" : "token");
  return (
    <span
      className={`inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full align-[-3px] text-[10.5px] font-bold leading-none text-white ${TONE[t].dot}`}
      aria-label={`cách ${n}`}
    >
      {n}
    </span>
  );
}

function Dot({ tone, num }: { tone: Tone; num: number }) {
  return (
    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[14px] font-bold text-white ${TONE[tone].dot}`} aria-hidden="true">
      {num}
    </span>
  );
}

function Part(p: {
  sectionRef?: RefObject<HTMLElement | null>;
  tone: Tone;
  num: number | null;
  title: string;
  chips: string[];
  sub: ReactNode;
  badge?: string;
  children: ReactNode;
}) {
  const t = TONE[p.tone];
  return (
    <section ref={p.sectionRef} className={`scroll-mt-4 overflow-hidden rounded-2xl border bg-surface ${t.border}`}>
      <div className={`flex flex-wrap items-center gap-2 border-b px-4 py-3 ${t.head}`}>
        {p.num !== null && <Dot tone={p.tone} num={p.num} />}
        <h3 className="text-[16px] font-semibold text-ink">{p.title}</h3>
        {p.chips.map((c) => (
          <span key={c} className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${t.chip}`}>
            {c}
          </span>
        ))}
        {p.badge && <span className="ml-auto rounded-full bg-surface px-2.5 py-0.5 text-[12px] font-semibold text-ink-soft">{p.badge}</span>}
        <p className="basis-full text-[13px] leading-relaxed text-ink-soft">{p.sub}</p>
      </div>
      <div className="space-y-4 p-4">{p.children}</div>
    </section>
  );
}

const OAUTH_STEPS: ReactNode[] = [
  <>Plugins › Add › Add custom MCP server</>,
  <>
    Dán địa chỉ trên vào Server URL, Authentication chọn <b>OAuth</b>, bấm Connect
  </>,
  <>Đăng nhập Google bằng email công ty (ở mạng văn phòng)</>,
  <>
    Chọn hạn dùng, bấm <b>Cho phép</b>. Kết nối hiện ở bảng dưới
  </>,
];

function OAuthPart(p: {
  sectionRef: RefObject<HTMLElement | null>;
  oauth: { enabled: boolean; url: string };
  tokens: McpTokenItem[];
  tz: string;
  onRevoke: (t: McpTokenItem) => void;
  onGoToken: () => void;
}) {
  const on = p.oauth.enabled;
  return (
    <Part
      sectionRef={p.sectionRef}
      tone={on ? "oauth" : "off"}
      num={1}
      title="Kết nối bằng đăng nhập (OAuth)"
      chips={["ChatGPT web"]}
      badge={on ? undefined : "Đang tắt"}
      sub={on ? "Không cần tạo token. Liên kết lần đầu ở mạng văn phòng, sau đó ChatGPT dùng được ở mọi nơi." : "IT đang tắt cách kết nối này."}
    >
      {on ? (
        <>
          <AddressRow label="Địa chỉ OAuth" url={p.oauth.url} />
          <div className="space-y-1.5">
            <h4 className="text-[13.5px] font-semibold text-ink">Cách kết nối trong ChatGPT</h4>
            <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {OAUTH_STEPS.map((s, i) => (
                <li key={i} className="space-y-1 rounded-xl border border-line p-3">
                  <b className={`block text-[12.5px] ${TONE.oauth.text}`}>Bước {i + 1}</b>
                  <span className="block text-[13px] leading-snug text-ink">{s}</span>
                </li>
              ))}
            </ol>
          </div>
        </>
      ) : (
        <div className="space-y-2 text-[13.5px] leading-relaxed text-ink-soft">
          <p>ChatGPT web tạm thời không gọi được Zalo MCP; các kết nối OAuth đang có sẽ chạy lại khi IT bật.</p>
          <p>
            Cần dùng ngay: dùng cách <N n={2} /> Token với ChatGPT Desktop, hoặc liên hệ IT.
          </p>
          <button type="button" onClick={p.onGoToken} className={btnClass("secondary", "sm")}>
            Đến <N n={2} /> Token
          </button>
        </div>
      )}
      {(on || p.tokens.length > 0) && (
        <div className={`space-y-1.5 ${on ? "" : "opacity-60"}`}>
          <h4 className="text-[13.5px] font-semibold text-ink">Kết nối đang có ({p.tokens.length})</h4>
          {p.tokens.length === 0 ? (
            <Empty title="Chưa kết nối ứng dụng nào" text="Làm 4 bước ở trên trong ChatGPT. Bấm Cho phép xong, kết nối tự hiện ở đây." />
          ) : (
            <TokenTable kind="oauth" rows={p.tokens} tz={p.tz} onRevoke={p.onRevoke} />
          )}
          {on && (
            <p className="text-[12.5px] text-ink-soft">Hết hạn thì ChatGPT tự mở lại trang đăng nhập. Thu hồi thì ChatGPT không gọi được nữa cho tới khi bấm Connect lại.</p>
          )}
        </div>
      )}
    </Part>
  );
}

function AddressRow({ label, url }: { label: string; url: string }) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-[13.5px] font-semibold text-ink">{label}</h4>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-tile px-3 py-2 text-[13px] text-ink">{url}</code>
        <button type="button" onClick={() => void copy(url)} className={btnClass("secondary", "sm")}>
          Chép
        </button>
      </div>
    </div>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-line px-4 py-5 text-center">
      <p className="text-[14px] font-semibold text-ink">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-ink-soft">{text}</p>
    </div>
  );
}

function TokenTable({ kind, rows, tz, onRevoke }: { kind: "oauth" | "token"; rows: McpTokenItem[]; tz: string; onRevoke: (t: McpTokenItem) => void }) {
  const th = "border-b border-line px-2.5 py-2 font-semibold";
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full min-w-[600px] border-collapse text-[13.5px]">
        <thead>
          <tr className="text-left text-[12px] text-ink-soft">
            <th scope="col" className={th}>
              Tên
            </th>
            <th scope="col" className={th}>
              {kind === "oauth" ? "Ứng dụng" : "Mã"}
            </th>
            <th scope="col" className={th}>
              {kind === "oauth" ? "Liên kết lúc" : "Tạo lúc"}
            </th>
            <th scope="col" className={th}>
              Hết hạn
            </th>
            <th scope="col" className={th}>
              Dùng gần nhất
            </th>
            <th scope="col" className={th}>
              <span className="sr-only">Thao tác</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id} className="border-b border-line/60 last:border-b-0">
              <td className="px-2.5 py-2.5 font-medium text-ink">{t.name}</td>
              <td className="px-2.5 py-2.5">
                {kind === "oauth" ? (
                  <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-semibold ${TONE.oauth.chip}`}>{t.client}</span>
                ) : (
                  <span className="font-mono text-[12.5px] text-ink-soft">{t.prefix}</span>
                )}
              </td>
              <td className="px-2.5 py-2.5 text-ink-soft">{formatDateTime(t.createdAt, tz)}</td>
              <td className="px-2.5 py-2.5 text-ink-soft">{t.expiresAt ? formatDateTime(t.expiresAt, tz) : "Không hết hạn"}</td>
              <td className="px-2.5 py-2.5 text-ink-soft">{t.lastUsedAt ? formatDateTime(t.lastUsedAt, tz) : "chưa dùng"}</td>
              <td className="px-2.5 py-2.5 text-right">
                <button type="button" onClick={() => onRevoke(t)} className={btnClass("secondary", "sm")}>
                  Thu hồi
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Via = "oauth" | "token";

function CallLog({ calls, tz, filterable, onRefresh }: { calls: McpCallItem[]; tz: string; filterable: boolean; onRefresh: () => void }) {
  const [only, setOnly] = useState<Via | null>(null);
  const shown = only ? calls.filter((c) => c.via === only) : calls;
  const chip = (value: Via | null, label: ReactNode, cls: string) => (
    <button
      type="button"
      aria-pressed={only === value}
      onClick={() => setOnly(value)}
      className={`inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold ${only === value ? "bg-ink text-surface" : cls}`}
    >
      {label}
    </button>
  );
  return (
    <section className="gc-card p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-[15px] font-semibold text-ink">Nhật ký gọi MCP (gần nhất)</h3>
        {filterable && (
          <div role="group" aria-label="Lọc theo cách kết nối" className="flex gap-1.5">
            {chip(null, "Tất cả", "bg-tile text-ink")}
            {chip("oauth", <><N n={1} /> OAuth</>, TONE.oauth.chip)}
            {chip("token", <><N n={2} /> Token</>, TONE.token.chip)}
          </div>
        )}
        <button type="button" onClick={onRefresh} className={btnClass("secondary", "sm")}>
          Làm mới
        </button>
      </div>
      {shown.length === 0 ? (
        <p className="py-3 text-[13.5px] text-ink-soft">{only ? "Chưa có lần gọi nào theo cách này." : "Chưa có lần gọi nào."}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-[12px] text-ink-soft">
                {["Lúc", "Kết nối", "Tool", "Kết quả", "IP"].map((h) => (
                  <th key={h} scope="col" className="border-b border-line px-2 py-2 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((c, i) => (
                <tr key={`${c.at}-${i}`} className="border-b border-line/60">
                  <td className="whitespace-nowrap px-2 py-2 text-ink-soft">{formatDateTime(c.at, tz)}</td>
                  <td className="px-2 py-2">
                    <span className="flex items-center gap-1.5">
                      {filterable && c.via && (
                        <span title={c.via === "oauth" ? "Cách 1: OAuth (/mcp-oauth)" : "Cách 2: Token (/mcp)"} className="inline-flex">
                          <N n={c.via === "oauth" ? 1 : 2} />
                        </span>
                      )}
                      {c.tokenName ?? "—"}
                    </span>
                  </td>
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
      <p className="mt-2 text-[12.5px] text-ink-soft">Chỉ ghi thời điểm, kết nối, tool, kết quả, IP. Không ghi nội dung tin.</p>
    </section>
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
    <form onSubmit={(e) => void submit(e)} className="space-y-2 rounded-xl border border-line bg-tile/50 p-3">
      <h4 className="text-[13.5px] font-semibold text-ink">Tạo token mới</h4>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-[12px] text-ink-soft">
          Tên (để nhận ra app nào dùng)
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder="vd: Claude Desktop - laptop"
            className="h-9 rounded-lg border border-line bg-surface px-3 text-[13.5px] text-ink outline-none focus:border-zalo-500"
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
      </div>
      {days === 0 && <p className="text-[12.5px] text-amber-700 dark:text-amber-300">Token không tự hết hạn: nhớ thu hồi khi không dùng nữa.</p>}
    </form>
  );
}

/** Token vừa tạo: hiện một lần, kèm hướng dẫn dán cho từng app */
function CreatedTokenCard({ url, token, name, pointToOauth, onDone }: { url: string; token: string; name: string; pointToOauth: boolean; onDone: () => void }) {
  const [client, setClient] = useState<McpClientId>("claude-ai");
  const current = MCP_CLIENTS.find((c) => c.id === client) ?? MCP_CLIENTS[0]!;
  const snippet = mcpClientSnippet(client, url, token);
  return (
    <div className="space-y-3 rounded-xl border-2 border-zalo-500 p-4 ring-4 ring-zalo-50 dark:ring-zalo-500/15">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="mr-auto text-[15px] font-semibold text-ink">Token mới: “{name}”</h4>
        <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[12.5px] font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
          Chỉ hiện một lần. Chép và cất kỹ.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-ink px-3 py-2 text-[12.5px] text-surface">{token}</code>
        <button type="button" onClick={() => void copy(token)} className={btnClass("primary", "sm")}>
          Chép token
        </button>
      </div>
      <div className="space-y-1.5">
        <p className="text-[13px] font-semibold text-ink">Dán vào app nào?</p>
        <div role="tablist" aria-label="Ứng dụng dùng token" className="flex flex-wrap gap-1.5">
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
      </div>
      <p className="whitespace-pre-line text-[12.5px] leading-relaxed text-ink-soft">{current.hint}</p>
      <div className="relative">
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-tile p-3 pr-20 text-[12.5px] leading-relaxed text-ink">{snippet}</pre>
        <button type="button" onClick={() => void copy(snippet)} className={`absolute right-2 top-2 ${btnClass("secondary", "sm")}`}>
          Chép
        </button>
      </div>
      {pointToOauth && (
        <p className={`rounded-lg border px-3 py-2 text-[12.5px] ${TONE.oauth.border} ${TONE.oauth.card} ${TONE.oauth.text}`}>
          Dùng ChatGPT trong trình duyệt (chatgpt.com)? Không cần token: dùng cách <N n={1} /> Đăng nhập (OAuth) ở trên.
        </p>
      )}
      <div className="text-right">
        <button type="button" onClick={onDone} className={btnClass("secondary", "sm")}>
          Đã cất token, ẩn đi
        </button>
      </div>
    </div>
  );
}
