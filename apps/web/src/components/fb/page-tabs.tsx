"use client"

import { usePathname } from "next/navigation"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { cn } from "@/lib/utils"
import { useActiveTabInView } from "@/hooks/use-active-tab-in-view"

export interface PageTab {
  href: string
  label: string
  /** Số đếm nhỏ cạnh nhãn (vd «Phân khúc & gửi tin 5»). Bỏ trống ⇒ không hiện. */
  count?: number
  /** Đường dẫn khác cũng làm tab này sáng (route con). */
  match?: readonly string[]
}

/** Tab nào đang mở: khớp dài nhất giữa `href` và `match` của mọi tab. */
export function activePageTab(pathname: string, tabs: readonly PageTab[]): string | null {
  let best: { href: string; len: number } | null = null
  for (const t of tabs) {
    for (const p of [t.href.split("?")[0], ...(t.match ?? [])]) {
      if (pathname === p || pathname.startsWith(`${p}/`)) {
        if (!best || p.length > best.len) best = { href: t.href, len: p.length }
      }
    }
  }
  return best?.href ?? null
}

/**
 * «Tab trang» (thiết kế 12/2026): ngay dưới tiêu đề trang, đường kẻ đáy chạy suốt hàng, tab đang chọn gạch chân 3px
 * màu nhấn + chữ đậm màu nhấn, cao 44px, cuộn ngang trên điện thoại. Mỗi tab là một route (Back/Forward chạy đúng).
 * Khác «Segmented» (`segmented.tsx`) — dùng cho chế độ xem trong cùng màn.
 */
export function PageTabs({ tabs, label = "Mục con", className }: { tabs: readonly PageTab[]; label?: string; className?: string }) {
  const pathname = usePathname() ?? ""
  const active = activePageTab(pathname, tabs)
  const ref = useActiveTabInView<HTMLElement>()
  return (
    <nav ref={ref} aria-label={label} className={cn("fb-page-tabs", className)}>
      {tabs.map((t) => {
        const on = t.href === active
        return (
          <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className="fb-page-tab">
            {t.label}
            {t.count !== undefined && <span className="fb-page-tab-count">{t.count}</span>}
          </Link>
        )
      })}
    </nav>
  )
}
