import type { ReactNode } from "react";

/** Khối dùng chung của các trang gateway (thẻ giữa màn hình, tiêu đề / chữ song ngữ Việt - Anh) */
export function Center({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center p-6">{children}</div>;
}
export function Card({ children }: { children: ReactNode }) {
  return <div className="card flex w-full max-w-[380px] flex-col gap-3.5 p-7 text-center">{children}</div>;
}
/** Song ngữ: tiếng Việt trước, tiếng Anh nhỏ hơn ngay dưới */
export function Title({ vi, en }: { vi: ReactNode; en: ReactNode }) {
  return (
    <div>
      <h1 className="m-0 text-[18px] font-bold">{vi}</h1>
      <p className="m-0 mt-0.5 text-[14px] font-semibold text-ink-soft" lang="en">
        {en}
      </p>
    </div>
  );
}
export function Soft({ vi, en }: { vi: ReactNode; en: ReactNode }) {
  return (
    <div>
      <p className="m-0 text-[13.5px] leading-relaxed text-[#33405a]">{vi}</p>
      <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-ink-soft" lang="en">
        {en}
      </p>
    </div>
  );
}
export function BtnLabel({ vi, en }: { vi: string; en: string }) {
  return (
    <span className="flex flex-col items-center leading-tight">
      <span>{vi}</span>
      <span className="text-[11.5px] font-medium opacity-80" lang="en">
        {en}
      </span>
    </span>
  );
}
export function Logo() {
  return <img src="/gw/app-logo.png" alt="" className="h-14 w-14 self-center" />;
}
export function SignOut() {
  return (
    <a className="text-[12.5px] text-zalo-600 hover:underline" href="/auth/logout">
      Đăng xuất Google · <span lang="en">Sign out of Google</span>
    </a>
  );
}
