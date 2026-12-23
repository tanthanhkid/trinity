"use client"

import { Suspense } from "react"
import dynamic from "next/dynamic"
import { useSearchParams } from "next/navigation"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Skeleton } from "@/components/ui/skeleton"
import { usePermissions } from "@/lib/rbac"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { INTEGRATION_SECTIONS } from "@/app/(dashboard)/settings/_components/integrations/integrations-meta"
import { connectionsView } from "./_components/fanpage-status"
import { ModuleIcon } from "@/components/ui/module-icon"

const Loading = () => <Skeleton className="h-64 w-full rounded-2xl" />
const FacebookPages = dynamic(() => import("./_components/facebook-pages").then((m) => ({ default: m.FacebookPages })), { loading: Loading })
const FacebookPanel = dynamic(() => import("@/app/(dashboard)/settings/_components/integrations/facebook-panel").then((m) => ({ default: m.FacebookPanel })), { loading: Loading })
const SettingsIntegrations = dynamic(() => import("@/app/(dashboard)/settings/_components/settings-integrations").then((m) => ({ default: m.SettingsIntegrations })), { loading: Loading })

/** Mục nào người dùng thấy được (quyền + công tắc tính năng) — cùng luật với cột trái «Cài đặt nâng cao». */
function useVisibleSections() {
  const { canAny } = usePermissions()
  const { features, isLoading } = useOrgFeatures()
  const aiOn = useAiAgentEnabled()
  const visible = INTEGRATION_SECTIONS.filter((s) => canAny(...s.anyOf) && (!s.feature || features[s.feature] !== false) && (s.value !== "ai" || aiOn)).map((s) => s.value)
  return { visible, loading: isLoading }
}

function ConnectionsContent() {
  const params = useSearchParams()
  const { visible, loading } = useVisibleSections()
  const aiOn = useAiAgentEnabled()
  // Chưa biết công tắc tính năng ⇒ chưa chọn màn (tránh gọi API Facebook khi tính năng Fanpage đang tắt).
  if (loading) return <Loading />
  const facebookVisible = visible.includes("facebook")
  const view = connectionsView(new URLSearchParams(params.toString()), facebookVisible)

  if (view.kind === "facebook") return <FacebookPages advancedVisible={visible.some((v) => v !== "facebook")} />
  if (view.kind === "facebook-page") return <FacebookPanel key={view.pageId} initialPageId={view.pageId} />
  return (
    <div className="space-y-5">
      <div>
        {facebookVisible && (
          <div className="mb-2 flex items-center gap-2 text-[13px] text-ax-ink-2">
            <Link href="/connections" className="hover:underline">Kết nối Facebook</Link><span aria-hidden>/</span><span className="text-ax-ink">Cài đặt nâng cao</span>
          </div>
        )}
        <h1 className="ax-text-title flex items-center gap-3"><ModuleIcon module="connections" size="lg" />{facebookVisible ? "Cài đặt nâng cao" : "Kết nối"}</h1>
        <p className="mt-1 text-sm text-ax-ink-2">{aiOn ? "Trợ lý AI, webhook" : "Webhook"}, trang bán hàng và nhật ký kết nối. Thường chỉ cần cài một lần.</p>
      </div>
      <SettingsIntegrations />
    </div>
  )
}

/**
 * Kết nối (menu chính, thiết kế «Chỉ Facebook»): mặc định là quản lý Fanpage Facebook; các kết nối khác (trợ lý AI,
 * webhook, trang bán hàng, nhật ký) gom vào «Cài đặt nâng cao» (`?muc=nang-cao`). Link cũ `?muc=<mục>` và tham số quay về từ
 * OAuth vẫn mở đúng chỗ; `/settings?tab=integrations…` chuyển hướng về đây.
 */
export default function ConnectionsPage() {
  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <Suspense fallback={<Loading />}>
        <ConnectionsContent />
      </Suspense>
    </div>
  )
}
