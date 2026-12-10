import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, fmtBytes, fmtTime, type EmailSettingsView, type LogEntry, type Overview, type UserRow } from "./api";

type Tab = "users" | "access" | "system" | "log";
const TABS: Array<[Tab, string]> = [
  ["users", "Người dùng"],
  ["access", "Truy cập"],
  ["system", "Hệ thống & Email"],
  ["log", "Nhật ký"],
];

/** Trang Quản trị (/admin), theo mockup. Admin quản lý tài khoản + container; không có đường nào xem tin nhắn của ai */
export function AdminPage({ me }: { me: string }) {
  const [tab, setTab] = useState<Tab>("users");
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(() => {
    api
      .overview()
      .then((o) => {
        setOv(o);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Lỗi"));
  }, []);
  useEffect(load, [load]);
  /** Chạy một thao tác, báo lỗi / xong, tải lại số liệu */
  const act = useCallback(
    async (label: string, f: () => Promise<unknown>) => {
      setNotice(null);
      try {
        await f();
        setNotice(`${label}: xong`);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Lỗi");
      }
      load();
    },
    [load],
  );

  return (
    <div className="min-h-screen">
      <header className="flex flex-wrap items-center gap-4 border-b border-line bg-surface px-5 py-3">
        <img src="/gw/app-logo.png" alt="" className="h-8 w-8" />
        <span className="text-[16px] font-bold">Zalo MCP · Quản trị</span>
        <nav aria-label="Quản trị" className="flex gap-1">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              aria-current={tab === id ? "page" : undefined}
              className={`flex h-10 items-center gap-1.5 rounded-lg px-3.5 text-[14px] ${tab === id ? "bg-zalo-50 font-semibold text-zalo-600" : "text-ink-soft hover:bg-tile"}`}
            >
              {label}
              {id === "users" && (ov?.requests.length ?? 0) > 0 && (
                <span className="rounded-full bg-[#e5252a] px-1.5 text-[11px] font-bold text-white">{ov!.requests.length}</span>
              )}
            </button>
          ))}
        </nav>
        <span className="ml-auto text-[13px] text-ink-soft">{me}</span>
        <a href="/" className="text-[13px] text-zalo-600 hover:underline">
          Về Zalo MCP của tôi
        </a>
        <a href="/auth/logout" className="text-[13px] text-ink-soft hover:underline">
          Đăng xuất
        </a>
      </header>
      <main className="mx-auto flex max-w-[1280px] flex-col gap-4 p-5">
        {error && <p className="m-0 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-[13.5px] text-red-800">{error}</p>}
        {notice && !error && <p className="m-0 rounded-lg border border-zalo-100 bg-zalo-50 px-4 py-2.5 text-[13.5px] text-zalo-700">{notice}</p>}
        {ov && !ov.provisionerOk && (
          <p className="m-0 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-[13.5px] text-amber-900">
            Không đọc được provisioner: số đo tài nguyên trống, tạo / dừng / xóa container sẽ lỗi.
          </p>
        )}
        {!ov ? (
          <p className="text-[14px] text-ink-soft">Đang tải...</p>
        ) : tab === "users" ? (
          <UsersTab ov={ov} act={act} />
        ) : tab === "access" ? (
          <AccessTab ov={ov} act={act} />
        ) : tab === "system" ? (
          <SystemTab ov={ov} act={act} />
        ) : (
          <LogTab />
        )}
      </main>
    </div>
  );
}

type Act = (label: string, f: () => Promise<unknown>) => Promise<void>;

function Tile({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="card px-4 py-3.5">
      <p className="m-0 text-[12.5px] text-ink-soft">{k}</p>
      <p className="m-0 mt-1 text-[22px] font-bold">
        {v} {sub && <span className="text-[13px] font-medium text-ink-soft">{sub}</span>}
      </p>
    </div>
  );
}

function Bar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="mt-1 h-1.5 w-[72px] overflow-hidden rounded bg-tile" aria-hidden="true">
      <div className="h-full bg-zalo-500" style={{ width: `${pct}%` }} />
    </div>
  );
}

const DISK_QUOTA = 12.5e9;

function UsersTab({ ov, act }: { ov: Overview; act: Act }) {
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<UserRow | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [approveAdmin, setApproveAdmin] = useState<Record<number, boolean>>({});
  const running = ov.users.filter((u) => u.stats?.state === "running").length;
  const ram = ov.users.reduce((s, u) => s + (u.stats?.memoryBytes ?? 0), 0);
  const disk = ov.users.reduce((s, u) => s + (u.stats?.diskBytes ?? 0), 0);
  const isAdminEmail = (e: string) => ov.admins.some((a) => a.email === e);

  return (
    <>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile k="Người dùng" v={String(ov.users.length)} sub={ov.requests.length ? `· ${ov.requests.length} yêu cầu chờ duyệt` : undefined} />
        <Tile k="Container đang chạy" v={String(running)} sub={`/ ${ov.users.length}`} />
        <Tile k="RAM các Zalo MCP" v={fmtBytes(ram)} sub={ov.host ? `/ ${fmtBytes(ov.host.memTotalBytes)} máy` : undefined} />
        <Tile k="Ổ đĩa dữ liệu" v={fmtBytes(disk)} />
      </div>

      {ov.requests.length > 0 && (
        <section className="card border-amber-200 px-4 py-3">
          <h2 className="m-0 mb-1 text-[15px] font-bold">Yêu cầu chờ duyệt ({ov.requests.length})</h2>
          {ov.requests.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 border-t border-tile py-2.5 text-[13.5px]">
              <b className="w-[230px]">{r.email}</b>
              <span className="w-[110px] text-ink-soft">{fmtTime(r.createdAt)}</span>
              <span className="min-w-0 flex-1 text-ink-soft">{r.note ? `“${r.note}”` : "(không ghi chú)"}</span>
              {rejecting === r.id ? (
                <>
                  <input className="input w-56" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Lý do từ chối" aria-label="Lý do từ chối" />
                  <button type="button" className="btn" onClick={() => setRejecting(null)}>
                    Hủy
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void act(`Từ chối ${r.email}`, () => api.reject(r.id, reason)).then(() => setRejecting(null))}
                  >
                    Từ chối
                  </button>
                </>
              ) : (
                <>
                  <label className="flex items-center gap-1.5 text-[13px]">
                    <input type="checkbox" checked={!!approveAdmin[r.id]} onChange={(e) => setApproveAdmin({ ...approveAdmin, [r.id]: e.target.checked })} />
                    Cấp quyền admin
                  </label>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setReason("");
                      setRejecting(r.id);
                    }}
                  >
                    Từ chối
                  </button>
                  <button type="button" className="btn btn-primary" onClick={() => void act(`Tạo tài khoản ${r.email}`, () => api.approve(r.id, !!approveAdmin[r.id]))}>
                    Tạo tài khoản
                  </button>
                </>
              )}
            </div>
          ))}
        </section>
      )}

      <section className="card px-2 pb-2 pt-1">
        <div className="flex items-center px-2 py-2.5">
          <h2 className="m-0 mr-auto text-[15px] font-bold">Người dùng</h2>
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            + Thêm người dùng
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] border-collapse">
            <thead>
              <tr>
                {["Email Google", "Nick Zalo", "Trạng thái", "Gửi tin", "Token", "RAM", "CPU", "Ổ đĩa", "Tạo lúc", ""].map((h) => (
                  <th key={h} className="th">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ov.users.length === 0 && (
                <tr>
                  <td className="td text-ink-soft" colSpan={10}>
                    Chưa có người dùng nào.
                  </td>
                </tr>
              )}
              {ov.users.map((u) => (
                <tr key={u.email}>
                  <td className="td">
                    <b>{u.email}</b> {u.isAdmin && <span className="ml-1 rounded-full bg-ink px-2 py-0.5 text-[11px] font-semibold text-white">admin</span>}
                  </td>
                  <td className="td">{u.nick ?? <span className="text-ink-soft">{u.status === "active" ? "chưa đăng nhập" : "—"}</span>}</td>
                  <td className="td">
                    <StatusTag u={u} />
                  </td>
                  <td className="td">{u.readOnly === null ? "—" : u.readOnly ? "Chỉ đọc" : "Mở gửi"}</td>
                  <td className="td">{u.tokens ?? "—"}</td>
                  <td className="td">
                    {u.stats ? fmtBytes(u.stats.memoryBytes) : "—"}
                    <Bar value={u.stats?.memoryBytes ?? 0} max={u.stats?.memoryLimitBytes ?? 0} />
                  </td>
                  <td className="td">
                    {u.stats ? `${u.stats.cpuPercent}%` : "—"}
                    <Bar value={u.stats?.cpuPercent ?? 0} max={100} />
                  </td>
                  <td className="td">
                    {u.stats ? fmtBytes(u.stats.diskBytes) : "—"}
                    <Bar value={u.stats?.diskBytes ?? 0} max={DISK_QUOTA} />
                  </td>
                  <td className="td text-ink-soft">{fmtTime(u.createdAt)}</td>
                  <td className="td relative text-right">
                    <button type="button" className="btn" aria-label={`Thao tác với ${u.email}`} onClick={() => setMenu(menu === u.email ? null : u.email)}>
                      ⋯
                    </button>
                    {menu === u.email && (
                      <div role="menu" className="card absolute right-2 top-12 z-10 flex w-56 flex-col p-1.5 text-left shadow-lg">
                        {(
                          [
                            [isAdminEmail(u.email) ? "Bỏ quyền admin" : "Cấp quyền admin", () => (isAdminEmail(u.email) ? api.removeAdmin(u.email) : api.addAdmin(u.email))],
                            u.status === "active" ? ["Tạm dừng", () => api.userAction(u.email, "pause")] : ["Chạy lại", () => api.userAction(u.email, "resume")],
                            ["Khởi động lại", () => api.userAction(u.email, "restart")],
                            ["Thu hồi mọi token MCP", () => api.userAction(u.email, "revoke-tokens")],
                          ] as Array<[string, () => Promise<unknown>]>
                        ).map(([label, f]) => (
                          <button
                            key={label}
                            type="button"
                            role="menuitem"
                            className="h-9 rounded-md px-3 text-left text-[13.5px] hover:bg-tile"
                            onClick={() => {
                              setMenu(null);
                              void act(`${label} ${u.email}`, f);
                            }}
                          >
                            {label}
                          </button>
                        ))}
                        <button
                          type="button"
                          role="menuitem"
                          className="h-9 rounded-md px-3 text-left text-[13.5px] text-red-700 hover:bg-tile"
                          onClick={() => {
                            setMenu(null);
                            setDeleting(u);
                          }}
                        >
                          Xóa người dùng…
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="m-0 px-2 pb-1 pt-2 text-[12px] text-ink-soft">
          Thanh RAM so với trần mỗi container; thanh ổ đĩa so với hạn mức tạm {fmtBytes(DISK_QUOTA)} mỗi người. Số đo từ Docker.
        </p>
      </section>

      {adding && <AddUserDialog onClose={() => setAdding(false)} act={act} />}
      {deleting && <DeleteUserDialog u={deleting} onClose={() => setDeleting(null)} act={act} />}
    </>
  );
}


function StatusTag({ u }: { u: UserRow }) {
  const [label, cls] =
    u.status === "paused"
      ? ["❚❚ Tạm dừng", "bg-tile text-ink-soft"]
      : u.stats?.state !== "running"
        ? ["! Không chạy", "bg-red-50 text-red-800"]
        : u.nick
          ? ["● Đang chạy", "bg-zalo-50 text-zalo-700"]
          : ["! Chờ quét QR", "bg-amber-50 text-amber-900"];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${cls}`}>{label}</span>;
}

function Dialog({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="card flex w-full max-w-[440px] flex-col gap-3 p-5 shadow-2xl">
        <h2 className="m-0 text-[16px] font-bold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function AddUserDialog({ onClose, act }: { onClose: () => void; act: Act }) {
  const [email, setEmail] = useState("");
  const [admin, setAdmin] = useState(false);
  return (
    <Dialog title="Thêm người dùng">
      <label htmlFor="em" className="text-[13px] font-medium">
        Email Google công ty
      </label>
      <input id="em" className="input h-10" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ten@pebsteel.com.vn" autoFocus />
      <label className="flex items-center gap-2 text-[13.5px]">
        <input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
        Cấp quyền admin (vào được trang Quản trị)
      </label>
      <p className="m-0 text-[13px] leading-relaxed text-ink-soft">
        Tạo một Zalo MCP riêng (container + dữ liệu) cho email này. Người dùng tự quét QR nick Zalo lần đầu; nick mới luôn bắt đầu ở <b>Chỉ đọc</b>.
      </p>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onClose}>
          Hủy
        </button>
        <button type="button" className="btn btn-primary" disabled={!email.trim()} onClick={() => void act(`Tạo tài khoản ${email}`, () => api.addUser(email, admin)).then(onClose)}>
          Tạo
        </button>
      </div>
    </Dialog>
  );
}

function DeleteUserDialog({ u, onClose, act }: { u: UserRow; onClose: () => void; act: Act }) {
  const [confirm, setConfirm] = useState("");
  const [deleteData, setDeleteData] = useState(false);
  return (
    <Dialog title={`Xóa người dùng ${u.email}?`}>
      <p className="m-0 text-[13px] leading-relaxed text-ink-soft">Dừng và xóa container, người này không vào được Zalo MCP và token MCP không dùng được nữa.</p>
      <label className="flex items-start gap-2 text-[13.5px]">
        <input type="checkbox" className="mt-1" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} />
        <span>
          Xóa luôn dữ liệu (tin nhắn, file, cookie Zalo{u.stats ? `: ${fmtBytes(u.stats.diskBytes)}` : ""}). <b className="text-red-700">Không khôi phục được.</b> Không chọn thì giữ
          dữ liệu, thêm lại email là dùng tiếp.
        </span>
      </label>
      <label htmlFor="cf" className="text-[13px] font-medium">
        Gõ lại email để xác nhận
      </label>
      <input id="cf" className="input h-10" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onClose}>
          Hủy
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={confirm.trim().toLowerCase() !== u.email}
          onClick={() => void act(`Xóa ${u.email}`, () => api.deleteUser(u.email, confirm, deleteData)).then(onClose)}
        >
          Xóa người dùng
        </button>
      </div>
    </Dialog>
  );
}

function AccessTab({ ov, act }: { ov: Overview; act: Act }) {
  const [adminEmail, setAdminEmail] = useState("");
  const [ip, setIp] = useState("");
  const [label, setLabel] = useState("");
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="card flex flex-col gap-3 p-5">
        <h2 className="m-0 text-[16px] font-bold">Admin</h2>
        {ov.admins.map((a) => (
          <div key={a.email} className="flex items-center gap-3 border-b border-tile py-2 text-[13.5px]">
            <span className="flex-1">
              {a.email} {a.email === ov.me && <span className="text-ink-soft">(bạn)</span>} {a.bootstrap && <span className="text-ink-soft">· admin ban đầu</span>}
            </span>
            <button
              type="button"
              className="btn"
              disabled={a.bootstrap || a.email === ov.me}
              onClick={() => void act(`Bỏ quyền admin ${a.email}`, () => api.removeAdmin(a.email))}
            >
              Bỏ quyền
            </button>
          </div>
        ))}
        <div className="flex gap-2">
          <input className="input min-w-0 flex-1" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} placeholder="email@pebsteel.com.vn" aria-label="Email admin mới" />
          <button type="button" className="btn btn-primary" disabled={!adminEmail.trim()} onClick={() => void act(`Thêm admin ${adminEmail}`, () => api.addAdmin(adminEmail)).then(() => setAdminEmail(""))}>
            Thêm admin
          </button>
        </div>
        <p className="m-0 text-[13px] text-ink-soft">Admin không cần có Zalo MCP riêng. Không tự bỏ quyền của mình; admin ban đầu chỉ đổi được trong cấu hình server.</p>
        <p className="m-0 mt-2 text-[12.5px] font-semibold text-ink-soft">Tên miền email được đăng nhập</p>
        <div className="flex flex-wrap gap-2">
          {ov.domains.map((d) => (
            <span key={d} className="rounded-full bg-tile px-3 py-1 text-[13px]">
              {d}
            </span>
          ))}
        </div>
      </section>
      <section className="card flex flex-col gap-3 p-5">
        <h2 className="m-0 text-[16px] font-bold">IP văn phòng</h2>
        <p className="m-0 text-[13px] text-ink-soft">Áp dụng cho trang web, đăng nhập Google và quét QR Zalo. /mcp không giới hạn IP (bảo vệ bằng token).</p>
        {ov.officeIps.map((x) => (
          <div key={x.text} className="flex items-center gap-3 border-b border-tile py-2 text-[13.5px]">
            <code className="flex-1">{x.text}</code>
            <span className="text-ink-soft">{x.label}</span>
            <button type="button" className="btn" onClick={() => void act(`Xóa IP ${x.text}`, () => api.removeIp(x.text))}>
              Xóa
            </button>
          </div>
        ))}
        <div className="flex gap-2">
          <input className="input min-w-0 flex-1" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="IP hoặc dải, vd 198.51.100.0/24" aria-label="IP hoặc dải IP" />
          <input className="input w-28" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ghi chú" aria-label="Ghi chú" />
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ip.trim()}
            onClick={() =>
              void act(`Thêm IP ${ip}`, () => api.addIp(ip, label)).then(() => {
                setIp("");
                setLabel("");
              })
            }
          >
            Thêm
          </button>
        </div>
        <p className="m-0 text-[13px] text-ink-soft">
          IP của bạn: <code>{ov.myIp ?? "?"}</code>. Không xóa được IP cuối cùng hay dải chứa IP bạn đang dùng.
        </p>
      </section>
    </div>
  );
}

function SystemTab({ ov, act }: { ov: Overview; act: Act }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <OAuthBox ov={ov} act={act} />
      <section className="card flex flex-col gap-2 p-5 text-[13.5px]">
        <h2 className="m-0 mb-1 text-[16px] font-bold">Hệ thống</h2>
        <Row k="Phiên bản" v={ov.version} />
        <Row k="Máy" v={ov.host ? `${ov.host.cpus} CPU · ${fmtBytes(ov.host.memTotalBytes)} RAM` : "không đọc được"} />
        <Row k="Sao lưu" v="chưa cài (backlog: AWS S3)" />
        <h3 className="m-0 mt-3 text-[13px] font-semibold text-ink-soft">Theo người dùng</h3>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              {["Người dùng", "RAM", "CPU", "Ổ đĩa"].map((h) => (
                <th key={h} className="th">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ov.users.map((u) => (
              <tr key={u.email}>
                <td className="td">{u.email.split("@")[0]}</td>
                <td className="td">{u.stats ? fmtBytes(u.stats.memoryBytes) : "dừng"}</td>
                <td className="td">{u.stats ? `${u.stats.cpuPercent}%` : "—"}</td>
                <td className="td">{u.stats ? fmtBytes(u.stats.diskBytes) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="m-0 mt-2 text-[12.5px] text-ink-soft">Cập nhật phiên bản chạy theo runbook trên server (build image mới, rồi Khởi động lại từng người).</p>
      </section>
      <EmailBox />
    </div>
  );
}

/** Kết nối OAuth (ChatGPT web): bật / tắt nhanh khi có sự cố; /mcp (token) không bị ảnh hưởng */
function OAuthBox({ ov, act }: { ov: Overview; act: Act }) {
  const on = ov.oauth.enabled;
  const counted = ov.users.filter((u) => u.oauthTokens !== null);
  const total = counted.reduce((n, u) => n + (u.oauthTokens ?? 0), 0);
  const people = counted.filter((u) => (u.oauthTokens ?? 0) > 0).length;
  return (
    <section className="card flex flex-col gap-2 p-5 text-[13.5px] lg:col-span-2">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="m-0 mr-auto text-[16px] font-bold">Kết nối OAuth (ChatGPT web)</h2>
        <span className={`rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold ${on ? "bg-green-50 text-green-700" : "bg-tile text-ink-soft"}`}>
          {on ? "Đang bật" : "Đang tắt"}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          className={on ? "btn" : "btn btn-primary"}
          onClick={() => void act(on ? "Tắt kết nối OAuth" : "Bật kết nối OAuth", () => api.setOauth(!on))}
        >
          {on ? "Tắt" : "Bật"}
        </button>
      </div>
      <p className="m-0 text-[13px] text-ink-soft">
        Tắt thì địa chỉ /mcp-oauth ngừng nhận kết nối mới và mọi token OAuth đang có bị từ chối. Địa chỉ /mcp (token) không bị ảnh hưởng.
      </p>
      <Row k="Địa chỉ" v={ov.oauth.url} />
      <Row k="Ứng dụng được phép" v={`${ov.oauth.allowedHosts.join(", ")} (OAUTH_ALLOWED_HOSTS)`} />
      <Row k="Trang đồng ý" v="Chỉ từ mạng văn phòng, đăng nhập Google" />
      <Row k="Kết nối đang có" v={`${total} (${people} người dùng)${counted.length < ov.users.length ? " · không đếm được người đang dừng" : ""}`} />
      <p className="m-0 text-[12.5px] text-ink-soft">Liên kết, từ chối, thu hồi và chặn ứng dụng lạ: tab Nhật ký, lọc "OAuth".</p>
    </section>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex border-b border-tile py-2">
      <span className="flex-1 text-ink-soft">{k}</span>
      <span>{v}</span>
    </div>
  );
}

function EmailBox() {
  const [s, setS] = useState<EmailSettingsView | null>(null);
  const [form, setForm] = useState({ from: "", displayName: "Zalo MCP", appPassword: "", recipients: "", notifyRequests: true });
  const [msg, setMsg] = useState<string | null>(null);
  const apply = (v: EmailSettingsView) => {
    setS(v);
    setForm({ from: v.from, displayName: v.displayName, appPassword: "", recipients: v.recipients.join(", "), notifyRequests: v.notifyRequests });
  };
  useEffect(() => {
    api
      .email()
      .then(apply)
      .catch(() => undefined);
  }, []);
  const run = async (f: () => Promise<EmailSettingsView>, ok: string) => {
    setMsg(null);
    try {
      apply(await f());
      setMsg(ok);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Lỗi");
    }
  };
  return (
    <section className="card flex flex-col gap-3 p-5 text-[13.5px]">
      <h2 className="m-0 text-[16px] font-bold">Email thông báo</h2>
      <p className="m-0 text-[13px] text-ink-soft">Gửi qua Gmail bằng app password. App password được mã hóa trên server, chỉ nhập được, không xem lại được.</p>
      <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-soft">
        Gửi từ (tài khoản Gmail)
        <input className="input font-normal text-ink" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} placeholder="helpdesk@pebsteel.com.vn" />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-soft">
        Tên người gửi hiển thị
        <input className="input font-normal text-ink" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-soft">
        App password
        <input
          className="input font-normal text-ink"
          type="password"
          autoComplete="new-password"
          value={form.appPassword}
          onChange={(e) => setForm({ ...form, appPassword: e.target.value })}
          placeholder={s?.hasPassword ? `Đã lưu ${s.savedAt ? fmtTime(s.savedAt) : ""} · nhập để đổi` : "Chưa cài"}
        />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-soft">
        Gửi thêm tới (ngoài mọi admin, cách nhau dấu phẩy)
        <input className="input font-normal text-ink" value={form.recipients} onChange={(e) => setForm({ ...form, recipients: e.target.value })} placeholder="it@pebsteel.com.vn" />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={form.notifyRequests} onChange={(e) => setForm({ ...form, notifyRequests: e.target.checked })} />
        Gửi khi có yêu cầu tạo tài khoản mới
      </label>
      {s?.lastTest && <p className="m-0 text-[12.5px] text-ink-soft">Lần gửi thử cuối: {s.lastTest}</p>}
      {msg && <p className="m-0 text-[13px]">{msg}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn text-red-700" onClick={() => void run(api.clearEmail, "Đã xóa cấu hình email")}>
          Xóa cấu hình
        </button>
        <button type="button" className="btn" disabled={!s?.hasPassword} onClick={() => void run(api.testEmail, "Đã gửi thử tới email của bạn")}>
          Gửi thử
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() =>
            void run(
              () =>
                api.saveEmail({
                  from: form.from,
                  displayName: form.displayName,
                  appPassword: form.appPassword || undefined,
                  recipients: form.recipients.split(",").map((x) => x.trim()).filter(Boolean),
                  notifyRequests: form.notifyRequests,
                }),
              "Đã lưu",
            )
          }
        >
          Lưu
        </button>
      </div>
    </section>
  );
}

function LogTab() {
  const [kind, setKind] = useState<string | null>(null);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  useEffect(() => {
    api
      .log(kind)
      .then((r) => setEntries(r.entries))
      .catch(() => undefined);
  }, [kind]);
  const chips: Array<[string | null, string]> = [
    [null, "Tất cả"],
    ["admin", "Quản trị"],
    ["signin", "Đăng nhập"],
    ["request", "Yêu cầu"],
    ["blocked", "Bị chặn"],
    ["oauth", "OAuth"],
  ];
  return (
    <section className="card flex flex-col gap-3 p-5">
      <div className="flex flex-wrap gap-1.5">
        {chips.map(([k, label]) => (
          <button
            key={label}
            type="button"
            onClick={() => setKind(k)}
            className={`rounded-full px-3 py-1 text-[13px] ${kind === k ? "bg-zalo-500 text-white" : "bg-tile"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {["Lúc", "Ai", "Sự kiện"].map((h) => (
              <th key={h} className="th">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => (
            <tr key={`${e.at}-${i}`}>
              <td className="td whitespace-nowrap text-ink-soft">{fmtTime(e.at)}</td>
              <td className="td">{e.actor ?? "—"}</td>
              <td className="td">{e.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="m-0 text-[12.5px] text-ink-soft">Không ghi nội dung tin nhắn. Nhật ký gọi MCP của từng người nằm trong Zalo MCP của chính người đó.</p>
    </section>
  );
}
