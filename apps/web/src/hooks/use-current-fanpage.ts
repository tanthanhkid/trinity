"use client"

import { useCallback, useMemo, useSyncExternalStore } from "react"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import {
  useFacebookPages,
  type FacebookPageView,
} from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

/**
 * Fanpage đang làm việc — MỘT nguồn cho cả app (thiết kế 12/2026: chọn Page ở đầu thanh bên, trong trang không lặp
 * bộ chọn Fanpage; mọi thứ trong trang thuộc Page đang chọn). Lưu `page_id` (id Facebook) theo trình duyệt; Page đã
 * chọn bị gỡ/không còn trong danh sách ⇒ rơi về Page đầu tiên còn nối.
 */
const STORAGE_KEY = "trinity.current-fanpage"
const listeners = new Set<() => void>()

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb)
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) cb()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener("storage", onStorage)
  }
}

export function setStoredFanpage(pageId: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, pageId)
  } catch {
    /* không lưu được thì chỉ giữ trong phiên này */
  }
  memory = pageId
  listeners.forEach((l) => l())
}

let memory: string | null = null
const getSnapshot = () => readStored() ?? memory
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
  const { features } = useOrgFeatures()
  const { can } = usePermissions()
  const enabled = features.facebook_page !== false && can("integrations.webhooks")
  const query = useFacebookPages(enabled)
  const stored = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  const pages = useMemo(() => query.data ?? [], [query.data])
  const current = useMemo(() => pickCurrentFanpage(pages, stored), [pages, stored])
  const setCurrent = useCallback((pageId: string) => setStoredFanpage(pageId), [])
  return {
    enabled,
    pages,
    current,
    setCurrent,
    isLoading: enabled && query.isLoading,
  }
}
