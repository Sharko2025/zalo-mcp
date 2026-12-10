import { useEffect, useState, type ReactNode } from "react";
import { api, type ConsentInfo, type ConsentResult, type OAuthErrorReason } from "./api";
import { BtnLabel, Card, Center, Logo, Soft, Title } from "./ui";

/**
 * Trang OAuth cho ChatGPT web (theo mockup đã duyệt): Trang đồng ý (/gw/oauth/consent) -> Đã kết nối / Đã từ chối (tự
 * chuyển về ứng dụng) · Không thể kết nối (/gw/oauth/error). Trang đăng nhập + "Chưa có tài khoản" thêm một dòng cho biết
 * ứng dụng nào đang xin kết nối (oauthAppFromNext).
 */

/** Tên ứng dụng theo tên miền trả về (giống appIdentity phía server) */
function appName(host: string): string {
  const h = host.toLowerCase();
  const under = (d: string) => h === d || h.endsWith(`.${d}`);
  if (under("chatgpt.com") || under("openai.com")) return "ChatGPT";
  if (under("claude.ai") || under("claude.com")) return "Claude";
  return h;
}

/** Đăng nhập để tiếp tục /oauth/authorize?...: ứng dụng nào đang xin kết nối (null nếu không phải luồng OAuth) */
export function oauthAppFromNext(next: string): { name: string; host: string } | null {
  if (!next.startsWith("/oauth/authorize?")) return null;
  try {
    const host = new URL(new URLSearchParams(next.slice(next.indexOf("?") + 1)).get("redirect_uri") ?? "").hostname;
    return host ? { name: appName(host), host } : null;
  } catch {
    return null;
  }
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
const daysLabel = (d: number) => (d === 0 ? "Không hết hạn / Never" : `${d} ngày / days${d === 90 ? " (mặc định)" : ""}`);

function Shell({ email, children }: { email?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center gap-3 border-b border-line bg-surface px-5 py-3">
        <img src="/gw/app-logo.png" alt="" className="h-7 w-7" />
        <span className="mr-auto text-[15px] font-bold">Pebsteel Zalo MCP</span>
        {email && (
          <span className="text-[12.5px] text-ink-soft">
            {email} ·{" "}
            <a className="text-zalo-600 hover:underline" href="/auth/logout">
              Đăng xuất / <span lang="en">Sign out</span>
            </a>
          </span>
        )}
      </header>
      <div className="flex flex-1 items-center justify-center p-6">{children}</div>
    </div>
  );
}

function Field({ k, children }: { k: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-b border-tile py-2 text-left text-[13.5px]">
      <span className="w-[140px] shrink-0 text-ink-soft">{k}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  );
}

export function OAuthConsentPage({ email }: { email: string }) {
  const r = new URLSearchParams(window.location.search).get("r") ?? "";
  const [info, setInfo] = useState<ConsentInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [days, setDays] = useState(90);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<(ConsentResult & { allowed: boolean; days: number }) | null>(null);

  useEffect(() => {
    api
      .consent(r)
      .then((i) => {
        setInfo(i);
        setDays(i.defaultDays);
      })
      .catch(() => setFailed(true));
  }, [r]);

  // Đã trả lời: tự chuyển về ứng dụng sau chốc lát (mã cấp quyền chỉ sống 60 giây)
  useEffect(() => {
    if (!result) return;
    const t = setTimeout(() => window.location.assign(result.redirect), 1500);
    return () => clearTimeout(t);
  }, [result]);

  const answer = async (allow: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      setResult({ ...(await api.answerConsent(r, allow, days)), allowed: allow, days });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Lỗi");
      setBusy(false);
    }
  };

  if (failed) return <OAuthErrorPage reason="expired" />;
  if (!info) return <Shell email={email}><p className="text-[14px] text-ink-soft">Đang tải... · <span lang="en">Loading...</span></p></Shell>;
  const app = info.app.name;

  if (result) {
    return (
      <Shell email={email}>
        <Card>
          <Logo />
          {result.allowed ? (
            <Title vi={`Đã kết nối ${app}`} en={`${app} is connected`} />
          ) : (
            <Title vi={`Đã từ chối kết nối ${app}`} en={`You declined ${app}`} />
          )}
          <Soft vi={`Đang chuyển về ${app}… Nếu không tự chuyển, bấm nút dưới.`} en={`Returning to ${app}… If nothing happens, use the button below.`} />
          {result.allowed && result.tokenName && (
            <div className="text-left">
              <Field k="Tên kết nối">{result.tokenName}</Field>
              <Field k="Hết hạn">{result.expiresAt ? `${fmtDate(result.expiresAt)} (${result.days} ngày)` : "Không hết hạn"}</Field>
            </div>
          )}
          <a className="btn btn-primary h-auto min-h-11 py-1.5" href={result.redirect}>
            <BtnLabel vi={`Quay lại ${app}`} en={`Back to ${app}`} />
          </a>
          {result.allowed && <p className="m-0 text-[12.5px] text-ink-soft">Thu hồi bất cứ lúc nào trong Cài đặt › Kết nối AI (MCP).</p>}
        </Card>
      </Shell>
    );
  }

  const canSend = info.nick !== null && !info.nick.readOnly;
  return (
    <Shell email={email}>
      <div className="flex w-full max-w-[460px] flex-col gap-3">
        <div className="card flex flex-col gap-3.5 p-7">
          <Logo />
          <Title vi={`${app} muốn kết nối kho Zalo của bạn`} en={`${app} wants to connect to your Zalo archive`} />
          <div>
            <Field k="Ứng dụng / App">
              <b>{app}</b> <span className="text-ink-soft">· trả về {info.app.host}</span>
            </Field>
            <Field k="Tài khoản / Account">{info.email}</Field>
            <Field k="Nick Zalo">
              {info.nick ? (
                <>
                  {info.nick.name ?? "—"}{" "}
                  <span className={`ml-1 rounded-full px-2 py-0.5 text-[12px] font-semibold ${canSend ? "bg-zalo-50 text-zalo-600" : "bg-amber-50 text-amber-800"}`}>
                    {canSend ? "Mở gửi tin" : "Chỉ đọc"}
                  </span>
                </>
              ) : (
                <span className="text-ink-soft">Chưa có nick (đăng nhập nick trong Zalo MCP)</span>
              )}
            </Field>
          </div>
          <div className="rounded-xl bg-tile px-4 py-3 text-left text-[13.5px]">
            <p className="m-0 mb-1.5 font-semibold">
              {app} sẽ được / <span lang="en">{app} will be able to</span>
            </p>
            <p className="m-0">✓ Đọc, tìm tin nhắn và hội thoại · <span lang="en" className="text-ink-soft">Read and search messages</span></p>
            {canSend ? (
              <p className="m-0">✓ Gửi tin thay bạn (nick đang Mở gửi tin) · <span lang="en" className="text-ink-soft">Send messages</span></p>
            ) : (
              <p className="m-0 text-ink-soft">✕ Không gửi tin được: nick đang Chỉ đọc · <span lang="en">Cannot send (read-only)</span></p>
            )}
            <p className="m-0 mt-1.5 text-[12.5px] text-ink-soft">
              {canSend ? "Muốn chỉ cho đọc: chuyển nick sang Chỉ đọc trong Cài đặt › Tài khoản Zalo." : "Muốn cho gửi tin: Cài đặt › Tài khoản Zalo › Mở gửi tin."}
            </p>
          </div>
          <label className="flex flex-col gap-1 text-left text-[12.5px] font-semibold text-ink-soft">
            <span>
              Hạn dùng / <span lang="en">Expires</span>
            </span>
            <select className="input font-normal text-ink" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {info.lifetimesDays.map((d) => (
                <option key={d} value={d}>
                  {daysLabel(d)}
                </option>
              ))}
            </select>
            <span className="font-normal">Kết nối hiện trong Cài đặt › Kết nối AI (MCP); thu hồi bất cứ lúc nào. · <span lang="en">Revoke anytime in Settings.</span></span>
          </label>
          {days === 0 && <p className="m-0 text-left text-[12.5px] text-amber-700">Không tự hết hạn: nhớ thu hồi khi không dùng nữa.</p>}
          {err && <p className="m-0 text-[13px] text-red-700">{err}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn h-auto min-h-11 py-1.5" disabled={busy} onClick={() => void answer(false)}>
              <BtnLabel vi="Từ chối" en="Deny" />
            </button>
            <button type="button" className="btn btn-primary h-auto min-h-11 py-1.5" disabled={busy} onClick={() => void answer(true)}>
              <BtnLabel vi="Cho phép" en="Allow" />
            </button>
          </div>
        </div>
        <p className="m-0 text-center text-[12px] text-ink-soft">
          Trang này chỉ mở được từ mạng văn phòng Pebsteel · <span lang="en">Office network only</span>
        </p>
      </div>
    </Shell>
  );
}

const ERRORS: Record<OAuthErrorReason, { vi: (host: string | null) => ReactNode; en: string }> = {
  client: {
    vi: () => "Ứng dụng này không được phép kết nối. Chỉ ChatGPT (chatgpt.com) và Claude (claude.ai) được phép.",
    en: "This app is not allowed to connect.",
  },
  redirect: {
    vi: (host) => (
      <>
        Địa chỉ trả về không được phép{host ? <>: <b className="text-ink">{host}</b></> : null}. Chỉ ChatGPT (chatgpt.com) và Claude (claude.ai) được phép kết nối.
      </>
    ),
    en: "The app's return address is not allowed.",
  },
  expired: {
    vi: () => "Liên kết quá 10 phút hoặc không phải của bạn. Hãy bấm Connect lại trong ChatGPT.",
    en: "The link has expired. Please click Connect again in ChatGPT.",
  },
  disabled: {
    vi: () => "IT đang tắt kết nối OAuth. Liên hệ IT, hoặc dùng địa chỉ /mcp với token (Cài đặt › Kết nối AI).",
    en: "OAuth connections are turned off by IT.",
  },
};

export function OAuthErrorPage({ reason }: { reason?: OAuthErrorReason }) {
  const q = new URLSearchParams(window.location.search);
  const key = reason ?? (q.get("reason") as OAuthErrorReason | null);
  const e = (key && ERRORS[key]) || ERRORS.expired;
  return (
    <Center>
      <Card>
        <Logo />
        <Title vi="Không thể kết nối" en="This connection request can’t be completed" />
        <Soft vi={e.vi(q.get("host"))} en={e.en} />
        <a className="btn h-auto min-h-11 py-1.5" href="/">
          <BtnLabel vi="Về trang Zalo MCP" en="Back to Zalo MCP" />
        </a>
      </Card>
    </Center>
  );
}
