import { useSyncExternalStore } from "react";
import type { ArchivedMessage } from "../../archive-api-types";
import type { RichValue } from "./composer-rich-content-reader";
import type { PendingAttachment } from "./use-composer-attachments";

/**
 * Chữ đang gõ dở ở từng hội thoại, như Zalo: đổi hội thoại rồi quay lại vẫn còn. Riêng từng nick.
 * - Chữ + định dạng: lưu trong trình duyệt (localStorage) - tải lại trang, tắt trình duyệt vẫn còn.
 * - File / ảnh trong khay chờ gửi và tin đang trả lời: chỉ giữ trong bộ nhớ của trang (trình duyệt không cho lưu file), tải
 *   lại trang là mất.
 * Gửi ngay / hẹn giờ / Lưu nháp thành công thì ô soạn trống, bản đang gõ tự xóa theo.
 */

export type StoredDraft = { text: string; styles: RichValue["styles"]; mentions?: RichValue["mentions"]; at: number };

const isMention = (m: unknown) => {
  const x = m as { userId?: unknown; text?: unknown; start?: unknown } | null;
  return !!x && typeof x.userId === "string" && typeof x.text === "string" && typeof x.start === "number";
};
export type DraftMap = Record<string, StoredDraft>;

/** Giữ tối đa chừng này hội thoại có chữ gõ dở; quá thì bỏ bản cũ nhất */
export const MAX_DRAFTS = 100;
const storageKey = (account: string) => `zalo-mcp.drafts.${account}`;

/** Đọc bản lưu, bỏ mục hỏng (trình duyệt lưu từ bản cũ, người dùng sửa tay) */
export function parseDrafts(raw: string | null): DraftMap {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: DraftMap = {};
    for (const [id, d] of Object.entries(v as Record<string, unknown>)) {
      const x = d as Partial<StoredDraft> | null;
      if (x && typeof x.text === "string" && x.text !== "" && Array.isArray(x.styles) && typeof x.at === "number") {
        const mentions = Array.isArray(x.mentions) ? x.mentions.filter(isMention) : [];
        out[id] = mentions.length > 0 ? { text: x.text, styles: x.styles, mentions, at: x.at } : { text: x.text, styles: x.styles, at: x.at };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Ghi / xóa bản đang gõ của một hội thoại (chữ rỗng = xóa); quá MAX_DRAFTS thì bỏ bản cũ nhất */
export function withDraft(map: DraftMap, threadId: string, value: RichValue, now: number): DraftMap {
  const next = { ...map };
  if (!value.text.trim()) delete next[threadId];
  else next[threadId] = value.mentions?.length ? { text: value.text, styles: value.styles, mentions: value.mentions, at: now } : { text: value.text, styles: value.styles, at: now };
  const ids = Object.keys(next);
  if (ids.length > MAX_DRAFTS) {
    ids.sort((a, b) => next[a]!.at - next[b]!.at);
    for (const id of ids.slice(0, ids.length - MAX_DRAFTS)) delete next[id];
  }
  return next;
}

/** Dòng "Đang soạn: ..." ở danh sách hội thoại: một dòng, gọn khoảng trắng */
export function draftPreviewText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// ---------- Kho trong trang: một bản cho mỗi nick, đọc localStorage một lần ----------

const cache = new Map<string, DraftMap>();
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version += 1;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function draftsOf(account: string): DraftMap {
  let m = cache.get(account);
  if (!m) {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(storageKey(account));
    } catch {
      /* trình duyệt chặn localStorage: chỉ giữ trong trang */
    }
    m = parseDrafts(raw);
    cache.set(account, m);
  }
  return m;
}

export function loadDraft(account: string, threadId: string): RichValue | null {
  const d = draftsOf(account)[threadId];
  if (!d) return null;
  return d.mentions?.length ? { text: d.text, styles: d.styles, mentions: d.mentions } : { text: d.text, styles: d.styles };
}

/**
 * Lưu theo từng phím gõ. Danh sách hội thoại chỉ vẽ lại khi bản đang gõ có / mất, hoặc lúc rời hội thoại
 * (`notifyDraftsChanged`): dòng của hội thoại đang mở không hiện "Đang soạn", khỏi vẽ lại cả danh sách mỗi phím.
 */
export function saveDraft(account: string, threadId: string, value: RichValue): void {
  const before = draftsOf(account);
  const next = withDraft(before, threadId, value, Date.now());
  const presenceChanged = Boolean(before[threadId]) !== Boolean(next[threadId]);
  cache.set(account, next);
  try {
    localStorage.setItem(storageKey(account), JSON.stringify(next));
  } catch {
    /* hết chỗ / bị chặn: vẫn giữ trong trang */
  }
  if (presenceChanged) notify();
}

/** Rời hội thoại: danh sách vẽ lại để dòng vừa rời hiện đúng chữ "Đang soạn" mới nhất */
export function notifyDraftsChanged(): void {
  notify();
}

/** Bản đang gõ của mọi hội thoại thuộc nick này, cho danh sách hội thoại (vẽ lại khi bản đang gõ đổi) */
export function useDraftTexts(account: string): DraftMap {
  useSyncExternalStore(subscribe, () => version);
  return draftsOf(account);
}

// ---------- Phần chỉ giữ trong trang: file chờ gửi + tin đang trả lời ----------

type SessionExtras = { attachments: PendingAttachment[]; replyTarget: ArchivedMessage | null };
const extras = new Map<string, SessionExtras>();
const extrasKey = (account: string, threadId: string) => `${account}\n${threadId}`;

export function loadDraftExtras(account: string, threadId: string): SessionExtras {
  return extras.get(extrasKey(account, threadId)) ?? { attachments: [], replyTarget: null };
}

export function saveDraftAttachments(account: string, threadId: string, attachments: PendingAttachment[]): void {
  const cur = loadDraftExtras(account, threadId);
  setExtras(account, threadId, { ...cur, attachments });
}

export function saveDraftReplyTarget(account: string, threadId: string, replyTarget: ArchivedMessage | null): void {
  const cur = loadDraftExtras(account, threadId);
  setExtras(account, threadId, { ...cur, replyTarget });
}

function setExtras(account: string, threadId: string, v: SessionExtras): void {
  const k = extrasKey(account, threadId);
  if (v.attachments.length === 0 && !v.replyTarget) extras.delete(k);
  else extras.set(k, v);
}
