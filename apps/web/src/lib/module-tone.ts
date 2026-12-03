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
 * Bảng tông cho mọi phân hệ khác («Phân hệ khác», tính năng tuỳ biến, mục ghim thêm): KHÔNG trùng tông của
 * mười phân hệ chính, chọn theo băm khoá nên cùng một mục luôn ra cùng một màu (không phụ thuộc thứ tự menu).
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
  const fixed = (MODULE_TONE_BY_KEY as Record<string, ModuleTone>)[key]
  if (fixed) return fixed
  return MODULE_TONE_EXTRA[hashKey(key) % MODULE_TONE_EXTRA.length]
}
