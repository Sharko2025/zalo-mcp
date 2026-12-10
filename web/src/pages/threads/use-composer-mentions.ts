import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { MentionCandidate } from "../../archive-api-types";
import { mentionQueryAt } from "./composer-mention-query";
import { mentionHtml } from "./composer-rich-content-writer";

export type MentionSearch = (query: string) => Promise<MentionCandidate[]>;
type PickerState = { query: string; items: MentionCandidate[]; active: number; loading: boolean };
type Anchor = { node: Text; at: number };

const DEBOUNCE_MS = 120;

/**
 * Nhắc tên (@) trong ô soạn của nhóm: gõ "@" (đầu dòng / sau khoảng trắng) thì mở danh sách gợi ý, gõ tiếp để lọc; ↑↓ chọn,
 * Enter / Tab chèn, Esc đóng. Chèn = thay "@chữ đang gõ" bằng một khối "@Tên" (không sửa bên trong được, Xóa là xóa cả khối)
 * cộng một dấu cách, con trỏ đứng sau. `search` null (hội thoại 1-1: Zalo không cho nhắc tên) thì không làm gì.
 */
export function useComposerMentions(el: RefObject<HTMLDivElement | null>, search: MentionSearch | null, onInserted: () => void) {
  const [state, setState] = useState<PickerState | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const anchor = useRef<Anchor | null>(null);
  const dismissed = useRef<Anchor | null>(null);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const close = useCallback(() => {
    seq.current++;
    if (timer.current) clearTimeout(timer.current);
    anchor.current = null;
    setState(null);
  }, []);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  /** Gọi sau mỗi lần gõ / dời con trỏ: mở, lọc lại hoặc đóng danh sách */
  const refresh = useCallback(() => {
    const root = el.current;
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (!search || !root || !sel || !sel.isCollapsed || !node || node.nodeType !== 3 || !root.contains(node)) return close();
    const text = node as Text;
    const hit = mentionQueryAt(text.data.slice(0, sel.anchorOffset));
    if (!hit) return close();
    if (dismissed.current?.node === text && dismissed.current.at === hit.at) return;
    dismissed.current = null;
    const prev = stateRef.current;
    if (prev && anchor.current?.node === text && anchor.current.at === hit.at && prev.query === hit.query) return;
    anchor.current = { node: text, at: hit.at };
    const my = ++seq.current;
    setState({ query: hit.query, items: prev?.items ?? [], active: 0, loading: true });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      search(hit.query).then(
        (items) => my === seq.current && setState({ query: hit.query, items, active: 0, loading: false }),
        () => my === seq.current && setState({ query: hit.query, items: [], active: 0, loading: false }),
      );
    }, DEBOUNCE_MS);
  }, [el, search, close]);

  const pick = useCallback(
    (c: MentionCandidate) => {
      const a = anchor.current;
      const sel = window.getSelection();
      const cur = stateRef.current;
      if (!a || !sel || !cur || !a.node.isConnected) return close();
      const end = sel.anchorNode === a.node ? sel.anchorOffset : Math.min(a.node.length, a.at + 1 + cur.query.length);
      const range = document.createRange();
      range.setStart(a.node, a.at);
      range.setEnd(a.node, end);
      range.deleteContents();
      const tpl = document.createElement("template");
      tpl.innerHTML = mentionHtml(c.userId, `@${c.name}`);
      const chip = tpl.content.firstChild!;
      const space = document.createTextNode(" ");
      // insertNode chèn vào đầu khoảng: chèn dấu cách trước rồi khối nhắc tên, ra "khối + cách"
      range.insertNode(space);
      range.insertNode(chip);
      sel.collapse(space, 1);
      close();
      onInserted();
    },
    [close, onInserted],
  );

  /** Bắt phím khi danh sách đang mở; true = đã xử lý (ô soạn không làm gì thêm) */
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>): boolean => {
      const cur = stateRef.current;
      if (!cur) return false;
      const n = cur.items.length;
      if (e.key === "Escape") {
        dismissed.current = anchor.current;
        close();
        return true;
      }
      if (n === 0) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const step = e.key === "ArrowDown" ? 1 : -1;
        setState({ ...cur, active: (cur.active + step + n) % n });
        return true;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        pick(cur.items[cur.active]!);
        return true;
      }
      return false;
    },
    [close, pick],
  );

  return { state, refresh, close, pick, onKeyDown, setActive: (i: number) => state && setState({ ...state, active: i }) };
}
