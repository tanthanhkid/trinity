export interface NotificationLink {
  event_type: string | null
  action_url: string | null
}

function isSafeInternalPath(url: string | null | undefined): url is string {
  if (!url) return false
  if (!url.startsWith('/')) return false
  if (url.startsWith('//') || url.startsWith('/\\')) return false
  return true
}

/** Loại thông báo của chương trình con đã gỡ — dòng cũ còn trong DB, không còn sinh mới. */
export const ARCHIVED_EXTENSION_EVENTS = ['extension.pending', 'extension.auto_disabled'] as const

function isArchivedExtensionLink(eventType: string | null, url: string | null | undefined): boolean {
  if (eventType && (ARCHIVED_EXTENSION_EVENTS as readonly string[]).includes(eventType)) return true
  return !!url && (url === '/extensions' || url.startsWith('/extensions/') || url.startsWith('/extensions?'))
}

/**
 * Trang «Hoạt động AI» (`/ai-actions`) đã bỏ: chi tiết mở trong khay ở Tổng quan (`/dashboard?ai_action=N`).
 * Thông báo cũ còn trong DB trỏ `/ai-actions?id=N` / `/ai-actions` ⇒ đổi sang chỗ mới.
 */
function legacyAiActionsLink(url: string | null | undefined): string | null {
  if (!url || !(url === '/ai-actions' || url.startsWith('/ai-actions?') || url.startsWith('/ai-actions/'))) return null
  const id = new URLSearchParams(url.split('?')[1] ?? '').get('id')
  return id && /^\d{1,10}$/.test(id) ? `/dashboard?ai_action=${id}` : '/dashboard?ai_action=tat-ca'
}

export function resolveNotificationHref(notification: NotificationLink): string | null {
  // Guard: không có route /deals/<id> trong app → bỏ action_url dạng /deals/*
  // để rơi vào fallback theo event_type bên dưới.
  const actionUrl =
    notification.action_url?.startsWith('/deals/')
      ? null
      : notification.action_url

  // Chương trình con đã gỡ (G02): thông báo cũ trỏ /extensions?id=N — đưa về danh sách việc AI làm thay vì trang 404.
  if (isArchivedExtensionLink(notification.event_type, actionUrl)) return '/dashboard?ai_action=tat-ca'
  const legacy = legacyAiActionsLink(actionUrl)
  if (legacy) return legacy

  if (isSafeInternalPath(actionUrl)) return actionUrl
  if (actionUrl) {
    console.warn('[notifications-bell] rejected unsafe action_url', actionUrl)
  }

  const eventType = notification.event_type
  if (!eventType) return null

  // deal.assigned: thương vụ giao cho nhân viên → dẫn đến danh bạ contacts.
  // action_url do backend gửi (= /contacts/<id>); fallback ở đây cho notification
  // không có action_url hợp lệ.
  if (eventType === 'deal.assigned') {
    return '/contacts'
  }
  // Đề xuất thao tác của AI chờ duyệt (chế độ duyệt) — fallback khi action_url (/dashboard?ai_action=N) không hợp lệ.
  if (eventType === 'ai_action.created') return '/dashboard?ai_action=cho-duyet'
  // Bài đăng mới trên bảng tin — fallback khi action_url (/newsfeed?post=<id>)
  // không hợp lệ hoặc notification cũ chưa có action_url.
  if (eventType === 'newsfeed.post.created') return '/newsfeed'

  console.warn('[notifications-bell] no href for event_type', eventType)
  return null
}
