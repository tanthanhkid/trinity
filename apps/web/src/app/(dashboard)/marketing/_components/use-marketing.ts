"use client"

import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api-client"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { useSocialAccounts } from "@/hooks/use-social"
import { useFacebookPages } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { useZaloOaStatus } from "@/app/(dashboard)/settings/_components/integrations/zalo-oa/use-zalo-oa"

/** `GET /reports/marketing-summary` — số liệu tóm tắt của trung tâm Marketing. */
export interface MarketingSummary {
  period: "week" | "month"
  from: string
  to: string
  posts_scheduled: number
  posts_failed: number
  drafts: number
  broadcasts_running: number
  new_contacts: number
  new_contacts_from_pages: number
  /** Khách mới theo kênh: `facebook` (kèm Page), `zalo_oa`, `other` (nhập tay, webhook, nguồn khác). */
  by_source: Array<{ channel: string; page_id: number | null; name: string | null; count: number }>
  automations: { comment_rules: number; comment_rules_test: number; flows: number; chat_links: number; chat_link_clicks: number }
  pages_without_rules: number
}

export function useMarketingSummary(period: "week" | "month" = "week") {
  return useQuery<MarketingSummary>({
    queryKey: ["marketing-summary", period],
    queryFn: async () => (await apiClient.get<MarketingSummary>("/reports/marketing-summary", { params: { period } })).data,
    staleTime: 30_000,
  })
}

/**
 * Kênh đã nối mà Marketing dùng được: Page Facebook còn hoạt động (nhận tin / gửi hàng loạt / tự động), Zalo OA, kênh đăng bài.
 * Chỉ đọc; nối/ngắt kênh vẫn ở Kết nối (Quản trị). Query nào thuộc tính năng đang tắt thì không gọi.
 */
export function useMarketingChannels() {
  const { features } = useOrgFeatures()
  const fbOn = features.facebook_page !== false
  const zaloOn = features.zalo_oa !== false
  const postOn = features.social_posting !== false
  const pages = useFacebookPages(fbOn)
  const zalo = useZaloOaStatus(zaloOn)
  const accounts = useSocialAccounts(postOn)
  const livePages = (pages.data ?? []).filter((p) => !p.disconnected)
  const zaloConnected = zaloOn && !!zalo.data?.connected
  const posting = (accounts.data ?? []).filter((a) => !a.removed && a.status !== "disabled")
  return {
    fbOn, zaloOn, postOn,
    pages: livePages,
    pagesLoading: fbOn && pages.isLoading,
    zaloConnected,
    zaloLoading: zaloOn && zalo.isLoading,
    zaloNeedsReauth: zaloOn && zalo.data?.status === "needs_reauth",
    posting,
    postingLoading: postOn && accounts.isLoading,
  }
}

/** Dòng mô tả kênh đã nối, vd «2 Page Facebook · Zalo OA · 1 kênh đăng bài». Rỗng ⇒ chưa nối kênh nào. */
export function channelsLine(c: { pages: unknown[]; zaloConnected: boolean; posting: unknown[] }): string {
  const parts: string[] = []
  if (c.pages.length) parts.push(`${c.pages.length} Page Facebook`)
  if (c.zaloConnected) parts.push("Zalo OA")
  if (c.posting.length) parts.push(`${c.posting.length} kênh đăng bài`)
  return parts.join(" · ")
}
