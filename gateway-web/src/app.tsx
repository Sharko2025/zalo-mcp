import { useEffect, useState, type ReactNode } from "react";
import { AdminPage } from "./admin-page";
import { api, fmtTime, type Me } from "./api";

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
  if (error) return <Center><Card><p className="text-[14px] text-red-700">{error}</p></Card></Center>;
  if (!me) return <Center><p className="text-[14px] text-ink-soft">Đang tải...</p></Center>;
  if (path.startsWith("/admin")) {
    if (!me.signedIn) return <SignIn next="/admin" />;
    if (!me.isAdmin) return <Center><Card><Title>Chỉ admin</Title><Soft>Tài khoản {me.email} không có quyền vào trang Quản trị.</Soft><a className="btn" href="/">Về Zalo MCP</a></Card></Center>;
    return <AdminPage me={me.email} />;
  }
  if (!me.signedIn) {
    if (path.startsWith("/gw/denied") && me.flash) return <Denied reason={me.flash.reason} />;
    return <SignIn next={new URLSearchParams(window.location.search).get("next") ?? "/"} />;
  }
  if (me.account?.status === "active") {
    window.location.replace("/");
    return null;
  }
  return <AccountState me={me} onChange={() => void reload()} />;
}

function Center({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center p-6">{children}</div>;
}
function Card({ children }: { children: ReactNode }) {
  return <div className="card flex w-full max-w-[360px] flex-col gap-3.5 p-7 text-center">{children}</div>;
}
function Title({ children }: { children: ReactNode }) {
  return <h1 className="m-0 text-[18px] font-bold">{children}</h1>;
}
function Soft({ children }: { children: ReactNode }) {
  return <p className="m-0 text-[13.5px] leading-relaxed text-ink-soft">{children}</p>;
}
function Logo() {
  return (
    <img src="/gw/app-logo.png" alt="" className="h-14 w-14 self-center" />
  );
}

function SignIn({ next }: { next: string }) {
  return (
    <Center>
      <Card>
        <Logo />
        <h1 className="m-0 text-[20px] font-bold">Zalo MCP</h1>
        <Soft>Tin nhắn Zalo và kết nối AI cho nhân viên Pebsteel</Soft>
        <a className="btn h-11 text-[15px]" href={`/auth/login?next=${encodeURIComponent(next)}`}>
          <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full border border-line text-[13px] font-bold">G</span>
          Đăng nhập bằng Google
        </a>
        <p className="m-0 text-[12px] text-ink-soft">Dùng tài khoản email công ty</p>
      </Card>
    </Center>
  );
}

function Denied({ reason }: { reason: string }) {
  return (
    <Center>
      <Card>
        <Title>Không có quyền truy cập</Title>
        <Soft>{reason}</Soft>
        <a className="btn h-11" href="/auth/login">
          Dùng tài khoản khác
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
  const logout = (
    <a className="text-[12.5px] text-zalo-600 hover:underline" href="/auth/logout">
      Đăng xuất Google
    </a>
  );

  if (me.account?.status === "paused") {
    return (
      <Center>
        <Card>
          <Title>Zalo MCP đang tạm dừng</Title>
          <Soft>
            IT đã tạm dừng Zalo MCP của <b className="text-ink">{me.email}</b>. Dữ liệu vẫn giữ nguyên; liên hệ IT để chạy lại.
          </Soft>
          {logout}
        </Card>
      </Center>
    );
  }
  const req = me.request;
  if (req?.status === "pending") {
    return (
      <Center>
        <Card>
          <Title>Đã gửi yêu cầu</Title>
          <Soft>
            Yêu cầu tạo tài khoản cho <b className="text-ink">{me.email}</b> gửi lúc {fmtTime(req.createdAt)}. IT duyệt xong là dùng được; tải lại
            trang để kiểm tra.
          </Soft>
          <button type="button" className="btn" onClick={onChange}>
            Tải lại
          </button>
          {logout}
        </Card>
      </Center>
    );
  }
  return (
    <Center>
      <Card>
        <Title>Chưa có tài khoản Zalo MCP</Title>
        {req?.status === "rejected" ? (
          <p className="m-0 rounded-lg bg-amber-50 px-3 py-2 text-left text-[13px] text-amber-900">
            Yêu cầu trước bị từ chối: {req.reason}. Bạn có thể gửi lại.
          </p>
        ) : null}
        <Soft>
          <b className="text-ink">{me.email}</b> chưa có tài khoản. Gửi yêu cầu, IT duyệt xong là dùng được.
        </Soft>
        <label className="sr-only" htmlFor="note">
          Ghi chú cho IT
        </label>
        <textarea
          id="note"
          rows={2}
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Ghi chú cho IT (không bắt buộc), vd: dùng để Claude tổng hợp đơn hàng"
          className="input h-auto resize-none py-2 text-left"
        />
        {err && <p className="m-0 text-[13px] text-red-700">{err}</p>}
        <button type="button" className="btn btn-primary h-11" disabled={busy} onClick={() => void send()}>
          {busy ? "Đang gửi..." : "Gửi yêu cầu tạo tài khoản"}
        </button>
        {logout}
      </Card>
    </Center>
  );
}
