import { createElement } from "react"
import type { LucideIcon } from "lucide-react"
import { moduleTone } from "@/lib/module-tone"
import { moduleIconFor } from "@/components/module-registry"
import { cn } from "@/lib/utils"

/**
 * Icon PHÂN HỆ dạng «Ô màu nhạt»: icon lucide nét trong ô vuông bo góc nền pastel, màu theo phân hệ (`lib/module-tone.ts`
 * chọn tông, `styles/app-tokens.css` giữ màu, `styles/module-icon.css` giữ dáng). `active` = ô nền đặc + icon trắng.
 *
 * Dùng cho icon ĐẠI DIỆN một phân hệ/màn (menu trái, tiêu đề trang, thẻ Tổng quan, mục Cài đặt/Kết nối, ⌘K, empty
 * state…). Icon nút hành động nhỏ (sửa, xoá, đóng, mũi tên…) giữ dạng trơn — KHÔNG bọc ô.
 *
 * Trong `SidebarMenuButton` không cần truyền `active`: nút cha có `data-active` thì CSS tự đổi ô sang nền đặc.
 */
export type ModuleIconSize = "sm" | "md" | "lg" | "xl"

export function ModuleIcon({
  module,
  icon,
  size = "md",
  active,
  className,
}: {
  /** Khoá phân hệ (= khoá mục menu): `dashboard`, `inbox`, `contacts`, `custom_<key>`… */
  module: string
  /** Bỏ trống = icon của phân hệ đó trong menu trái (`components/module-registry.ts`). */
  icon?: LucideIcon
  /** sm 24 · md 30 (menu) · lg 36 (tiêu đề/thẻ) · xl 48 (empty state). */
  size?: ModuleIconSize
  active?: boolean
  className?: string
}) {
  return (
    <span
      className={cn("app-mod-ico", className)}
      data-tone={moduleTone(module)}
      data-size={size}
      data-active={active ? "" : undefined}
      aria-hidden
    >
      {createElement(icon ?? moduleIconFor(module))}
    </span>
  )
}
