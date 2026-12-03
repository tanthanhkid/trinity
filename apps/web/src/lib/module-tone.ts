/**
 * Màu theo phân hệ cho ô icon «Ô màu nhạt» (12/2026) — dùng ở menu trái VÀ mọi chỗ khác trong app hiện icon phân hệ
 * (tiêu đề trang, thẻ Tổng quan, Cài đặt/Kết nối, ⌘K…) qua `<ModuleIcon>` (`components/ui/module-icon.tsx`).
 *
 * File này CHỈ chọn TÊN tông cho từng phân hệ; giá trị màu (nét icon / nền ô / nền đặc khi đang chọn, bản sáng lẫn
 * tối) nằm ở token `--color-app-mod-<tông>*` trong `styles/app-tokens.css` — đổi màu thì sửa ở đó, một chỗ.
 * Khoá phân hệ = khoá mục menu (`nav-config.ts`, `menu-extra.ts`, `menu-setup.ts`, `custom_<key>`).
 */

/** Mười phân hệ chính — màu do chủ dự án chọn, cố định theo khoá mục menu. */
export const MODULE_TONE_BY_KEY = {
  dashboard: "blue",
  inbox: "cyan",
  automation: "violet",
  social: "orange",
  bat_dau: "pink",
  contacts: "emerald",
  reports: "amber",
  kanban: "indigo",
  connections: "teal",
  settings: "slate",
} as const satisfies Record<string, string>

/**
 * Phân hệ khác đã biết (nhóm «Phân hệ khác», mục ẩn) — gán tông cố định, không trùng nhau, để hai mục cạnh nhau không
 * cùng màu do băm trùng.
 */
const MODULE_TONE_KNOWN_EXTRA = {
  products: "sky",
  pos: "rose",
  newsfeed: "purple",
  marketing_hub: "fuchsia",
  projects: "lime",
  briefings: "yellow",
} as const

/**
 * Bảng tông cho mọi phân hệ khác («Phân hệ khác», tính năng tuỳ biến, mục ghim thêm): KHÔNG trùng tông của
 * mười phân hệ chính. Khoá chưa có trong `MODULE_TONE_KNOWN_EXTRA` (bảng tuỳ biến) chọn theo băm khoá nên cùng một mục
 * luôn ra cùng một màu (không phụ thuộc thứ tự menu); hai bảng tuỳ biến vẫn có thể trùng màu nhau hoặc trùng mục đã biết.
 */
export const MODULE_TONE_EXTRA = ["sky", "rose", "lime", "fuchsia", "red", "yellow", "purple", "green"] as const

export type ModuleTone = (typeof MODULE_TONE_BY_KEY)[keyof typeof MODULE_TONE_BY_KEY] | (typeof MODULE_TONE_EXTRA)[number]

/** Băm FNV-1a 32 bit — ổn định giữa các lần tải, không cần thư viện. */
function hashKey(key: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Tông màu của một phân hệ (khoá mục menu: `dashboard`, `contacts`, `custom_…`). */
export function moduleTone(key: string): ModuleTone {
  if (Object.hasOwn(MODULE_TONE_BY_KEY, key)) return MODULE_TONE_BY_KEY[key as keyof typeof MODULE_TONE_BY_KEY]
  if (Object.hasOwn(MODULE_TONE_KNOWN_EXTRA, key)) return MODULE_TONE_KNOWN_EXTRA[key as keyof typeof MODULE_TONE_KNOWN_EXTRA]
  // View ghim lên menu có khoá `custom_<bảng>__<view>`: băm theo BẢNG để menu, tiêu đề trang của bảng lẫn mọi view cùng màu.
  const base = key.startsWith("custom_") ? key.split("__")[0] : key
  return MODULE_TONE_EXTRA[hashKey(base) % MODULE_TONE_EXTRA.length]
}
