"use client"

import { useEffect, useMemo } from "react"
import { usePathname } from "next/navigation"
import { Menu } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { useSidebar } from "@/components/ui/sidebar"
import { menuItems } from "@/components/nav-config"
import { withExtraMenuItems } from "@/components/app-shell/menu-extra"
import { isItemVisible } from "@/components/nav-visibility"
import { collectMenuHrefs, isItemActive, resolveActiveHref } from "@/components/app-shell/nav-active"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { useSetupStatus } from "@/hooks/use-setup-status"
import { usePermissions } from "@/lib/rbac"

/** Mục trên thanh đáy điện thoại (thiết kế 12/2026): 4 mục hay dùng + «Thêm» mở toàn bộ menu. */
export const BOTTOM_NAV_KEYS = ["dashboard", "inbox", "automation", "contacts"] as const
const SHORT: Record<string, string> = { contacts: "Khách" }

/**
 * Thanh đáy điện thoại (<640px). Lọc qua ĐÚNG luật hiển thị của sidebar (`isItemVisible`) — không có đường tắt RBAC.
 * Chưa dựng quy trình thì không hiện (menu chỉ còn Bắt đầu · Kết nối · Cài đặt).
 */
export function MobileBottomNav() {
  const pathname = usePathname() ?? ""
  const { grants } = usePermissions()
  const { features, isLoading } = useOrgFeatures()
  const { status } = useSetupStatus()
  const { setOpenMobile } = useSidebar()
  const items = useMemo(() => {
    const all = withExtraMenuItems(menuItems)
    return BOTTOM_NAV_KEYS.map((k) => all.find((i) => i.key === k)).filter(
      (i): i is (typeof all)[number] => !!i && isItemVisible(i, grants, features),
    )
  }, [grants, features])
  const shown = !isLoading && status !== "chua_dung"
  // Báo cho nút nổi (FAB) các màn dời lên trên thanh đáy — chỉ khi thanh đáy thật sự hiện.
  useEffect(() => {
    if (!shown) return
    document.documentElement.setAttribute("data-bnav", "")
    return () => document.documentElement.removeAttribute("data-bnav")
  }, [shown])
  if (!shown) return null
  const active = resolveActiveHref(pathname, collectMenuHrefs(withExtraMenuItems(menuItems), () => []))
  return (
    <nav aria-label="Điều hướng nhanh" className="fb-bnav sm:hidden">
      {items.map((i) => (
        <Link key={i.key} href={i.href!} aria-current={isItemActive(active, i.href, ...(i.activePrefixes ?? [])) ? "page" : undefined}>
          <i.icon className="size-5" aria-hidden />
          <span>{SHORT[i.key] ?? i.title}</span>
        </Link>
      ))}
      <button type="button" onClick={() => setOpenMobile(true)} aria-label="Mở toàn bộ menu">
        <Menu className="size-5" aria-hidden />
        <span>Thêm</span>
      </button>
    </nav>
  )
}
