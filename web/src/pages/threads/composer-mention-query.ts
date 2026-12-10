/**
 * Đang gõ "@..." để nhắc tên? Xét chữ ngay trước con trỏ (trong cùng một đoạn chữ của ô soạn): có "@" đứng đầu hoặc sau
 * khoảng trắng, sau nó là phần tên đang gõ (tên Zalo có dấu cách: cho tối đa 3 dấu cách, 40 ký tự, không xuống dòng).
 * Trả vị trí "@" và chữ đang tìm; không phải thì null. Thuần.
 */
export const MAX_MENTION_QUERY = 40;

export function mentionQueryAt(textBeforeCaret: string): { at: number; query: string } | null {
  const at = textBeforeCaret.lastIndexOf("@");
  if (at < 0) return null;
  const before = textBeforeCaret[at - 1];
  if (before !== undefined && !/\s/.test(before)) return null;
  const query = textBeforeCaret.slice(at + 1).replace(/ /g, " ");
  if (query.length > MAX_MENTION_QUERY || /\n/.test(query) || /^\s/.test(query) || /\s{2}/.test(query)) return null;
  if ((query.match(/ /g) ?? []).length > 3) return null;
  return { at, query };
}
