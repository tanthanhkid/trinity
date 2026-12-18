"use client"

import { useCallback, useMemo, useSyncExternalStore } from "react"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { useAuthStore } from "@/store/auth"
import { useFacebookPages } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import {
  fanpageStorageKey,
  pickCurrentFanpage,
  readStored,
  setStoredFanpage,
  subscribe,
} from "@/lib/current-fanpage-store"

export {
  fanpageNeedsReconnect,
  fanpageStorageKey,
  pickCurrentFanpage,
  readStoredFanpage,
  setStoredFanpage,
} from "@/lib/current-fanpage-store"

/** Fanpage đang làm việc — MỘT nguồn cho cả app; phần lưu/chọn ở `lib/current-fanpage-store.ts`. */
const getServerSnapshot = () => null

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
