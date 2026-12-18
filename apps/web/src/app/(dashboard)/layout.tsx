"use client"

import { Suspense, useCallback, type CSSProperties } from "react"
import dynamic from "next/dynamic"
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar"
import { OfflineBanner } from "@/components/offline-banner"
import { ChannelGuardBanner } from "@/components/channel-guard-banner"
import { ClientIpBanner } from "@/components/client-ip-banner"
import { ShellSidebar } from "@/components/app-shell/sidebar"
import { FeatureRouteGate } from "@/components/feature-route-gate"
import { SetupGate } from "@/components/setup-gate"
import { ShellTopbar } from "@/components/app-shell/topbar"
import { MobileBottomNav } from "@/components/fb/mobile-bottom-nav"
import { useWizard } from "@/hooks/use-onboarding-wizard"
import { useAppDocumentTheme, useAppNavMini } from "@/hooks/use-app-shell"
import { appFont } from "@/lib/app-font"
import { AppToaster } from "@/components/app-toaster"

const WIZARD_LOADING = (
  <div role="status" aria-busy="true" className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground">Đang tải…</div>
)
// Wizard bắt đầu chỉ hiện cho tổ chức chưa cài đặt xong — tải riêng, không nằm trong JS mọi trang phải nạp.
const OnboardingWizard = dynamic(
  () => import("@/components/onboarding-wizard/onboarding-wizard").then((m) => ({ default: m.OnboardingWizard })),
  { loading: () => WIZARD_LOADING },
)

// Phần nền của vỏ ứng dụng không vẽ gì lúc đầu (socket/poll thông báo, chuyển động, kết quả OAuth, khay AI, ngăn
// «Nhờ Agent», nút Hỗ trợ): tải riêng sau khi trang hiện, không nằm trong JS tải lần đầu của mọi trang (route-js-budget).
const NotificationSocket = dynamic(() => import("@/components/notification-socket").then((m) => ({ default: m.NotificationSocket })), { ssr: false })
const AppMotion = dynamic(() => import("@/components/app-motion").then((m) => ({ default: m.AppMotion })), { ssr: false })
const SupportFab = dynamic(() => import("@/components/app-shell/support-fab").then((m) => ({ default: m.SupportFab })), { ssr: false })
const ScreenAgentPanel = dynamic(() => import("@/components/fb/screen-agent-panel").then((m) => ({ default: m.ScreenAgentPanel })), { ssr: false })
const OAuthResultBanner = dynamic(() => import("@/components/oauth-result-banner").then((m) => ({ default: m.OAuthResultBanner })), { ssr: false })
const FacebookReturnHandler = dynamic(() => import("@/components/facebook-return-handler").then((m) => ({ default: m.FacebookReturnHandler })), { ssr: false })
const AiAgentGate = dynamic(() => import("@/components/ai-agent-gate").then((m) => ({ default: m.AiAgentGate })), { ssr: false })

// Sidebar pinned trên desktop (>=768px): luôn mở mặc định, bỏ qua cookie
// `sidebar_state=false` cũ. Lý do: Header chỉ render `SidebarTrigger` trên
// mobile (`md:hidden`) — nếu desktop tôn trọng cookie collapsed thì user mất
// hoàn toàn UI để mở lại sidebar.
const MOBILE_BREAKPOINT = 768

function getSidebarDefaultOpen(): boolean {
  if (typeof window === "undefined") return true
  if (window.innerWidth >= MOBILE_BREAKPOINT) return true
  const match = document.cookie.match(/(?:^|;\s*)sidebar_state=([^;]+)/)
  if (!match) return true
  return match[1] === "true"
}

// Số đo sidebar theo demo giao diện mới — 232px mở rộng, 64px khi thu
// gọn còn icon. `components/ui/sidebar` đọc 2 biến này, mặc định 16rem/3rem.
const APP_SIDEBAR_STYLE = {
  "--sidebar-width": "232px",
  "--sidebar-width-icon": "64px",
} as CSSProperties

// pt-5: tiêu đề trang không dính sát viền dưới thanh trên (#29) — áp mọi trang trong dashboard.
// `lg:has-[…]:overflow-visible`: màn có thanh hành động dính đáy khung nhìn (Đăng đa kênh) — `overflow-auto` làm `main` thành khung cuộn riêng nên `sticky` không bao giờ dính.
const MAIN_CLASS = "min-w-0 flex-1 overflow-auto lg:has-[[data-slot=social-action-bar]]:overflow-visible px-5 pt-5 pb-6 max-sm:px-4 max-sm:pt-4 max-sm:pb-28"

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // `data-ui="app"` + font đặt trên <html> (overlay Base-UI portal ra <body>).
  // Attribute này là PHẠM VI của các khối override trong `styles/app-tokens.css`
  // — gỡ nó đi là mất luôn phần vá tương phản WCAG, nên nó được gắn vô điều
  // kiện cho mọi trang trong nhóm `(dashboard)`.
  useAppDocumentTheme(appFont.variable)
  const { navMini, setNavMini } = useAppNavMini()
  const onOpenChange = useCallback((open: boolean) => setNavMini(!open), [setNavMini])
  // Wizard bắt đầu: chưa đi hết thì MỌI trang trong ứng dụng (kể cả URL gõ tay) chỉ hiện wizard toàn màn hình.
  // Đang tải ⇒ chờ (không nháy ứng dụng); lỗi ⇒ fail-open, vào ứng dụng như cũ.
  const wizard = useWizard()
  // Hộp thông báo của vỏ ứng dụng gắn TĨNH, trước nội dung trang, ở mọi nhánh (xem lib/toaster-host.ts).
  if (wizard.isLoading) return <><AppToaster shell />{WIZARD_LOADING}</>
  if (wizard.data?.enabled && !wizard.data.completed) {
    return (
      <>
        <AppToaster shell />
        <Suspense fallback={null}><OAuthResultBanner /></Suspense>
        <Suspense fallback={null}><FacebookReturnHandler /></Suspense>
        <OnboardingWizard wizard={wizard.data} />
      </>
    )
  }

  return (
    <SidebarProvider
      defaultOpen={getSidebarDefaultOpen()}
      // Thu gọn 186↔64px, nhớ qua localStorage (controlled).
      open={!navMini}
      onOpenChange={onOpenChange}
      style={APP_SIDEBAR_STYLE}
    >
      <AppToaster shell />
      <ShellSidebar />
      <SidebarInset className="bg-background">
        <ShellTopbar />
        <OfflineBanner />
        <ChannelGuardBanner />
        <ClientIpBanner />
        <main className={MAIN_CLASS}>
          <SetupGate>
            <FeatureRouteGate>{children}</FeatureRouteGate>
          </SetupGate>
        </main>
      </SidebarInset>
      <NotificationSocket />
      <AppMotion />
      <SupportFab />
      <ScreenAgentPanel />
      <MobileBottomNav />
      <Suspense fallback={null}><OAuthResultBanner /></Suspense>
      <Suspense fallback={null}><FacebookReturnHandler /></Suspense>
      {/* Chi tiết việc AI làm / đề xuất chờ duyệt mở chồng lên mọi trang bằng `?ai_action=` (không còn trang riêng).
          Máy chủ tắt AI agent ⇒ không gắn khay, URL của tính năng AI chuyển về Tổng quan. */}
      <Suspense fallback={null}><AiAgentGate /></Suspense>
    </SidebarProvider>
  )
}
