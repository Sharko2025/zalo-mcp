import type { MentionCandidate } from "../../archive-api-types";
import { ContactAvatar } from "../../shared/contact-avatar";

/**
 * Danh sách gợi ý khi gõ "@" trong nhóm, nổi ngay trên ô soạn như Zalo: tên Zalo (chữ sẽ chèn), tên gợi nhớ của mình mờ
 * bên cạnh. Bấm chuột hay Enter / Tab để chèn; ↑↓ đổi người (ô soạn bắt phím). Giữ focus ở ô soạn khi bấm.
 */
export function ComposerMentionPicker({
  items,
  active,
  loading,
  onPick,
  onHover,
}: {
  items: MentionCandidate[];
  active: number;
  loading: boolean;
  onPick: (c: MentionCandidate) => void;
  onHover: (i: number) => void;
}) {
  return (
    <div
      role="listbox"
      aria-label="Nhắc tên thành viên"
      onMouseDown={(e) => e.preventDefault()}
      className="absolute bottom-full left-0 z-30 mb-2 max-h-[264px] w-[320px] max-w-[90vw] overflow-y-auto rounded-xl border border-line bg-surface py-1 shadow-lg"
    >
      {items.length === 0 ? (
        <p className="px-3 py-2 text-[13px] text-ink-soft">{loading ? "Đang tìm..." : "Không thấy thành viên nào"}</p>
      ) : (
        items.map((c, i) => (
          <button
            key={c.userId}
            type="button"
            role="option"
            aria-selected={i === active}
            ref={(n) => {
              if (n && i === active) n.scrollIntoView({ block: "nearest" });
            }}
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(c)}
            className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left ${i === active ? "bg-tile" : ""}`}
          >
            <ContactAvatar name={c.name} seed={c.userId} url={c.avatarUrl} size="sm" />
            <span className="min-w-0 flex-1 truncate text-[14px] text-ink">
              {c.name}
              {c.alias && <span className="ml-1.5 text-[12px] text-ink-soft">({c.alias})</span>}
            </span>
          </button>
        ))
      )}
    </div>
  );
}
