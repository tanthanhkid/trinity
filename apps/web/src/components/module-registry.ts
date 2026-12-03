import { Boxes, type LucideIcon } from "lucide-react"
import { menuItems } from "@/components/nav-config"
import { EXTRA_MENU_ITEMS } from "@/components/app-shell/menu-extra"
import { SETUP_ITEM } from "@/components/app-shell/menu-setup"

/**
 * Icon mặc định của từng phân hệ, lấy THẲNG từ khai báo menu (`nav-config.ts`, `menu-extra.ts`, `menu-setup.ts`) —
 * tiêu đề trang, thẻ Tổng quan, ⌘K… dùng `<ModuleIcon module="contacts" />` là ra đúng icon của menu trái,
 * không khai lần hai. Khoá không có trong menu (tính năng tuỳ biến, mục con) thì nơi gọi truyền `icon` riêng.
 */
const ICON_BY_KEY: ReadonlyMap<string, LucideIcon> = new Map(
  [...menuItems, ...EXTRA_MENU_ITEMS, SETUP_ITEM].map((item) => [item.key, item.icon as LucideIcon]),
)

export function moduleIconFor(key: string): LucideIcon {
  return ICON_BY_KEY.get(key) ?? Boxes
}
