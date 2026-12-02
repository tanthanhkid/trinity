/* Tổng quan «Tương tác Facebook» (thiết kế tong-quan): logic thuần — đếm tin chờ / sắp quá 24 giờ, «Cần xử lý», trạng thái
 * «Kết nối của Fanpage này». Chỉ đọc dữ liệu thật từ API; thiếu dữ liệu thì không có mục, KHÔNG số mẫu. */

import type { FacebookConversation, FacebookPageView } from '@/app/(dashboard)/settings/_components/integrations/use-facebook'

const HOUR = 3_600_000
/** Còn ≤ 4 giờ là quá 24 giờ ⇒ «sắp quá 24 giờ». */
export const EXPIRING_FROM_MS = 20 * HOUR
export const WINDOW_MS = 24 * HOUR

export type AwaitingConversation = Pick<FacebookConversation, 'page_id' | 'last_inbound_at' | 'reply_mode'> & { can_reply?: boolean }

/** Hội thoại đang chờ trả lời của Page (`pageId` null = mọi Page): tổng + số sắp hết 24 giờ (20–24 giờ từ tin cuối của khách). */
export function awaitingSummary(rows: readonly AwaitingConversation[], pageId: string | null, now: number): { waiting: number; expiring: number } {
  let waiting = 0
  let expiring = 0
  for (const c of rows) {
    if (pageId && c.page_id !== pageId) continue
    // Quá 7 ngày (khoá) không còn trả lời được ⇒ không phải «tin chờ».
    if (c.reply_mode === 'closed' || c.can_reply === false) continue
    waiting++
    const t = c.last_inbound_at ? Date.parse(c.last_inbound_at) : Number.NaN
    if (Number.isNaN(t)) continue
    const age = now - t
    if (age >= EXPIRING_FROM_MS && age < WINDOW_MS && c.reply_mode !== 'human_agent') expiring++
  }
  return { waiting, expiring }
}

export type ConnTone = 'ok' | 'warn' | 'bad' | 'off'
export interface ConnRow {
  key: 'messenger' | 'comments' | 'posting'
  label: string
  tone: ConnTone
  note: string
}

/** Ba dòng «Kết nối của Fanpage này» từ dữ liệu Page (không đoán: chưa biết thì ghi trạng thái, không tô xanh). */
export function pageConnectionRows(p: FacebookPageView): ConnRow[] {
  const broken = p.disconnected || p.token_status === 'invalid' || p.token_status === 'expired'
  const inbound: Pick<ConnRow, 'tone' | 'note'> = broken
    ? { tone: 'bad', note: 'Mất quyền — cần nối lại' }
    : !p.is_active
      ? { tone: 'off', note: 'Đang tắt' }
      : !p.subscribed
        ? { tone: 'warn', note: 'Chưa nhận tin' }
        : { tone: 'ok', note: 'Đang nhận' }
  const posting: Pick<ConnRow, 'tone' | 'note'> = broken
    ? { tone: 'bad', note: 'Mất quyền — cần nối lại' }
    : p.posting === 'on'
      ? { tone: 'ok', note: 'Đăng được' }
      : p.posting === 'removed'
        ? { tone: 'off', note: 'Đã gỡ' }
        : { tone: 'off', note: 'Chưa bật' }
  return [
    { key: 'messenger', label: 'Tin nhắn Messenger', ...inbound },
    { key: 'comments', label: 'Bình luận', ...inbound },
    { key: 'posting', label: 'Đăng bài', ...posting },
  ]
}

export interface AttentionItem {
  key: string
  tone: 'warn' | 'bad'
  badge: string
  title: string
  sub?: string
  cta: string
  href: string
}

/** «Cần xử lý»: chỉ những khoảnh khắc hỏng có dữ liệu thật — Page mất quyền, tin sắp quá 24 giờ, bài đăng lỗi, đề xuất chờ duyệt. */
export function attentionItems(o: {
  page: FacebookPageView | null
  expiring: number
  failedPosts: number
  pendingAi: number
}): AttentionItem[] {
  const out: AttentionItem[] = []
  if (o.page && (o.page.disconnected || o.page.token_status === 'invalid' || o.page.token_status === 'expired')) {
    out.push({
      key: 'page', tone: 'bad', badge: 'Mất quyền', title: `Fanpage «${o.page.name}» cần nối lại`,
      sub: 'Tin mới và bài hẹn giờ của Fanpage này đang dừng', cta: 'Nối lại', href: '/connections?muc=facebook',
    })
  }
  if (o.expiring > 0) {
    out.push({
      key: 'expiring', tone: 'warn', badge: 'Sắp hết hạn', title: `${o.expiring} khách sắp quá 24 giờ chưa được trả lời`,
      sub: 'Sau 24 giờ chỉ còn trả lời tay tới 7 ngày', cta: 'Trả lời', href: '/inbox?kenh=facebook',
    })
  }
  if (o.failedPosts > 0) {
    out.push({
      key: 'posts', tone: 'bad', badge: 'Lỗi', title: `${o.failedPosts} bài đăng không lên được Fanpage`,
      sub: 'Mở Lịch đăng bài để xem lý do và thử lại', cta: 'Xem', href: '/marketing/noi-dung/lich',
    })
  }
  if (o.pendingAi > 0) {
    out.push({
      key: 'ai', tone: 'warn', badge: 'Chờ duyệt', title: `${o.pendingAi} việc đang chờ bạn duyệt`,
      cta: 'Duyệt', href: '/dashboard?ai_action=cho-duyet',
    })
  }
  return out
}

/** Bài lỗi: mục đăng Facebook `failed` của tài khoản đăng bài có `external_id` = id Page; không có Page đang chọn (người xem không
 * có bộ chọn Page) ⇒ mọi tài khoản Facebook. */
export function countFailedPosts(
  posts: readonly { targets: readonly { account_id: number; network: string; status: string }[] }[],
  accounts: readonly { id: number; external_id?: string | null }[],
  pageId: string | null,
): number {
  const failed = (keep: (accountId: number) => boolean) =>
    posts.filter((p) => p.targets.some((t) => t.network === 'facebook' && t.status === 'failed' && keep(t.account_id))).length
  if (!pageId) return failed(() => true)
  const ids = new Set(accounts.filter((a) => a.external_id === pageId).map((a) => a.id))
  if (ids.size === 0) return 0
  return failed((id) => ids.has(id))
}
