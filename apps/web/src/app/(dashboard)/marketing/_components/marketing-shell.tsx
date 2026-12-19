"use client"

import { useState, type ReactNode } from "react"
import { usePathname } from "next/navigation"
import { Megaphone, Plus } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { buttonVariants } from "@/components/ui/button-variants"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { cn } from "@/lib/utils"
import { useActiveTabInView } from "@/hooks/use-active-tab-in-view"
import { PageTabs } from "@/components/fb/page-tabs"
import { fbSectionFor, visibleTabs } from "@/components/fb/fb-sections"
import { MARKETING_GROUPS, MARKETING_HOME, MK, activeItem, visibleItems, type MarketingGroup } from "./marketing-nav"
import { ModuleIcon } from "@/components/ui/module-icon"
import { MobileActionBar } from "@/components/app-shell/mobile-action-bar"
import { trimEndChars } from "@/lib/text-scan"

/** Cột trái desktop: «Tổng quan» + 4 nhóm (Nội dung · Tự động · Chiến dịch · Hiệu quả), mỗi mục một link (Back chạy đúng). */
function SubNav({ items, current, home }: { items: ReturnType<typeof visibleItems>; current?: string; home: boolean }) {
  const link = (href: string, label: string, on: boolean) => (
    <Link key={href} href={href} aria-current={on ? "page" : undefined}
      className={cn("block rounded-[10px] px-2.5 py-2 text-sm outline-none focus-visible:shadow-[var(--ax-focus-ring)]",
        on ? "bg-ax-primary-soft font-semibold text-ax-primary-ink" : "text-ax-ink-2 hover:bg-ax-hover hover:text-ax-ink")}>
      {label}
    </Link>
  )
  return (
    <nav aria-label="Nhóm tính năng marketing" className="sticky top-4 space-y-3 self-start max-lg:hidden">
      {link(MARKETING_HOME, "Tổng quan", home)}
      {MARKETING_GROUPS.map((g) => {
        const list = items.filter((i) => i.group === g.key)
        if (!list.length) return null
        return (
          <div key={g.key} className="space-y-0.5">
            <p className="ax-text-group px-2.5 pb-1">{g.label}</p>
            {list.map((i) => link(i.href, i.label, i.href === current))}
          </div>
        )
      })}
    </nav>
  )
}

/**
 * Điện thoại: 4 chip nhóm như thiết kế; chọn chip thì hiện các mục của nhóm đó thành hàng viên cuộn ngang. Ở trang chủ chip
 * mặc định là «Nội dung»; ở trang con chip theo nhóm của trang.
 */
function MobileChips({ items, current, group }: { items: ReturnType<typeof visibleItems>; current?: string; group?: MarketingGroup }) {
  const groups = MARKETING_GROUPS.filter((g) => items.some((i) => i.group === g.key))
  const [picked, setPicked] = useState<MarketingGroup | undefined>(undefined)
  const on = picked ?? group ?? groups[0]?.key
  const chipsRef = useActiveTabInView<HTMLElement>()
  if (!groups.length) return null
  return (
    <div className="space-y-2 lg:hidden">
      <div role="tablist" aria-label="Nhóm tính năng marketing" className="-mx-4 flex gap-2 overflow-x-auto px-4">
        {groups.map((g) => (
          <button key={g.key} type="button" role="tab" aria-selected={g.key === on} onClick={() => setPicked(g.key)}
            className={cn("min-h-11 shrink-0 cursor-pointer rounded-full border px-4 text-sm font-semibold outline-none focus-visible:shadow-[var(--ax-focus-ring)]",
              g.key === on ? "border-ax-primary bg-ax-primary-soft text-ax-primary-ink" : "border-ax-line bg-ax-surface text-ax-ink")}>
            {g.label}
          </button>
        ))}
      </div>
      <nav ref={chipsRef} aria-label="Mục trong nhóm" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
        {items.filter((i) => i.group === on).map((i) => (
          <Link key={i.href} href={i.href} aria-current={i.href === current ? "page" : undefined}
            className={cn("inline-flex min-h-11 shrink-0 items-center rounded-[10px] px-3 text-sm font-medium",
              i.href === current ? "bg-ax-surface font-semibold text-ax-ink shadow-ax-card" : "text-ax-ink-2")}>
            {i.label}
          </Link>
        ))}
      </nav>
    </div>
  )
}

/** Tab trang «Tương tác Facebook» → khoá phân hệ trên menu trái (màu ô icon tiêu đề). */
const SECTION_MODULE = { "tu-dong": "automation", "khach-hang": "contacts", "lich-dang": "social" } as const

/**
 * Khung chung `/marketing/**`. Thiết kế 12/2026: các route này nằm dưới mục menu mới (Tự động · Khách hàng › Phân khúc &
 * gửi tin · Lịch đăng bài) ⇒ tiêu đề trang + «tab trang» (`FB_SECTIONS`), không còn cột nhóm Marketing. Route ngoài các màn
 * đó (trang chủ Marketing, Khách theo kênh, ZNS) giữ khung cũ để link cũ vẫn mở được.
 */
export function MarketingShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const { features } = useOrgFeatures()
  const { can } = usePermissions()
  const section = fbSectionFor(pathname)
  if (section) {
    const path = trimEndChars(pathname ?? "", "/")
    const canPost = features.social_posting !== false
    return (
      <div className="mx-auto w-full max-w-[1440px]" data-fb-section={section.key}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="ax-text-title flex items-center gap-3 text-ax-ink">
            <ModuleIcon module={SECTION_MODULE[section.key]} size="lg" />
            {section.title}
          </h1>
          {/* Tab «Lịch» có nút «Tạo bài» riêng (menu Thư viện mẫu / Tự viết ⇒ ngăn phải) — không lặp nút ở đây. */}
          {section.key === "lich-dang" && canPost && path !== MK.compose && path !== MK.calendar && (
            <Link href={MK.compose} className={cn(buttonVariants({ variant: "ax-primary", size: "ax" }), "max-sm:hidden")}>
              <Plus className="size-4" aria-hidden />Tạo bài
            </Link>
          )}
        </div>
        <PageTabs tabs={visibleTabs(section, features, can)} className="mt-3" />
        <div className="min-w-0 space-y-4">{children}</div>
        {/* Điện thoại: nút chính ở thanh đáy có nền (MobileActionBar), không thả nút nổi đè lên chữ trong trang (#698). */}
        {section.key === "lich-dang" && canPost && path !== MK.compose && path !== MK.calendar && (
          <MobileActionBar className="sm:hidden">
            <Link href={MK.compose} className={buttonVariants({ variant: "ax-primary", size: "ax" })}>
              <Plus className="size-4" aria-hidden />Tạo bài
            </Link>
          </MobileActionBar>
        )}
      </div>
    )
  }
  return <LegacyMarketingShell>{children}</LegacyMarketingShell>
}

/** Khung cũ (cột nhóm + chip) cho trang chủ Marketing và các mục không thuộc màn gộp mới. */
function LegacyMarketingShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const { features } = useOrgFeatures()
  const items = visibleItems(features)
  const cur = activeItem(pathname)
  const path = trimEndChars(pathname ?? "", "/")
  const home = path === MARKETING_HOME
  const group = MARKETING_GROUPS.find((g) => g.key === cur?.group)
  const canPost = features.social_posting !== false
  const canBroadcast = features.facebook_page !== false

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          {!home && cur && (
            <div className="flex items-center gap-2 text-[13px] text-ax-ink-2">
              <Link href={MARKETING_HOME} className="hover:underline">Marketing</Link><span aria-hidden>/</span><span>{group?.label}</span>
            </div>
          )}
          <h1 className="ax-text-title flex items-center gap-3 text-ax-ink">
            <ModuleIcon module="marketing_hub" size="lg" />
            {home || !cur ? "Marketing" : cur.label}
          </h1>
          {home && <p className="mt-1 text-sm text-ax-ink-2">Đăng bài, tự động trả lời, chiến dịch gửi tin và khách mới theo kênh, một chỗ.</p>}
        </div>
        <div className="flex flex-wrap gap-2 max-sm:hidden">
          {canBroadcast && (
            <Link href={MK.messenger} className={buttonVariants({ variant: "ax-secondary", size: "ax" })}><Megaphone className="size-4" aria-hidden />Gửi tin hàng loạt</Link>
          )}
          {canPost && (
            <Link href={MK.compose} className={buttonVariants({ variant: "ax-primary", size: "ax" })}><Plus className="size-4" aria-hidden />Bài mới</Link>
          )}
        </div>
      </header>
      <MobileChips key={cur?.group ?? "home"} items={items} current={cur?.href} group={cur?.group} />
      <div className="grid gap-5 lg:grid-cols-[208px_minmax(0,1fr)]">
        <SubNav items={items} current={cur?.href} home={home} />
        <div className="min-w-0 space-y-4">{children}</div>
      </div>
      {/* Điện thoại: «Bài mới» ở thanh đáy có nền — ở trang chủ và các mục Nội dung (trừ màn soạn có thanh đáy riêng).
          Trước là nút nổi, đè lên dòng đầu ô «Việc cần làm» ở màn 390px (#698). Từ 640px nút nằm trên đầu trang. */}
      {canPost && (home || (cur?.group === "noi-dung" && path !== MK.compose)) && (
        <MobileActionBar className="sm:hidden">
          <Link href={MK.compose} className={cn(buttonVariants({ variant: "ax-primary", size: "ax" }), "min-h-11")}>
            <Plus className="size-4" aria-hidden />Bài mới
          </Link>
        </MobileActionBar>
      )}
    </div>
  )
}
