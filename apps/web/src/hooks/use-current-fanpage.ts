"use client"

import { useCallback, useMemo, useSyncExternalStore } from "react"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { useAuthStore } from "@/store/auth"
import {
  useFacebookPages,
  type FacebookPageView,
} from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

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

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key) ?? memory.get(key) ?? null
  } catch {
    return memory.get(key) ?? null
  }
}

function subscribe(cb: () => void) {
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

const getServerSnapshot = () => null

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

export function useCurrentFanpage() {
  const orgId = useAuthStore((s) => s.org?.id ?? null)
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const key = fanpageStorageKey(orgId, userId)
  const { features } = useOrgFeatures()
  const { can } = usePermissions()
  const enabled = features.facebook_page !== false && can("integrations.webhooks")
  const query = useFacebookPages(enabled)
  const getSnapshot = useCallback(() => readStored(key), [key])
  const stored = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  const pages = useMemo(() => query.data ?? [], [query.data])
  const current = useMemo(() => pickCurrentFanpage(pages, stored), [pages, stored])
  const setCurrent = useCallback((pageId: string) => setStoredFanpage(key, pageId), [key])
  return {
    enabled,
    pages,
    current,
    setCurrent,
    isLoading: enabled && query.isLoading,
    /** Danh sách Page đã tải xong (không lỗi) — chỉ khi đó «chưa nối Page nào» mới là thật. */
    isSuccess: enabled && query.isSuccess,
    isError: enabled && query.isError,
    error: enabled ? query.error : null,
  }
}
