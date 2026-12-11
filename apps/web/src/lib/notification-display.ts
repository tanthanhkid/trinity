import {
  ArrowRightLeft, AtSign, Bell, Bot, Briefcase, CalendarCheck, CalendarX, Inbox, Info, Link2, ListTodo, Megaphone,
  MessageCircle, MessageSquare, MessageSquareText, Newspaper, Receipt, Send, Trophy, UserCheck, UserPlus, UserRound, UserX,
  Users, Wallet,
} from 'lucide-react'

// ---------------------------------------------------------------------------
// Category routing — dùng chung giữa notifications-bell + notification-panel.
// ---------------------------------------------------------------------------

/**
 * Các event_type thuộc nhóm "Tin nhắn & đề cập" (icon MessageSquare).
 * Tất cả event còn lại → nhóm "Thông báo" (icon Bell).
 */
export const MESSAGE_EVENT_TYPES = new Set([
  'chat.tag',
])

export function isMessageEvent(eventType: string | null): boolean {
  return !!eventType && MESSAGE_EVENT_TYPES.has(eventType)
}

export function formatRelativeTime(dateStr: string): string {
  const now = Date.now()
  const date = new Date(dateStr).getTime()
  const diffMs = now - date
  const diffMin = Math.floor(diffMs / 60_000)

  if (diffMin < 1) return 'Vừa xong'
  if (diffMin < 60) return `${diffMin} phút trước`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} giờ trước`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 7) return `${diffDay} ngày trước`

  return new Date(dateStr).toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Mức quan trọng: quyết định vạch màu bên trái + nhãn ở dòng thông báo. */
export type NotifyLevel = 'critical' | 'action' | 'success' | 'info'

export type EventStyle = {
  icon: typeof Bell
  /** Màu ô icon theo CHỦ ĐỀ (Fanpage, khách hàng, thương vụ…). */
  iconClass: string
  dotClass: string
  /** Tên chủ đề hiện thành nhãn nhỏ. */
  topic: string
  level: NotifyLevel
}

export const LEVEL_UI: Record<NotifyLevel, { label: string; bar: string; badge: string }> = {
  critical: { label: 'Khẩn', bar: 'bg-red-500', badge: 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-500/15 dark:text-red-300 dark:ring-red-500/30' },
  action: { label: 'Cần xử lý', bar: 'bg-amber-500', badge: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30' },
  success: { label: 'Tốt', bar: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30' },
  info: { label: 'Thông tin', bar: 'bg-slate-300 dark:bg-slate-600', badge: 'bg-slate-50 text-slate-600 ring-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:ring-slate-500/30' },
}

// Màu theo chủ đề (lớp Tailwind phải là chuỗi tĩnh).
const T = {
  fanpage: { iconClass: 'text-blue-700 bg-blue-50 ring-1 ring-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:ring-blue-500/30', dotClass: 'bg-blue-500', topic: 'Fanpage' },
  zalo: { iconClass: 'text-sky-700 bg-sky-50 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30', dotClass: 'bg-sky-500', topic: 'Zalo OA' },
  khach: { iconClass: 'text-teal-700 bg-teal-50 ring-1 ring-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-500/30', dotClass: 'bg-teal-500', topic: 'Khách hàng' },
  deal: { iconClass: 'text-emerald-700 bg-emerald-50 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30', dotClass: 'bg-emerald-500', topic: 'Thương vụ' },
  dang: { iconClass: 'text-orange-700 bg-orange-50 ring-1 ring-orange-200 dark:bg-orange-500/15 dark:text-orange-300 dark:ring-orange-500/30', dotClass: 'bg-orange-500', topic: 'Đăng bài' },
  tien: { iconClass: 'text-lime-700 bg-lime-50 ring-1 ring-lime-200 dark:bg-lime-500/15 dark:text-lime-300 dark:ring-lime-500/30', dotClass: 'bg-lime-500', topic: 'Thanh toán' },
  ai: { iconClass: 'text-indigo-700 bg-indigo-50 ring-1 ring-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30', dotClass: 'bg-indigo-500', topic: 'Trợ lý AI' },
  nguoi: { iconClass: 'text-slate-700 bg-slate-100 ring-1 ring-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:ring-slate-500/30', dotClass: 'bg-slate-500', topic: 'Thành viên' },
  chat: { iconClass: 'text-violet-700 bg-violet-50 ring-1 ring-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-500/30', dotClass: 'bg-violet-500', topic: 'Nhắc tên' },
  tin: { iconClass: 'text-sky-700 bg-sky-50 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30', dotClass: 'bg-sky-500', topic: 'Bảng tin' },
  viec: { iconClass: 'text-amber-700 bg-amber-50 ring-1 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30', dotClass: 'bg-amber-500', topic: 'Công việc' },
} as const

const S = (t: keyof typeof T, icon: typeof Bell, level: NotifyLevel): EventStyle => ({ ...T[t], icon, level })

export const EVENT_CONFIG: Record<string, EventStyle> = {
  // Fanpage / Messenger
  'facebook.page.transferred_out': S('fanpage', ArrowRightLeft, 'critical'),
  'facebook.page.transferred_in': S('fanpage', Link2, 'success'),
  'facebook.comment_received': S('fanpage', MessageSquareText, 'action'),
  'messenger.message_received': S('fanpage', MessageCircle, 'action'),
  'messenger.broadcast_finished': S('fanpage', Megaphone, 'success'),
  'zalo_oa.message_received': S('zalo', MessageCircle, 'action'),
  'zalo_oa.message_sent': S('zalo', Send, 'info'),
  // Khách hàng / thương vụ
  'contact.created': S('khach', UserPlus, 'info'),
  'contact.assigned': S('khach', UserCheck, 'action'),
  'contact.updated': S('khach', UserRound, 'info'),
  'contact.stage_changed': S('khach', UserRound, 'info'),
  'contact.deleted': S('khach', UserX, 'info'),
  'deal.assigned': S('deal', Inbox, 'action'),
  'deal.created': S('deal', Briefcase, 'info'),
  'deal.stage_changed': S('deal', Briefcase, 'info'),
  'deal.won': S('deal', Trophy, 'success'),
  'deal.lost': S('deal', Briefcase, 'info'),
  // Đăng bài / bảng tin
  'social_post.published': S('dang', CalendarCheck, 'success'),
  'social_post.failed': S('dang', CalendarX, 'critical'),
  'newsfeed.post.created': S('tin', Newspaper, 'info'),
  // Tiền
  'payment.received': S('tien', Wallet, 'success'),
  'pos.order.completed': S('tien', Receipt, 'success'),
  // AI / chương trình con (đã gỡ — giữ kiểu cho thông báo cũ trong DB)
  'ai_action.created': S('ai', Bot, 'action'),
  'extension.pending': S('ai', Bot, 'action'),
  'extension.auto_disabled': S('ai', Info, 'critical'),
  // Nội bộ
  'chat.tag': S('chat', AtSign, 'action'),
  'stale_work.digest': S('viec', ListTodo, 'action'),
}

/** Chưa khai báo riêng ⇒ đoán chủ đề theo tiền tố (`facebook.*`, `contact.*`…), mức «Thông tin». */
const PREFIX: Array<[string, EventStyle]> = [
  ['facebook.', S('fanpage', Info, 'info')],
  ['messenger.', S('fanpage', MessageCircle, 'info')],
  ['zalo', S('zalo', MessageCircle, 'info')],
  ['contact', S('khach', UserRound, 'info')],
  ['deal.', S('deal', Briefcase, 'info')],
  ['social', S('dang', CalendarCheck, 'info')],
  ['payment', S('tien', Wallet, 'info')],
  ['pos.', S('tien', Receipt, 'info')],
  ['ai_action', S('ai', Bot, 'info')],
  ['member', S('nguoi', Users, 'info')],
  ['org.', S('nguoi', Users, 'info')],
]

export const DEFAULT_EVENT_CONFIG: EventStyle = {
  icon: Info,
  iconClass: 'text-slate-600 bg-slate-100 ring-1 ring-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:ring-slate-500/30',
  dotClass: 'bg-slate-500',
  topic: 'Hệ thống',
  level: 'info',
}

export function notificationStyle(eventType: string | null): EventStyle {
  const k = eventType ?? ''
  return EVENT_CONFIG[k] ?? PREFIX.find(([p]) => k.startsWith(p))?.[1] ?? DEFAULT_EVENT_CONFIG
}
