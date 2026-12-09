import { useCallback, useState } from "react";
import type { ThreadListItem } from "../../archive-api-types";
import { IconLink, IconPaperclip } from "../../shared/action-and-media-icons";
import { IconPin } from "../../shared/dashboard-icons";
import { IconZaloGroup, IconZaloImage, IconZaloSticker, IconZaloVideo, IconZaloVoice } from "../../shared/zalo-style-icons";
import { ThreadAvatar } from "../../shared/thread-avatar";
import { threadDisplayName } from "../../shared/thread-kind-badge";
import { threadBadgeLabel } from "../../shared/tab-title-format";
import { previewParts, zaloListTime, type PreviewIcon } from "../../shared/zalo-list-time-and-preview";
import { draftPreviewText } from "./composer-draft-store";
import { ThreadRowMenu, type ThreadRowMenuAt } from "./thread-row-menu";

/**
 * Một dòng hội thoại kiểu Zalo: avatar (nhóm không có ảnh thì ghép avatar thành
 * viên), tên, giờ tương đối, và dòng xem trước tin cuối ("Bạn: 📎 file.mp4").
 * Không có nhãn nhóm/bạn bè - nhìn avatar và dòng tin là đủ hiểu.
 *
 * Có tin chưa đọc: số đỏ góc avatar (quá 5 ghi "5+"), tên + dòng xem trước đậm, giờ xanh - như Zalo PC. Hội thoại đang mở
 * không hiện số (đang xem là đã đọc). Tự đánh dấu chưa đọc: chấm đỏ không số (hiện cả ở hội thoại đang mở, tới khi đổi
 * hội thoại rồi quay lại). Có chữ gõ dở chưa gửi: dòng xem trước thành "Đang soạn: ..." chữ đỏ.
 *
 * Rê chuột: nút ⋯ thay chỗ giờ; bấm ⋯ hoặc chuột phải vào dòng mở menu Ghim / Đánh dấu đã đọc / chưa đọc.
 */
export function ThreadListRow({
  t,
  active,
  timeZone,
  onSelect,
  onTogglePin,
  onReadState,
  draft = null,
}: {
  t: ThreadListItem;
  /** Chữ đang gõ dở ở hội thoại này (không hiện ở hội thoại đang mở) */
  draft?: string | null;
  active: boolean;
  timeZone: string;
  onSelect: (threadId: string) => void;
  onTogglePin: (t: ThreadListItem) => void;
  /** Menu: đánh dấu đã đọc / chưa đọc */
  onReadState: (t: ThreadListItem, kind: "read" | "unread") => void;
}) {
  const name = threadDisplayName(t.name);
  const preview = previewParts(t.lastMessage, t.threadType);
  const badge = active ? "" : threadBadgeLabel(t.unreadCount);
  const dot = badge === "" && t.markedUnread;
  const unread = badge !== "" || dot;
  const draftText = !active && draft ? draftPreviewText(draft) : "";
  const [menuAt, setMenuAt] = useState<ThreadRowMenuAt | null>(null);
  const closeMenu = useCallback(() => setMenuAt(null), []);

  return (
    <div
      className={`group relative transition-colors ${active ? "bg-zalo-50 dark:bg-zalo-500/15" : menuAt ? "bg-tile/70" : "hover:bg-tile/70"}`}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuAt({ x: e.clientX, y: e.clientY, alignRight: false });
      }}
    >
      <button
        type="button"
        onClick={() => onSelect(t.threadId)}
        aria-current={active ? "true" : undefined}
        className="flex w-full cursor-pointer items-center gap-3 px-4 py-[15px] text-left"
      >
        <span className="relative shrink-0">
          <ThreadAvatar t={t} />
          {unread && (
            <span
              aria-label={`${badge} tin chưa đọc`}
              className="absolute -right-1.5 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#e5252a] px-1.5 text-[11px] font-bold leading-none text-white ring-2 ring-surface"
            >
              {badge}
            </span>
          )}
          {dot && (
            <span
              aria-label="Đánh dấu chưa đọc"
              className="absolute -right-0.5 top-0 h-3.5 w-3.5 rounded-full bg-[#e5252a] ring-2 ring-surface"
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {/* Nhóm có biểu tượng người trước tên, như Zalo PC */}
              {t.threadType === "group" && <IconZaloGroup size={18} className="shrink-0 text-ink-soft" />}
              <span className={`min-w-0 truncate text-[16px] text-ink ${unread ? "font-semibold" : ""}`}>{name}</span>
            </span>
            {/* Rê chuột / mở menu: giờ nhường chỗ cho nút ⋯ (giữ chỗ để tên không nhảy) */}
            <span
              className={`shrink-0 text-[12px] ${unread ? "font-semibold text-zalo-500" : "text-ink-soft"} ${menuAt ? "invisible" : "group-hover:invisible"}`}
            >
              {zaloListTime(t.lastMessageAt, timeZone)}
            </span>
          </span>
          <span className={`mt-1 flex min-w-0 items-center gap-1 pr-6 text-[14px] ${unread && !draftText ? "font-medium text-ink" : "text-ink-soft"}`}>
            {draftText ? (
              <>
                <span className="shrink-0 font-semibold text-red-600 dark:text-red-400">Đang soạn:</span>
                <span className="min-w-0 truncate">{draftText}</span>
              </>
            ) : (
              <>
                {/* Tên người gửi dài (vd kèm số điện thoại) thì cắt "...", tối đa 60% dòng - không đẩy dòng rộng ra làm cả danh sách cuộn ngang */}
                {preview.prefix && <span className="max-w-[60%] shrink-0 truncate">{preview.prefix}</span>}
                {preview.icon && <PreviewIconGlyph icon={preview.icon} />}
                <span className="min-w-0 truncate">{preview.text}</span>
              </>
            )}
          </span>
        </span>
      </button>
      {/* Đinh ghim ở góc dưới phải như Zalo; rê chuột thì thành nút ghim / bỏ ghim */}
      <button
        type="button"
        onClick={() => onTogglePin(t)}
        title={t.pinned ? "Bỏ ghim hội thoại" : "Ghim hội thoại lên đầu"}
        aria-label={t.pinned ? "Bỏ ghim hội thoại" : "Ghim hội thoại lên đầu"}
        className={`absolute bottom-2.5 right-3 rounded-md p-1 hover:bg-line ${
          t.pinned ? "text-ink-soft" : "text-ink-soft/70 opacity-0 focus:opacity-100 group-hover:opacity-100"
        }`}
      >
        <IconPin size={15} className={t.pinned ? "fill-current" : ""} />
      </button>
      <button
        type="button"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenuAt((cur) => (cur ? null : { x: r.right, y: r.bottom + 4, alignRight: true }));
        }}
        onPointerDown={(e) => menuAt && e.stopPropagation()}
        title="Thêm"
        aria-label="Thêm thao tác"
        aria-haspopup="menu"
        aria-expanded={menuAt !== null}
        className={`absolute right-3 top-3 flex h-6 w-7 items-center justify-center rounded-md text-[18px] leading-none text-ink hover:bg-line ${
          menuAt ? "bg-line opacity-100" : "opacity-0 focus:opacity-100 group-hover:opacity-100"
        }`}
      >
        <span aria-hidden="true" className="-mt-2">…</span>
      </button>
      {menuAt && (
        <ThreadRowMenu
          at={menuAt}
          pinned={t.pinned}
          unread={t.unreadCount > 0 || t.markedUnread}
          onClose={closeMenu}
          onTogglePin={() => onTogglePin(t)}
          onReadState={(kind) => onReadState(t, kind)}
        />
      )}
    </div>
  );
}

/** Biểu tượng nhỏ trước chữ xem trước, vẽ theo Zalo PC: file, ảnh, video, link, sticker, tin thoại */
function PreviewIconGlyph({ icon }: { icon: PreviewIcon }) {
  const Glyph = { file: IconPaperclip, image: IconZaloImage, video: IconZaloVideo, link: IconLink, sticker: IconZaloSticker, voice: IconZaloVoice }[icon];
  return <Glyph size={17} strokeWidth={1.6} className="shrink-0" />;
}
