import type { OrgFeatureKey } from "@trinity/rbac"
import { trimEndChars } from "@/lib/text-scan"

/** Bốn nhóm của trung tâm Marketing (thiết kế «Phương án B»). */
export type MarketingGroup = "noi-dung" | "tu-dong" | "chien-dich" | "hieu-qua"

export interface MarketingItem {
  /** Đường dẫn đầy đủ, mỗi mục một URL riêng (bản xuất tĩnh: mỗi mục một thư mục `page.tsx`). */
  href: string
  label: string
  group: MarketingGroup
  /** Tính năng tổ chức quản mục này; tắt ⇒ ẩn mục. */
  feature: OrgFeatureKey
  /** Đường dẫn khác cũng tô sáng mục này (vd «Bài đã đăng», «Soạn bài» thuộc «Lịch & bài đăng»). */
  also?: readonly string[]
}

export const MARKETING_HOME = "/marketing"

export const MARKETING_GROUPS: ReadonlyArray<{ key: MarketingGroup; label: string }> = [
  { key: "noi-dung", label: "Nội dung" },
  { key: "tu-dong", label: "Tự động" },
  { key: "chien-dich", label: "Chiến dịch" },
  { key: "hieu-qua", label: "Hiệu quả" },
]

export const MK = {
  calendar: "/marketing/noi-dung/lich",
  posts: "/marketing/noi-dung/bai-dang",
  compose: "/marketing/noi-dung/soan",
  drafts: "/marketing/noi-dung/nhap",
  library: "/marketing/noi-dung/thu-vien",
  channels: "/marketing/noi-dung/kenh",
  comments: "/marketing/tu-dong/binh-luan",
  flows: "/marketing/tu-dong/kich-ban",
  links: "/marketing/tu-dong/link-chat",
  messenger: "/marketing/chien-dich/messenger",
  zns: "/marketing/chien-dich/zns",
  customers: "/marketing/hieu-qua/khach",
  stats: "/marketing/hieu-qua/bai-dang",
} as const

export const MARKETING_ITEMS: readonly MarketingItem[] = [
  { href: MK.calendar, label: "Lịch & bài đăng", group: "noi-dung", feature: "social_posting", also: [MK.posts, MK.channels] },
  { href: MK.drafts, label: "Bản nháp", group: "noi-dung", feature: "social_posting" },
  { href: MK.library, label: "Thư viện ảnh, mẫu câu", group: "noi-dung", feature: "social_posting" },
  { href: MK.comments, label: "Trả lời bình luận", group: "tu-dong", feature: "facebook_page" },
  { href: MK.flows, label: "Kịch bản nhắn tin", group: "tu-dong", feature: "facebook_page" },
  { href: MK.links, label: "Link & QR mở chat", group: "tu-dong", feature: "facebook_page" },
  { href: MK.messenger, label: "Gửi Messenger hàng loạt", group: "chien-dich", feature: "facebook_page" },
  { href: MK.zns, label: "Gửi ZNS", group: "chien-dich", feature: "zalo_oa" },
  { href: MK.customers, label: "Khách theo kênh & Page", group: "hieu-qua", feature: "contacts" },
  { href: MK.stats, label: "Thống kê bài đăng", group: "hieu-qua", feature: "social_posting" },
]

/** Tính năng nào bật thì mục Marketing trên menu hiện (đủ một trong số này). */
export const MARKETING_FEATURES: readonly OrgFeatureKey[] = ["social_posting", "facebook_page", "zalo_oa"]

/** Mục đang mở theo đường dẫn (bỏ `/` cuối của bản xuất tĩnh). */
export function activeItem(pathname: string | null | undefined): MarketingItem | undefined {
  const p = trimEndChars(pathname ?? "", "/")
  return MARKETING_ITEMS.find((i) => i.href === p || i.also?.includes(p))
}

/** Lọc mục theo công tắc tính năng (thiếu khoá ⇒ coi như bật). */
export function visibleItems(features: Partial<Record<OrgFeatureKey, boolean>> | undefined): MarketingItem[] {
  return MARKETING_ITEMS.filter((i) => features?.[i.feature] !== false)
}

/** Giữ các tham số tô sáng (`?post=`, `?link=`…) khi chuyển từ link cũ. */
function withParams(path: string, src: URLSearchParams, keys: readonly string[]): string {
  const out = new URLSearchParams()
  for (const k of keys) {
    const v = src.get(k)
    if (v !== null) out.set(k, v)
  }
  const q = out.toString()
  return q ? `${path}?${q}` : path
}

/**
 * Link cũ của «Đăng đa kênh» (`/social?tab=…&post=…`) ⇒ chỗ mới trong Marketing. `?social=` là kết quả OAuth của kênh
 * đăng bài (máy chủ vẫn chuyển về `/social?tab=channels&social=…`), nên tham số đó đi theo sang mục Kênh đăng bài.
 */
export function legacySocialHref(params: URLSearchParams): string {
  const tab = params.get("tab")
  if (params.get("social") !== null || tab === "channels") return withParams(MK.channels, params, ["social", "count", "reason", "network", "notice"])
  switch (tab) {
    case "compose": return MK.compose
    case "drafts": return withParams(MK.drafts, params, ["draft"])
    case "calendar": return MK.calendar
    case "posts": return withParams(MK.posts, params, ["post"])
    case "stats": return MK.stats
    case "library": return withParams(MK.library, params, ["media"])
  }
  if (params.get("post")) return withParams(MK.posts, params, ["post"])
  if (params.get("media")) return withParams(MK.library, params, ["media"])
  if (params.get("draft")) return withParams(MK.drafts, params, ["draft"])
  return MARKETING_HOME
}

/** `?tab=` (hoặc `?xem=` cũ) của trang quản lý Fanpage trỏ công cụ marketing ⇒ chỗ mới; `null` = vẫn ở trang Fanpage. */
export function legacyFacebookHref(params: URLSearchParams): string | null {
  switch (params.get("tab") ?? params.get("xem")) {
    case "binh-luan": case "comments": return MK.comments
    case "link-chat": case "links": return withParams(MK.links, params, ["link"])
    case "kich-ban": case "flows": return withParams(MK.flows, params, ["kich-ban"])
    case "gui-hang-loat": case "broadcasts": return withParams(MK.messenger, params, ["luot"])
    default: return null
  }
}

/** `?muc=zalo-oa&tab=zns` ⇒ Marketing › Gửi ZNS. */
export function legacyZaloHref(params: URLSearchParams): string | null {
  const t = params.get("tab") ?? params.get("xem")
  return t === "zns" || t === "gui-zns" ? MK.zns : null
}
