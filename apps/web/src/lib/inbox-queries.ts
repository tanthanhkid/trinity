import apiClient from './api-client'

/**
 * Truy vấn của Hộp thư (`/inbox`). Tách khỏi component để `route-prefetch.ts` nạp trước dữ liệu khi rê chuột vào mục
 * menu mà không kéo cả màn vào gói dùng chung. Khoá và tham số PHẢI giống hệt nhau giữa chỗ nạp trước và màn.
 */
export interface InteractionFilter { type: "" | "comment" | "message"; channel: "" | "facebook" | "zalo"; unanswered: boolean; rule: "" | "1" | "0"; from: string; to: string; q: string }
export const EMPTY_FILTER: InteractionFilter = { type: "", channel: "", unanswered: false, rule: "", from: "", to: "", q: "" }

const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Bộ lọc «Tương tác» ⇄ tham số URL của `/inbox` (để F5 / Back / chép link giữ đúng bộ lọc). Tên tham số tiếng Việt không dấu,
 * không trùng `kenh` (tab kênh của Hộp thư): `q`, `loai` (binh-luan|tin-nhan), `nguon` (facebook|zalo), `luat` (co|khong),
 * `chua_tra_loi=1`, `tu`, `den` (YYYY-MM-DD). Giá trị lạ ⇒ bỏ qua.
 */
export function filterFromParams(p: Pick<URLSearchParams, "get">): InteractionFilter {
  const loai = p.get("loai")
  const nguon = p.get("nguon")
  const luat = p.get("luat")
  const tu = p.get("tu") ?? ""
  const den = p.get("den") ?? ""
  return {
    q: p.get("q") ?? "",
    type: loai === "binh-luan" ? "comment" : loai === "tin-nhan" ? "message" : "",
    channel: nguon === "facebook" || nguon === "zalo" ? nguon : "",
    rule: luat === "co" ? "1" : luat === "khong" ? "0" : "",
    unanswered: p.get("chua_tra_loi") === "1",
    from: DAY.test(tu) ? tu : "",
    to: DAY.test(den) ? den : "",
  }
}

export function filterToQuery(f: InteractionFilter): Record<string, string | null> {
  return {
    q: f.q || null,
    loai: f.type === "comment" ? "binh-luan" : f.type === "message" ? "tin-nhan" : null,
    nguon: f.channel || null,
    luat: f.rule === "1" ? "co" : f.rule === "0" ? "khong" : null,
    chua_tra_loi: f.unanswered ? "1" : null,
    tu: f.from || null,
    den: f.to || null,
  }
}

export function filterParams(f: InteractionFilter): Record<string, string> {
  const p: Record<string, string> = {}
  if (f.type) p.type = f.type
  if (f.channel) p.channel = f.channel
  if (f.unanswered) p.status = "unanswered"
  if (f.rule) p.has_rule = f.rule
  if (f.from) p.from = `${f.from}T00:00:00+07:00`
  if (f.to) p.to = `${f.to}T23:59:59+07:00`
  if (f.q.trim()) p.q = f.q.trim()
  return p
}


export interface InteractionStats { messages_today: number; comments_today: number; auto_handled_today: number; unanswered_7d: number }

export const INTERACTION_STATS_KEY = ['interactions', 'stats'] as const
export const interactionListKey = (f: InteractionFilter) => ['interactions', 'list', f] as const

export async function fetchInteractionStats(): Promise<InteractionStats> {
  return (await apiClient.get<InteractionStats>('/interactions/stats')).data
}

export async function fetchInteractions<T = { data: unknown[]; next_before: string | null }>(f: InteractionFilter): Promise<T> {
  return (await apiClient.get('/interactions', { params: { ...filterParams(f), limit: 60 } })).data
}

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
}
export interface InteractionPage { data: Interaction[]; next_before: string | null }

/**
 * Hộp thư chỉ Facebook (thiết kế «Tương tác Facebook»): MỘT danh sách tin Messenger + bình luận của Fanpage đang chọn ở
 * thanh bên. `pageId` null (chưa chọn được Page, vd thành viên không có quyền xem danh sách Page) ⇒ mọi Page — máy chủ vẫn
 * lọc theo quyền. Lọc Page làm ở máy chủ (`page_id` của `/interactions`).
 */
export interface FacebookInboxFilter { pageId: string | null; type: "" | "comment" | "message"; unanswered: boolean; q: string }
export const FB_INBOX_LIMIT = 60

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
