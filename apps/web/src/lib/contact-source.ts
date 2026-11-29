/** Kênh + Page/OA khách đến từ (BE: `source_page`; chỉ có khi khách đến từ Facebook hoặc Zalo OA). */
export interface SourcePage {
  channel: "facebook" | "zalo_oa" | string
  page_id?: number | null
  name?: string | null
}

/** Tiền tố giá trị bộ lọc nguồn khi chọn một Page Facebook (`p<facebook_pages.id>`), để phân biệt với id nguồn thường. */
export const SOURCE_PAGE_PREFIX = "p"

interface SourceOpt { label: string }

/**
 * Nhãn nguồn hiển thị: «Facebook · Tên Page» / «Zalo OA»; không có Page thì nhãn nguồn thường. Tên Page là tên hiện tại
 * (BE join lúc đọc) nên đổi tên Page là đổi theo.
 */
export function sourceText(source?: SourceOpt | null, page?: SourcePage | null): string | null {
  if (page?.channel === "facebook" && page.name) return `Facebook · ${page.name}`
  if (page?.channel === "zalo_oa") return "Zalo OA"
  return source?.label ?? null
}
