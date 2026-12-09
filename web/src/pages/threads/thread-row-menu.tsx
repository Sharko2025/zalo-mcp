import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconChatUnread, IconCheckDouble, IconPin } from "../../shared/dashboard-icons";

/** Chỗ mở menu (tọa độ màn hình): bấm ⋯ thì canh phải theo nút, chuột phải thì mở ngay chỗ con trỏ */
export type ThreadRowMenuAt = { x: number; y: number; alignRight: boolean };

const EDGE = 8;

/**
 * Menu của một dòng hội thoại (nút ⋯ khi rê chuột, hoặc chuột phải), như Zalo PC: Ghim / Bỏ ghim, Đánh dấu đã đọc (đang có
 * số / chấm đỏ) hoặc Đánh dấu chưa đọc. Vẽ `fixed` để không bị khung cuộn của danh sách cắt mất; tràn mép màn hình thì
 * đẩy vào trong. Bấm ra ngoài, Esc, cuộn hay đổi cỡ cửa sổ thì đóng.
 */
export function ThreadRowMenu({
  at,
  pinned,
  unread,
  onClose,
  onTogglePin,
  onReadState,
}: {
  at: ThreadRowMenuAt;
  pinned: boolean;
  /** Đang có số đỏ hoặc chấm đỏ: menu có "Đánh dấu đã đọc", không thì "Đánh dấu chưa đọc" */
  unread: boolean;
  onClose: () => void;
  onTogglePin: () => void;
  onReadState: (kind: "read" | "unread") => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.min(Math.max(EDGE, at.alignRight ? at.x - width : at.x), window.innerWidth - width - EDGE);
    const top = at.y + height + EDGE > window.innerHeight ? Math.max(EDGE, at.y - height) : at.y;
    setPos({ left, top });
    el.querySelector<HTMLButtonElement>("button")?.focus();
  }, [at]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const run = (f: () => void) => () => {
    onClose();
    f();
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Thao tác hội thoại"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      className="fixed z-50 w-60 rounded-xl border border-line bg-surface p-1.5 text-[14px] text-ink shadow-[0_8px_30px_rgba(0,0,0,0.18)]"
      onContextMenu={(e) => e.preventDefault()}
    >
      <Item icon={<IconPin size={18} />} onClick={run(onTogglePin)}>
        {pinned ? "Bỏ ghim hội thoại" : "Ghim hội thoại"}
      </Item>
      {unread ? (
        <Item icon={<IconCheckDouble size={18} />} onClick={run(() => onReadState("read"))}>
          Đánh dấu đã đọc
        </Item>
      ) : (
        <Item icon={<IconChatUnread size={18} />} onClick={run(() => onReadState("unread"))}>
          Đánh dấu chưa đọc
        </Item>
      )}
    </div>
  );
}

function Item({ icon, onClick, children }: { icon: ReactNode; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="flex h-[38px] w-full items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-tile focus:bg-tile focus:outline-none"
    >
      <span className="shrink-0 text-ink-soft">{icon}</span>
      {children}
    </button>
  );
}
