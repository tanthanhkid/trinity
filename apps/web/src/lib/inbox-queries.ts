import apiClient from './api-client'

/**
 * Truy vấn của Hộp thư (`/inbox`). Tách khỏi component để `route-prefetch.ts` nạp trước dữ liệu khi rê chuột vào mục
 * menu mà không kéo cả màn vào gói dùng chung. Khoá và tham số PHẢI giống hệt nhau giữa chỗ nạp trước và màn.
 */

/** Một dòng của `GET /interactions` (server `mod-deals/src/interactions.rs`). */
export interface Interaction {
  key: string
  channel: "facebook" | "zalo"
  type: "comment" | "message"
  page_id: string | null
  channel_name: string
  at: string
  customer_name: string | null
  contact_id: number | null
  text: string | null
  post_url: string | null
  rule_name: string | null
  auto_result: string | null
  hidden: boolean
  status: "unanswered" | "auto" | "staff" | "answered"
  ref: { comment_id?: string; conversation_id?: number; thread_id?: number }
  /** Chỉ dòng tin nhắn. */
  unread_count?: number
  /** Chỉ dòng tin nhắn: tin cuối của khách (đồng hồ 24 giờ ở danh sách). */
  last_inbound_at?: string | null
}
export interface InteractionPage { data: Interaction[]; next_before: string | null }

/**
 * Phân trang lùi theo `before` (máy chủ tính BAO GỒM mốc để không mất dòng trùng giờ ⇒ trang sau có thể lặp vài dòng; màn
 * lọc trùng theo `key`).
 *
 * Hộp thư chỉ Facebook (thiết kế «Tương tác Facebook»): MỘT danh sách tin Messenger + bình luận của Fanpage đang chọn ở
 * thanh bên. `pageId` null (chưa chọn được Page, vd thành viên không có quyền xem danh sách Page) ⇒ mọi Page — máy chủ vẫn
 * lọc theo quyền. Lọc Page làm ở máy chủ (`page_id` của `/interactions`).
 */
export interface FacebookInboxFilter { pageId: string | null; type: "" | "comment" | "message"; unanswered: boolean; q: string }
export const FB_INBOX_LIMIT = 60
export const EMPTY_FB_INBOX_FILTER: FacebookInboxFilter = { pageId: null, type: "", unanswered: false, q: "" }

export function facebookInboxParams(f: FacebookInboxFilter, before?: string | null): Record<string, string | number> {
  const p: Record<string, string | number> = { channel: "facebook", limit: FB_INBOX_LIMIT }
  if (f.pageId) p.page_id = f.pageId
  if (f.type) p.type = f.type
  if (f.unanswered) p.status = "unanswered"
  if (f.q.trim()) p.q = f.q.trim()
  if (before) p.before = before
  return p
}

export const facebookInboxKey = (f: FacebookInboxFilter) => ['interactions', 'facebook-inbox', f] as const

export async function fetchFacebookInbox(f: FacebookInboxFilter, before?: string | null): Promise<InteractionPage> {
  return (await apiClient.get<InteractionPage>('/interactions', { params: facebookInboxParams(f, before) })).data
}

/** Số liệu hôm nay của Facebook + Zalo (`GET /interactions/stats`) — Tổng quan dùng. */
export interface InteractionStats { messages_today: number; comments_today: number; auto_handled_today: number; unanswered_7d: number }

export const INTERACTION_STATS_KEY = ['interactions', 'stats'] as const

export async function fetchInteractionStats(): Promise<InteractionStats> {
  return (await apiClient.get<InteractionStats>('/interactions/stats')).data
}
