import { isUnderRoute } from "@/lib/route-match"

/**
 * Khi hệ thống CHƯA dựng quy trình chỉ 3 nơi mở được: Bắt đầu · Kết nối (để nối trợ lý AI) · Cài đặt (tối giản).
 * (Việc AI làm / đề xuất chờ duyệt mở trong khay `?ai_action=` ngay tại các trang này.)
 * Mọi route khác chuyển về `/bat-dau`. Dùng `isUnderRoute` (không startsWith trần).
 */
export const SETUP_HOME = "/bat-dau"
export const SETUP_ALLOWED_ROUTES = [SETUP_HOME, "/settings", "/connections"] as const

export function isAllowedBeforeSetup(pathname: string | null | undefined): boolean {
  return SETUP_ALLOWED_ROUTES.some((r) => isUnderRoute(pathname, r))
}

/** Khoá mục menu còn hiện khi chưa dựng. */
export const SETUP_MENU_KEYS = ["bat_dau", "connections", "settings"] as const

/** Tab Cài đặt còn hiện khi chưa dựng (tối giản: tài khoản, thành viên, thông báo; nối AI ở trang Kết nối). */
export const SETUP_SETTINGS_TABS = ["profile", "members", "notifications"] as const
