import {
  Gauge, ContactRound,
  Settings, ChartPie, Newspaper, PlugZap,
  Briefcase,
  KanbanSquare, Megaphone,
} from "lucide-react"
import type { OrgFeatureKey, Permission } from "@trinity/rbac"

/**
 * RBAC quyền + phạm vi — mỗi mục khai `permission` (cần ĐÚNG
 * quyền đó) hoặc `anyOf` (cần ÍT NHẤT MỘT trong các quyền liệt kê). Không khai
 * gì cả = mở cho MỌI người đã đăng nhập (mirror `@AuthOnly` phía BE — vd
 * "Bảng tin", "Cài đặt"). Mục cha có `children` tự ẩn khi
 * KHÔNG con nào hiện (`nav-visibility.ts`) — bản thân mục cha không cần khai
 * `permission` riêng.
 *
 * Nguồn quyền THẬT (role nào có quyền gì) là dữ liệu do admin cấu hình ở
 * Cài đặt > Vai trò, KHÔNG hardcode trong file này.
 */
/** Nhóm nghiệp vụ trên sidebar. Mục KHÔNG khai `group` (Tổng quan, Bắt đầu) đứng đầu, ngoài mọi nhóm; Cài đặt ghim ở đáy. */
export type NavGroupKey = "ban_hang" | "cham_soc" | "van_hanh" | "he_thong"

/** Thứ tự + tiêu đề các nhóm trên sidebar; `order` = thứ tự mục trong nhóm (mục không liệt kê xếp cuối, giữ thứ tự gốc). */
export const NAV_GROUPS: readonly { key: NavGroupKey; title: string; order: readonly string[] }[] = [
  { key: "ban_hang", title: "Bán hàng", order: ["contacts", "products", "pos"] },
  { key: "cham_soc", title: "Chăm sóc", order: ["inbox", "marketing_hub", "newsfeed"] },
  { key: "van_hanh", title: "Vận hành", order: ["kanban", "reports"] },
  { key: "he_thong", title: "Hệ thống", order: ["connections"] },
]

export interface MenuItem {
  key: string
  /** Nhóm nghiệp vụ chứa mục này (xem `NavGroupKey`). */
  group?: NavGroupKey
  title: string
  icon: typeof Gauge
  href?: string
  iconColor: string
  badge?: boolean
  // Nhãn pill nhỏ cạnh tiêu đề (vd "Mới") — chỉ `ShellLeafItem` đọc field này.
  badgeLabel?: string
  /** Cần ĐÚNG quyền này để thấy mục. */
  permission?: Permission
  /** Cần ÍT NHẤT MỘT trong các quyền này (bỏ qua nếu đã khai `permission`). */
  anyOf?: readonly Permission[]
  /** Tính năng tổ chức quản mục này — tắt ở Cài đặt > Tính năng thì ẩn với MỌI người, kết hợp AND với quyền. */
  feature?: OrgFeatureKey
  /** Mục gom nhiều tính năng: hiện khi ÍT NHẤT MỘT tính năng trong danh sách đang bật (tắt hết ⇒ ẩn). */
  anyFeature?: readonly OrgFeatureKey[]
  children?: readonly ChildMenuItem[]
  // Ẩn hoàn toàn khỏi sidebar (override mọi thứ, kể cả admin) — page vẫn truy
  // cập được qua URL, chỉ giấu link khỏi điều hướng. KHÔNG liên quan RBAC.
  hidden?: boolean
  // Link NGOÀI (mở tab mới) thay vì điều hướng nội bộ — href là URL đầy đủ (http...).
  external?: boolean
}

export interface ChildMenuItem {
  key: string
  title: string
  icon: typeof Gauge
  href: string
  badge?: boolean
  permission?: Permission
  anyOf?: readonly Permission[]
  hidden?: boolean
}

export const menuItems: readonly MenuItem[] = [
  // ── CRM chính ──────────────────────────────────────────────────────────
  { key: "dashboard", title: "Tổng quan", icon: Gauge, href: "/dashboard", iconColor: "text-blue-600 dark:text-blue-400", feature: "dashboard" },
  { key: "contacts", group: "ban_hang", title: "Khách hàng", icon: ContactRound, href: "/contacts", iconColor: "text-emerald-600 dark:text-emerald-400", permission: "contacts.view", feature: "contacts" },
  // Menu "Dự án" — ẩn khỏi sidebar để menu gọn hơn. Page /projects vẫn truy cập qua URL trực tiếp.
  { key: "projects", group: "ban_hang", title: "Dự án", icon: Briefcase, href: "/projects", iconColor: "text-orange-500 dark:text-orange-400", hidden: true, permission: "products.view", feature: "products" },
  {
    key: "reports", group: "van_hanh",
    title: "Báo cáo",
    icon: ChartPie,
    href: "/reports",
    feature: "reports",
    iconColor: "text-rose-600 dark:text-rose-400",
    anyOf: [
      "reports.overview", "reports.customers", "reports.staff",
      "reports.channels",
    ],
  },
  // ── Khác ───────────────────────────────────────────────────────────────
  // "Bảng tin" — mở cho mọi role đã đăng nhập (mirror @AuthOnly phía BE).
  { key: "newsfeed", group: "cham_soc", title: "Bảng tin", icon: Newspaper, href: "/newsfeed", iconColor: "text-pink-500 dark:text-pink-400", feature: "newsfeed" },
  { key: "kanban", group: "van_hanh", title: "Công việc", icon: KanbanSquare, href: "/kanban", iconColor: "text-orange-600 dark:text-orange-400", permission: "kanban.view", feature: "kanban" },
  // Marketing (thiết kế «Phương án B»): một mục, bên trong là trung tâm 4 nhóm Nội dung · Tự động · Chiến dịch · Hiệu quả
  // (gộp «Đăng đa kênh», công cụ marketing của Fanpage, ZNS). Hiện khi bật ít nhất một trong các tính năng đăng bài / Fanpage / Zalo OA.
  { key: "marketing_hub", group: "cham_soc", title: "Marketing", icon: Megaphone, href: "/marketing", iconColor: "text-sky-600 dark:text-sky-400", badgeLabel: "Mới", anyOf: ["social.post", "integrations.webhooks", "contacts.update"], anyFeature: ["social_posting", "facebook_page", "zalo_oa"] },
  // Kết nối: trợ lý AI, Fanpage, Zalo OA, thanh toán, bán hàng, dữ liệu — tách khỏi Cài đặt cho gọn (nhóm theo loại bên trong).
  { key: "connections", group: "he_thong", title: "Kết nối", icon: PlugZap, href: "/connections", iconColor: "text-violet-600 dark:text-violet-400", anyOf: ["integrations.webhooks", "integrations.ai_connect", "integrations.ai_admin", "contacts.update", "deals.view", "pos.manage"], feature: "integrations" },
  { key: "settings", title: "Cài đặt", icon: Settings, href: "/settings", iconColor: "text-slate-600 dark:text-slate-400" },
] as const
