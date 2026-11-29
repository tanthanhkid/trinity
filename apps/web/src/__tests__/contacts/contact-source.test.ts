import { describe, expect, it } from "vitest"
import { sourceText } from "@/lib/contact-source"
import { buildContactFilterParams } from "@/hooks/use-contacts"
import { contactSignals } from "@/app/(dashboard)/contacts/_components/contact-signals"

describe("nhãn nguồn khách có Page", () => {
  const src = { label: "Facebook Messenger" }
  it("khách từ Page Facebook ⇒ «Facebook · Tên Page»", () => {
    expect(sourceText(src, { channel: "facebook", page_id: 3, name: "Cửa hàng Hoa" })).toBe("Facebook · Cửa hàng Hoa")
  })
  it("Zalo OA ⇒ «Zalo OA»; không có Page ⇒ nhãn nguồn thường; không gì cả ⇒ null", () => {
    expect(sourceText(null, { channel: "zalo_oa" })).toBe("Zalo OA")
    expect(sourceText(src, null)).toBe("Facebook Messenger")
    expect(sourceText(null, null)).toBeNull()
  })
  it("Page đã bị xoá (không còn tên) ⇒ rơi về nhãn nguồn", () => {
    expect(sourceText(src, { channel: "facebook", page_id: 9, name: null })).toBe("Facebook Messenger")
  })
  it("tín hiệu dòng khách ghi «Từ Facebook · Page»", () => {
    const s = contactSignals(
      { id: "1", source: { id: 1, value: "x", label: "Facebook Messenger" }, source_page: { channel: "facebook", name: "Tiệm A" }, latest_deal: null },
      undefined,
      "2026-11-29",
    )
    expect(s.find((x) => x.key === "source")?.text).toBe("Từ Facebook · Tiệm A")
  })
  it("bộ lọc nguồn: id thường ⇒ source_id, p<id> ⇒ source_page_id", () => {
    expect(buildContactFilterParams({ sourceId: "5" })).toEqual({ source_id: "5" })
    expect(buildContactFilterParams({ sourceId: "p12" })).toEqual({ source_page_id: "12" })
  })
})
