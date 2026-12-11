import {
  Gauge, ContactRound,
  Settings, ChartPie, Newspaper, PlugZap,
  Briefcase,
  KanbanSquare, Workflow, CalendarDays, Megaphone,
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
/**
 * Menu xoay quanh vòng Facebook (12/2026): Tổng quan · Hộp thư · Tự động · Khách hàng · Lịch đăng bài · Báo cáo,
 * chân sidebar Kết nối · Cài đặt — KHÔNG nhãn nhóm. Phân hệ ngoài vòng Facebook (Sản phẩm, POS, Công việc, Bảng tin)
 * gom vào nhóm «Phân hệ khác» (thu gọn mặc định, chỉ hiện khi tổ chức bật phân hệ đó); bật/tắt ở Cài đặt › Phân hệ khác.
 */
export type NavGroupKey = "khac"

/** Thứ tự + tiêu đề các nhóm trên sidebar; `order` = thứ tự mục trong nhóm (mục không liệt kê xếp cuối, giữ thứ tự gốc). */
export const NAV_GROUPS: readonly { key: NavGroupKey; title: string; order: readonly string[] }[] = [
  { key: "khac", title: "Phân hệ khác", order: ["products", "pos", "kanban", "newsfeed", "marketing_hub"] },
]

/** Nhóm thu gọn mặc định (người dùng mở ra thì nhớ theo `use-nav-group-collapse`). */
export const NAV_GROUPS_COLLAPSED_BY_DEFAULT: readonly NavGroupKey[] = ["khac"]

/** Mục nằm ở chân sidebar (ngoài vùng cuộn, không ghim), theo thứ tự. */
export const NAV_FOOTER_KEYS = ["connections", "settings"] as const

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
  /** Đường dẫn khác cũng làm mục này sáng (vd «Tự động» trỏ `/marketing/tu-dong/binh-luan` nhưng sáng cho cả `/marketing/tu-dong/*`). */
  activePrefixes?: readonly string[]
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
  { key: "dashboard", title: "Tổng quan", icon: Gauge, href: "/dashboard", iconColor: "text-blue-600 dark:text-blue-400", feature: "dashboard" },
  // «Tự động»: tab Bình luận → nhắn riêng · Kịch bản nhắn tin · Thư viện mẫu (route cũ `/marketing/tu-dong/*` giữ nguyên).
  {
    key: "automation", title: "Tự động", icon: Workflow, href: "/marketing/tu-dong/binh-luan",
    iconColor: "text-violet-600 dark:text-violet-400",
    activePrefixes: ["/marketing/tu-dong"],
    permission: "integrations.webhooks", feature: "facebook_page",
  },
  // «Khách hàng»: tab Danh sách khách · Phân khúc & gửi tin (`/marketing/chien-dich/messenger`).
  { key: "contacts", title: "Khách hàng", icon: ContactRound, href: "/contacts", iconColor: "text-emerald-600 dark:text-emerald-400", permission: "contacts.view", feature: "contacts", activePrefixes: ["/marketing/chien-dich/messenger"] },
  // «Lịch đăng bài»: bài đăng lên Fanpage đang chọn (route cũ `/marketing/noi-dung/*`).
  { key: "social", title: "Lịch đăng bài", icon: CalendarDays, href: "/marketing/noi-dung/lich", iconColor: "text-sky-600 dark:text-sky-400", activePrefixes: ["/marketing/noi-dung", "/marketing/hieu-qua/bai-dang"], permission: "social.post", feature: "social_posting" },
  {
    key: "reports",
    title: "Báo cáo",
    icon: ChartPie,
    href: "/reports",
    feature: "reports",
    iconColor: "text-rose-600 dark:text-rose-400",
    activePrefixes: ["/marketing/hieu-qua/khach"],
    anyOf: [
      "reports.overview", "reports.customers", "reports.staff",
      "reports.channels",
    ],
  },
  // ── Phân hệ khác (thu gọn) ──────────────────────────────────────────────
  // Trung tâm Marketing (tổng quan đăng bài, tự động, chiến dịch, khách theo kênh). Zalo OA đã gỡ (12/2026) ⇒ gắn theo Fanpage / đăng bài.
  { key: "marketing_hub", group: "khac", title: "Marketing", icon: Megaphone, href: "/marketing", iconColor: "text-sky-600 dark:text-sky-400", anyOf: ["contacts.update", "integrations.webhooks"], anyFeature: ["facebook_page", "social_posting"] },
  // Menu "Dự án" — ẩn khỏi sidebar để menu gọn hơn. Page /projects vẫn truy cập qua URL trực tiếp.
  { key: "projects", group: "khac", title: "Dự án", icon: Briefcase, href: "/projects", iconColor: "text-orange-500 dark:text-orange-400", hidden: true, permission: "products.view", feature: "products" },
  // "Bảng tin" — mở cho mọi role đã đăng nhập (mirror @AuthOnly phía BE).
  { key: "newsfeed", group: "khac", title: "Bảng tin", icon: Newspaper, href: "/newsfeed", iconColor: "text-pink-500 dark:text-pink-400", feature: "newsfeed" },
  { key: "kanban", group: "khac", title: "Công việc", icon: KanbanSquare, href: "/kanban", iconColor: "text-orange-600 dark:text-orange-400", permission: "kanban.view", feature: "kanban" },
  // Kết nối: Fanpage Facebook (chọn Page, nối lại, quyền) + Cài đặt nâng cao — chân sidebar.
  { key: "connections", title: "Kết nối", icon: PlugZap, href: "/connections", iconColor: "text-violet-600 dark:text-violet-400", anyOf: ["integrations.webhooks", "integrations.ai_connect", "integrations.ai_admin", "contacts.update", "deals.view", "pos.manage"], feature: "integrations" },
  { key: "settings", title: "Cài đặt", icon: Settings, href: "/settings", iconColor: "text-slate-600 dark:text-slate-400" },
] as const
