import { useSyncExternalStore } from "react";
import { faviconBadgeLabel, tabTitle } from "./tab-title-format";

/**
 * Tên + icon tab trình duyệt: dashboard shell báo số hội thoại chưa đọc, trang đang xem báo tên hội thoại / tên trang. Có tin
 * chưa đọc thì vẽ chấm đỏ kèm số đè lên icon gốc (canvas), hết thì trả icon gốc.
 */
const state = { unread: 0, page: null as string | null };
const ICON_SRC = "/favicon-32.png";
let iconImage: HTMLImageElement | null = null;
let originalHrefs: Map<HTMLLinkElement, string> | null = null;
let drawnLabel = "";

const listeners = new Set<() => void>();

export function setTabUnread(unreadThreads: number): void {
  const next = Math.max(0, Math.floor(unreadThreads));
  const changed = next !== state.unread;
  state.unread = next;
  apply();
  if (changed) listeners.forEach((l) => l());
}

/** Số hội thoại chưa đọc hiện tại (nút "Đánh dấu tất cả đã đọc" chỉ hiện khi > 0) */
export function useTabUnreadCount(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state.unread,
  );
}

export function setTabPage(page: string | null): void {
  state.page = page;
  apply();
}

function apply(): void {
  document.title = tabTitle(state.unread, state.page);
  const label = faviconBadgeLabel(state.unread);
  if (label !== drawnLabel) {
    drawnLabel = label;
    drawFavicon(label);
  }
}

function iconLinks(): HTMLLinkElement[] {
  return [...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')];
}

function drawFavicon(label: string): void {
  if (!originalHrefs) originalHrefs = new Map(iconLinks().map((l) => [l, l.href]));
  if (!label) {
    for (const [l, href] of originalHrefs) l.href = href;
    return;
  }
  const paint = () => {
    // Số đã đổi trong lúc chờ ảnh: lần vẽ sau lo. Ảnh hỏng (naturalWidth 0) thì drawImage ném lỗi: thôi, giữ icon cũ
    if (label !== drawnLabel || !iconImage || iconImage.naturalWidth === 0) return;
    const size = 32;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext("2d");
    if (!g) return;
    g.drawImage(iconImage, 0, 0, size, size);
    const r = label.length > 1 ? 10 : 9;
    const cx = size - r;
    const cy = r;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fillStyle = "#e5252a";
    g.fill();
    g.fillStyle = "#ffffff";
    g.font = `bold ${label.length > 1 ? 12 : 15}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, cx, cy + 1);
    const url = canvas.toDataURL("image/png");
    for (const l of iconLinks()) l.href = url;
  };
  if (iconImage?.complete) return paint();
  if (!iconImage) {
    iconImage = new Image();
    iconImage.src = ICON_SRC;
  }
  iconImage.addEventListener("load", paint, { once: true });
}
