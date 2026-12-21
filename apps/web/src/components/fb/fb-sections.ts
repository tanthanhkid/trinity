import type { OrgFeatureKey, Permission } from "@trinity/rbac"
import type { PageTab } from "@/components/fb/page-tabs"
import { trimEndChars } from "@/lib/text-scan"

/**
 * Các màn gộp dưới một mục menu (thiết kế 12/2026) — tiêu đề trang + «tab trang». Route cũ `/marketing/**` giữ nguyên
 * (link cũ, thông báo, trợ lý AI đang trỏ tới), chỉ đổi chỗ chúng đứng trên menu.
 *  - Tự động: Bình luận → nhắn riêng · Kịch bản nhắn tin (gồm Link & QR mở chat — một kiểu kích hoạt) · Thư viện mẫu
 *  - Khách hàng: Danh sách khách · Phân khúc & gửi tin
 *  - Lịch đăng bài: Lịch · Bản nháp · Ảnh & mẫu câu · Thống kê
 */
export interface FbSectionTab extends PageTab {
  feature?: OrgFeatureKey
  /** Quyền cần để thấy tab — khớp quyền của mục menu tương ứng (`nav-config.ts`). */
  permission?: Permission
}

export interface FbSection {
  key: "tu-dong" | "khach-hang" | "lich-dang"
  title: string
  /** Mọi route thuộc màn này (khớp tiền tố). */
  routes: readonly string[]
  tabs: readonly FbSectionTab[]
}

export const FB_SECTIONS: readonly FbSection[] = [
  {
    key: "tu-dong",
    title: "Tự động",
    routes: ["/marketing/tu-dong"],
    tabs: [
      { href: "/marketing/tu-dong/binh-luan", label: "Bình luận → nhắn riêng", feature: "facebook_page", permission: "integrations.webhooks" },
      { href: "/marketing/tu-dong/kich-ban", label: "Kịch bản nhắn tin", feature: "facebook_page", permission: "integrations.webhooks", match: ["/marketing/tu-dong/link-chat"] },
      { href: "/marketing/tu-dong/mau", label: "Thư viện mẫu", feature: "facebook_page", permission: "integrations.webhooks" },
    ],
  },
  {
    key: "khach-hang",
    title: "Khách hàng",
    routes: ["/marketing/chien-dich/messenger"],
    tabs: [
      { href: "/contacts", label: "Danh sách khách", feature: "contacts", permission: "contacts.view" },
      { href: "/marketing/chien-dich/messenger", label: "Phân khúc & gửi tin", feature: "facebook_page", permission: "integrations.webhooks" },
    ],
  },
  {
    key: "lich-dang",
    title: "Lịch đăng bài",
    routes: ["/marketing/noi-dung", "/marketing/hieu-qua/bai-dang"],
    tabs: [
      { href: "/marketing/noi-dung/lich", label: "Lịch", feature: "social_posting", permission: "social.post", match: ["/marketing/noi-dung/bai-dang", "/marketing/noi-dung/kenh"] },
      { href: "/marketing/noi-dung/nhap", label: "Bản nháp", feature: "social_posting", permission: "social.post" },
      { href: "/marketing/noi-dung/thu-vien", label: "Ảnh & mẫu câu", feature: "social_posting", permission: "social.post" },
      { href: "/marketing/hieu-qua/bai-dang", label: "Thống kê", feature: "social_posting", permission: "social.post" },
    ],
  },
]

function under(path: string, route: string) {
  return path === route || path.startsWith(`${route}/`)
}

/** Màn gộp chứa đường dẫn này (bỏ `/` cuối của bản xuất tĩnh). */
export function fbSectionFor(pathname: string | null | undefined): FbSection | undefined {
  const p = trimEndChars(pathname ?? "", "/")
  return FB_SECTIONS.find((s) => s.routes.some((r) => under(p, r)) || s.tabs.some((t) => under(p, t.href)))
}

/** Tab theo công tắc tính năng (thiếu khoá ⇒ coi như bật) AND quyền (cùng luật với menu). */
export function visibleTabs(
  s: FbSection,
  features: Partial<Record<OrgFeatureKey, boolean>> | undefined,
  can: (p: Permission) => boolean = () => true,
): FbSectionTab[] {
  return s.tabs.filter((t) => (!t.feature || features?.[t.feature] !== false) && (!t.permission || can(t.permission)))
}
