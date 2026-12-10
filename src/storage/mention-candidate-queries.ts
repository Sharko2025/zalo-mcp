import type { DatabaseSync } from "node:sqlite";
import { foldVietnameseForSearch } from "../shared/fold-vietnamese-for-search.js";

/**
 * Gợi ý người để nhắc tên (@) khi soạn tin trong nhóm: thành viên nhóm theo kho cộng những người đã nhắn trong nhóm (nhóm
 * đông Zalo không trả đủ danh sách thành viên; khớp đúng điều kiện máy chủ dùng để chặn tag nhầm, resolve-outbox-mentions).
 * Không gợi ý bản thân, không gợi ý người chưa biết tên. Người nhắn gần đây đứng trước, rồi theo tên.
 *
 * `name` là chữ sẽ chèn sau "@" - tên Zalo của người đó (cả nhóm cùng thấy), KHÔNG dùng tên gợi nhớ mình đặt riêng (lộ
 * cho cả nhóm). `alias` chỉ để hiện thêm trong danh sách gợi ý cho mình dễ nhận ra. Lọc theo cả hai, không phân biệt dấu.
 */
export type MentionCandidate = { userId: string; name: string; alias: string | null; avatarUrl: string | null };
export const MAX_MENTION_CANDIDATES = 20;

type Row = { user_id: string; display_name: string | null; sender_name: string | null; alias: string | null; avatar_url: string | null; last_at: string | null };

export function mentionCandidates(db: DatabaseSync, q: { groupId: string; query: string; limit?: number }): MentionCandidate[] {
  const selfUid = (db.prepare("SELECT value FROM meta WHERE key = 'self_uid'").get() as { value: string } | undefined)?.value ?? null;
  const rows = db
    .prepare(
      `WITH people AS (
         SELECT user_id FROM group_members WHERE group_id = :g
         UNION
         SELECT sender_id FROM messages WHERE thread_id = :g AND is_self = 0 AND sender_id IS NOT NULL AND sender_id <> ''
       ),
       posted AS (
         SELECT sender_id, MAX(sent_at) AS last_at,
                (SELECT m2.sender_name FROM messages m2 WHERE m2.thread_id = :g AND m2.sender_id = m.sender_id AND m2.sender_name IS NOT NULL
                 ORDER BY m2.sent_at DESC LIMIT 1) AS sender_name
         FROM messages m WHERE thread_id = :g AND is_self = 0 GROUP BY sender_id
       )
       SELECT p.user_id, c.display_name, po.sender_name, c.alias, c.avatar_url, po.last_at
       FROM people p
       LEFT JOIN contacts c ON c.user_id = p.user_id
       LEFT JOIN posted po ON po.sender_id = p.user_id`,
    )
    .all({ g: q.groupId }) as Row[];
  const needle = foldVietnameseForSearch(q.query.trim());
  const out = rows
    // Mã người Zalo là số (máy chủ cũng chỉ nhận số khi nhắc tên)
    .filter((r) => r.user_id !== selfUid && /^\d+$/.test(r.user_id))
    .map((r) => {
      const name = (r.display_name?.trim() || r.sender_name?.trim() || r.alias?.trim() || "").replace(/\s+/g, " ");
      const alias = r.alias?.trim() && r.alias.trim() !== name ? r.alias.trim() : null;
      return { userId: r.user_id, name, alias, avatarUrl: r.avatar_url, lastAt: r.last_at };
    })
    .filter((c) => c.name && (!needle || foldVietnameseForSearch(`${c.name} ${c.alias ?? ""}`).includes(needle)));
  out.sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? "") || a.name.localeCompare(b.name, "vi"));
  return out.slice(0, q.limit ?? MAX_MENTION_CANDIDATES).map(({ lastAt: _, ...c }) => c);
}
