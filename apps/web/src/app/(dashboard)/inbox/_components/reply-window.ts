/**
 * Luật trả lời Messenger hiện trên ô soạn của Hộp thư (thiết kế «Tương tác Facebook»: đồng hồ 24 giờ trên ô soạn).
 *
 * TRẠNG THÁI lấy từ máy chủ (`can_reply` + `reply_mode`, máy chủ còn hỏi lại Facebook trước khi chặn); máy khách chỉ tính
 * THỜI GIAN CÒN LẠI từ `last_inbound_at` để hiện đồng hồ — cùng mốc với `mod-facebook/src/inbox.rs`:
 *   - dưới 24 giờ kể từ tin cuối của khách: nhắn tự do (`standard`);
 *   - 24 giờ đến dưới 7 ngày: chỉ nhân viên trả lời tay, tin gửi kèm thẻ trả lời của nhân viên (`human_agent`);
 *   - từ 7 ngày: khoá (`closed`).
 */
export const HOUR_MS = 60 * 60 * 1000
export const MESSAGING_WINDOW_MS = 24 * HOUR_MS
export const HUMAN_AGENT_WINDOW_MS = 7 * MESSAGING_WINDOW_MS
/** Còn ít hơn mốc này trong 24 giờ ⇒ nhắc ở danh sách + tô màu cảnh báo trên ô soạn. */
export const SOON_MS = 2 * HOUR_MS

export type ReplyState = "standard" | "human_agent" | "closed"

export interface ReplyWindowSource {
  can_reply: boolean
  reply_mode?: "standard" | "human_agent" | "closed"
  last_inbound_at: string | null
}

export function replyState(c: Pick<ReplyWindowSource, "can_reply" | "reply_mode">): ReplyState {
  if (!c.can_reply || c.reply_mode === "closed") return "closed"
  return c.reply_mode === "human_agent" ? "human_agent" : "standard"
}

/** Thời gian còn lại của trạng thái hiện tại (ms, không âm); không có mốc tin khách / đã khoá ⇒ null. */
export function replyMsLeft(c: ReplyWindowSource, now: number): number | null {
  const state = replyState(c)
  if (state === "closed" || !c.last_inbound_at) return null
  const at = Date.parse(c.last_inbound_at)
  if (Number.isNaN(at)) return null
  const end = at + (state === "human_agent" ? HUMAN_AGENT_WINDOW_MS : MESSAGING_WINDOW_MS)
  return Math.max(0, end - now)
}

/** «3 ngày 4 giờ» · «20 giờ 24 phút» · «40 phút» · «dưới 1 phút». */
export function formatLeft(ms: number): string {
  const totalMin = Math.floor(ms / 60_000)
  if (totalMin < 1) return "dưới 1 phút"
  const days = Math.floor(totalMin / (24 * 60))
  const hours = Math.floor((totalMin % (24 * 60)) / 60)
  const mins = totalMin % 60
  if (days > 0) return hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`
  if (hours > 0) return mins > 0 ? `${hours} giờ ${mins} phút` : `${hours} giờ`
  return `${mins} phút`
}

export interface ReplyWindowNote {
  state: ReplyState
  /** Dòng ngắn trên ô soạn. */
  text: string
  /** Giải thích luật (title / dòng phụ). */
  hint: string
  warn: boolean
}

export const CLOSED_REASON =
  "Đã quá 7 ngày kể từ tin nhắn gần nhất của khách — Messenger không cho gửi tin chủ động. Có thể trả lời khi khách nhắn lại (hoặc trả lời trong Inbox của Fanpage)."

export function replyWindowNote(c: ReplyWindowSource, now: number): ReplyWindowNote {
  const state = replyState(c)
  if (state === "closed") return { state, text: "Đã khoá trả lời", hint: CLOSED_REASON, warn: true }
  const left = replyMsLeft(c, now)
  if (state === "human_agent") {
    return {
      state,
      text: left === null ? "Trả lời tay" : `Trả lời tay · còn ${formatLeft(left)}`,
      hint: "Khách nhắn đã quá 24 giờ: chỉ nhân viên trả lời trực tiếp, trong 7 ngày kể từ tin cuối của khách. Tin gửi kèm thẻ trả lời của nhân viên.",
      warn: true,
    }
  }
  return {
    state,
    text: left === null ? "Trong 24 giờ" : `Còn ${formatLeft(left)}`,
    hint: "Facebook cho nhắn tự do trong 24 giờ kể từ tin cuối của khách.",
    warn: left !== null && left < SOON_MS,
  }
}

/**
 * Dòng nhắc ở danh sách hội thoại: chỉ khi sắp hết 24 giờ (thiết kế: «còn 40 phút trong 24 giờ»). Dòng danh sách chỉ có
 * `last_inbound_at` (không có trạng thái máy chủ) ⇒ tính thẳng theo mốc 24 giờ.
 */
export function listSignal(c: { last_inbound_at?: string | null }, now: number): string | null {
  const at = c.last_inbound_at ? Date.parse(c.last_inbound_at) : Number.NaN
  if (Number.isNaN(at)) return null
  const left = at + MESSAGING_WINDOW_MS - now
  if (left <= 0 || left >= SOON_MS) return null
  return `còn ${formatLeft(left)} trong 24 giờ`
}
