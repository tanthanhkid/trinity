/*
 * Phần thuần của «Fanpage đang chọn» (khoá lưu, đọc/ghi lựa chọn, chọn Page hiện hành) — KHÔNG kéo hook React Query hay
 * module Facebook: `lib/route-prefetch.ts` (qua HoverLink, nằm trong not-found gốc ⇒ mọi trang) dùng được mà không làm
 * nặng JS tải lần đầu của cả app. Hook: `hooks/use-current-fanpage.ts`.
 */
import type { FacebookPageView } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

/**
 * Fanpage đang làm việc — MỘT nguồn cho cả app (thiết kế 12/2026: chọn Page ở đầu thanh bên, trong trang không lặp
 * bộ chọn Fanpage; mọi thứ trong trang thuộc Page đang chọn). Lưu `page_id` (id Facebook) theo trình duyệt; Page đã
 * chọn bị gỡ/không còn trong danh sách ⇒ rơi về Page đầu tiên còn nối.
 */
const KEY_PREFIX = "trinity.current-fanpage"
const listeners = new Set<() => void>()
/** Dự phòng khi localStorage bị chặn: giữ lựa chọn trong phiên. */
const memory = new Map<string, string>()

/** Khoá lưu theo công ty + người dùng — đổi công ty không ghi đè lựa chọn của công ty khác. */
export function fanpageStorageKey(orgId: string | number | null | undefined, userId: string | number | null | undefined) {
  return `${KEY_PREFIX}:${orgId ?? "-"}:${userId ?? "-"}`
}

/** Page đã lưu theo khoá (cũng dùng khi nạp trước dữ liệu Hộp thư lúc rê menu). */
export function readStoredFanpage(key: string): string | null {
  return readStored(key)
}

export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key) ?? memory.get(key) ?? null
  } catch {
    return memory.get(key) ?? null
  }
}

export function subscribe(cb: () => void) {
  listeners.add(cb)
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith(KEY_PREFIX)) cb()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener("storage", onStorage)
  }
}

export function setStoredFanpage(key: string, pageId: string) {
  memory.set(key, pageId)
  try {
    window.localStorage.setItem(key, pageId)
  } catch {
    /* không lưu được thì chỉ giữ trong phiên này */
  }
  listeners.forEach((l) => l())
}


/** Chọn Page hiện hành từ danh sách: Page đã lưu (còn trong danh sách) > Page đầu tiên còn nối > Page đầu tiên. */
export function pickCurrentFanpage(pages: readonly FacebookPageView[], stored: string | null): FacebookPageView | null {
  if (pages.length === 0) return null
  const saved = stored ? pages.find((p) => p.page_id === stored) : undefined
  if (saved) return saved
  return pages.find((p) => !p.disconnected && p.is_active) ?? pages.find((p) => !p.disconnected) ?? pages[0]
}

/** Page cần nối lại (mất quyền / token hỏng / đã ngắt). */
export function fanpageNeedsReconnect(p: FacebookPageView): boolean {
  return p.disconnected || p.token_status === "invalid" || p.token_status === "expired"
}

