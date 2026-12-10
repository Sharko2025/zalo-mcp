import { useEffect, useState, type ReactNode } from "react";
import { AdminPage } from "./admin-page";
import { api, fmtTime, type DeniedReason, type Me } from "./api";
import { OAuthConsentPage, OAuthErrorPage, oauthAppFromNext } from "./oauth-pages";
import { BtnLabel, Card, Center, Logo, SignOut, Soft, Title } from "./ui";

/**
 * Trang của zalo-gateway, theo mockup: Đăng nhập bằng Google · Không có quyền · Chưa có tài khoản (gửi yêu cầu) · Đang tạm
 * dừng · Quản trị (/admin). Đường dẫn: /gw/login, /gw/denied, /gw/ (trạng thái tài khoản), /admin.
 */
export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = () =>
    api
      .me()
      .then(setMe)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Lỗi"));
  useEffect(() => void reload(), []);

  const path = window.location.pathname;
  if (path.startsWith("/gw/oauth/error")) return <OAuthErrorPage />;
  if (error) return <Center><Card><p className="text-[14px] text-red-700">{error}</p></Card></Center>;
  if (!me) return <Center><p className="text-[14px] text-ink-soft">Đang tải... · <span lang="en">Loading...</span></p></Center>;
  if (path.startsWith("/admin")) {
    if (!me.signedIn) return <SignIn next="/admin" />;
    if (!me.isAdmin)
      return (
        <Center>
          <Card>
            <Title vi="Chỉ admin" en="Admins only" />
            <Soft vi={<>Tài khoản <b className="text-ink">{me.email}</b> không có quyền vào trang Quản trị.</>} en={<>The account <b>{me.email}</b> cannot open the admin page.</>} />
            <a className="btn h-auto min-h-11 py-1.5" href="/">
              <BtnLabel vi="Về Zalo MCP" en="Back to Zalo MCP" />
            </a>
          </Card>
        </Center>
      );
    return <AdminPage me={me.email} />;
  }
  if (path.startsWith("/gw/oauth/consent")) {
    if (!me.signedIn) return <SignIn next={`${path}${window.location.search}`} />;
    return <OAuthConsentPage email={me.email} />;
  }
  if (!me.signedIn) {
    if (path.startsWith("/gw/denied") && me.flash) return <Denied reason={me.flash.reason} email={me.flash.email} />;
    return <SignIn next={new URLSearchParams(window.location.search).get("next") ?? "/"} />;
  }
  if (me.account?.status === "active") {
    window.location.replace("/");
    return null;
  }
  return <AccountState me={me} onChange={() => void reload()} />;
}

function SignIn({ next }: { next: string }) {
  const app = oauthAppFromNext(next);
  return (
    <Center>
      <Card>
        {app && (
          <p className="m-0 rounded-lg bg-zalo-50 px-3 py-2 text-[13px] text-zalo-600">
            <b>
              {app.name} ({app.host})
            </b>{" "}
            đang xin kết nối kho Zalo · <span lang="en">{app.name} is requesting access</span>
          </p>
        )}
        <Logo />
        {app ? (
          <>
            <Title vi={`Đăng nhập để kết nối ${app.name}`} en={`Sign in to connect ${app.name}`} />
            <Soft
              vi="Đăng nhập bằng email công ty. Sau đó bạn sẽ thấy trang xác nhận quyền."
              en="Sign in with your company email. You will then see the permission page."
            />
          </>
        ) : (
          <>
            <h1 className="m-0 text-[20px] font-bold">Zalo MCP</h1>
            <Soft vi="Tin nhắn Zalo và kết nối AI cho nhân viên Pebsteel" en="Zalo messages and AI connections for Pebsteel staff" />
          </>
        )}
        <a className="btn h-auto min-h-12 py-1.5 text-[15px]" href={`/auth/login?next=${encodeURIComponent(next)}`}>
          <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full border border-line text-[13px] font-bold">G</span>
          <BtnLabel vi="Đăng nhập bằng Google" en="Sign in with Google" />
        </a>
        <p className="m-0 text-[12px] text-ink-soft">
          {app ? (
            <>
              Bước 1/2: đăng nhập · Bước 2/2: cho phép · <span lang="en">Step 1 of 2: sign in · Step 2 of 2: allow</span>
            </>
          ) : (
            <>
              Dùng tài khoản email công ty · <span lang="en">Use your company account</span>
            </>
          )}
        </p>
      </Card>
    </Center>
  );
}

const DENIED: Record<DeniedReason, { vi: (email: string | null) => ReactNode; en: (email: string | null) => ReactNode }> = {
  domain: {
    vi: (e) => <>Tài khoản <b className="text-ink">{e}</b> không được dùng Zalo MCP. Hãy dùng email công ty, hoặc liên hệ IT.</>,
    en: (e) => <>The account <b>{e}</b> cannot use Zalo MCP. Please use your company email, or contact IT.</>,
  },
  expired: { vi: () => "Đăng nhập quá lâu hoặc bị gián đoạn. Thử lại.", en: () => "Sign-in took too long or was interrupted. Please try again." },
  cancelled: { vi: () => "Đăng nhập bị hủy hoặc Google từ chối.", en: () => "Sign-in was cancelled or refused by Google." },
  exchange: { vi: () => "Không xác nhận được đăng nhập với Google. Thử lại.", en: () => "Could not confirm the sign-in with Google. Please try again." },
  invalid: { vi: () => "Thông tin đăng nhập không hợp lệ.", en: () => "The sign-in details were not valid." },
};

function Denied({ reason, email }: { reason: DeniedReason; email: string | null }) {
  const d = DENIED[reason] ?? DENIED.invalid;
  return (
    <Center>
      <Card>
        <Title vi="Không có quyền truy cập" en="Access denied" />
        <Soft vi={d.vi(email)} en={d.en(email)} />
        <a className="btn h-auto min-h-11 py-1.5" href="/auth/login">
          <BtnLabel vi="Dùng tài khoản khác" en="Use another account" />
        </a>
      </Card>
    </Center>
  );
}

function AccountState({ me, onChange }: { me: Extract<Me, { signedIn: true }>; onChange: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.requestAccount(note);
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Lỗi");
    } finally {
      setBusy(false);
    }
  };
  const who = <b className="text-ink">{me.email}</b>;
  /** Đến từ luồng OAuth (ChatGPT web xin kết nối) */
  const forApp = new URLSearchParams(window.location.search).get("app");

  if (me.account?.status === "paused") {
    return (
      <Center>
        <Card>
          <Title vi="Zalo MCP đang tạm dừng" en="Zalo MCP is paused" />
          <Soft
            vi={<>IT đã tạm dừng Zalo MCP của {who}. Dữ liệu vẫn giữ nguyên; liên hệ IT để chạy lại.</>}
            en={<>IT has paused Zalo MCP for <b>{me.email}</b>. Your data is kept; contact IT to resume it.</>}
          />
          <SignOut />
        </Card>
      </Center>
    );
  }
  const req = me.request;
  if (req?.status === "pending") {
    return (
      <Center>
        <Card>
          <Title vi="Đã gửi yêu cầu" en="Request sent" />
          <Soft
            vi={<>Yêu cầu tạo tài khoản cho {who} đã gửi lúc {fmtTime(req.createdAt)}. IT duyệt xong là dùng được; tải lại trang để kiểm tra.</>}
            en={<>Your account request for <b>{me.email}</b> was sent at {fmtTime(req.createdAt)}. You can use Zalo MCP once IT approves it; reload this page to check.</>}
          />
          <button type="button" className="btn h-auto min-h-11 py-1.5" onClick={onChange}>
            <BtnLabel vi="Tải lại" en="Reload" />
          </button>
          <SignOut />
        </Card>
      </Center>
    );
  }
  return (
    <Center>
      <Card>
        <Title vi="Chưa có tài khoản Zalo MCP" en="No Zalo MCP account yet" />
        {req?.status === "rejected" ? (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-left text-[13px] text-amber-900">
            <p className="m-0">Yêu cầu trước bị từ chối: {req.reason}. Bạn có thể gửi lại.</p>
            <p className="m-0 mt-0.5 text-[12px] opacity-90" lang="en">
              Your previous request was declined: {req.reason}. You can send a new one.
            </p>
          </div>
        ) : null}
        {forApp ? (
          <Soft
            vi={<>{forApp} cần một kho Zalo của {who} để kết nối. Gửi yêu cầu, IT duyệt xong bạn kết nối lại từ {forApp}.</>}
            en={<>Request an account; once IT approves it, connect again from {forApp}.</>}
          />
        ) : (
          <Soft
            vi={<>{who} chưa có tài khoản. Gửi yêu cầu, IT duyệt xong là dùng được.</>}
            en={<><b>{me.email}</b> does not have an account. Send a request; you can use it once IT approves.</>}
          />
        )}
        <label className="sr-only" htmlFor="note">
          Ghi chú cho IT / Note for IT
        </label>
        <textarea
          id="note"
          rows={3}
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={"Ghi chú cho IT (không bắt buộc)\nNote for IT (optional)"}
          className="input h-auto resize-none py-2 text-left"
        />
        {err && <p className="m-0 text-[13px] text-red-700">{err}</p>}
        <button type="button" className="btn btn-primary h-auto min-h-12 py-1.5" disabled={busy} onClick={() => void send()}>
          {busy ? "Đang gửi... / Sending..." : <BtnLabel vi="Gửi yêu cầu tạo tài khoản" en="Request an account" />}
        </button>
        <SignOut />
      </Card>
    </Center>
  );
}
