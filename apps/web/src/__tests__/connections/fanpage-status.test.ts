import { describe, expect, it } from "vitest"
import {
  connectionsView,
  daysToExpiry,
  fanpageGrants,
  fanpageStatus,
  sortFanpages,
} from "@/app/(dashboard)/connections/_components/fanpage-status"
import type { FacebookPageView } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

const NOW = Date.parse("2026-12-02T00:00:00Z")
const DAY = 86_400_000
const page = (over: Partial<FacebookPageView> = {}): FacebookPageView => ({
  id: 1, page_id: "1", name: "A", token_status: "active", token_checked_at: null, token_expires_at: null, data_access_expires_at: null,
  subscribed: true, default_assignee_id: 1, contact_source_id: 1, is_active: true, created_at: "2026-10-01T00:00:00Z", posting: null, disconnected: false, ...over,
})
const iso = (t: number) => new Date(t).toISOString()

describe("fanpageStatus", () => {
  it("Đã gỡ > Mất quyền > Đang tắt > Sắp hết hạn > Chưa nhận tin > Đang nối", () => {
    expect(fanpageStatus(page({ disconnected: true, is_active: false, token_status: "invalid" }), NOW)).toBe("removed")
    expect(fanpageStatus(page({ token_status: "expired" }), NOW)).toBe("lost")
    expect(fanpageStatus(page({ is_active: false }), NOW)).toBe("off")
    expect(fanpageStatus(page({ token_expires_at: iso(NOW + 3 * DAY) }), NOW)).toBe("expiring")
    expect(fanpageStatus(page({ subscribed: false }), NOW)).toBe("pending")
    expect(fanpageStatus(page(), NOW)).toBe("ok")
  })

  it("Sắp hết hạn: mốc gần nhất trong 7 ngày (token hoặc quyền truy cập dữ liệu); mốc đã qua hoặc xa thì không", () => {
    expect(daysToExpiry(page({ token_expires_at: iso(NOW + 30 * DAY), data_access_expires_at: iso(NOW + 2.5 * DAY) }), NOW)).toBe(3)
    expect(fanpageStatus(page({ data_access_expires_at: iso(NOW + 8 * DAY) }), NOW)).toBe("ok")
    expect(daysToExpiry(page({ token_expires_at: iso(NOW - DAY) }), NOW)).toBeNull()
  })
})

describe("fanpageGrants", () => {
  it("chỉ từ tín hiệu thật: đăng ký nhận tin, máy chủ bật bình luận, phần đăng bài", () => {
    expect(fanpageGrants(page({ posting: "on" }), true).map((g) => g.state)).toEqual(["co", "co", "co"])
    expect(fanpageGrants(page({ posting: "removed" }), false).map((g) => g.state)).toEqual(["co", "chua", "chua"])
    expect(fanpageGrants(page({ subscribed: false }), true).map((g) => g.state)).toEqual(["chua", "chua", "chua"])
    expect(fanpageGrants(page({ token_status: "invalid", posting: "on" }), true).map((g) => g.state)).toEqual(["mat", "mat", "mat"])
    expect(fanpageGrants(page(), true).map((g) => g.label)).toEqual(["Messenger", "Bình luận", "Đăng bài"])
  })
})

describe("sortFanpages", () => {
  it("Page cần xử lý lên đầu, Page đã gỡ xuống cuối", () => {
    const list = [page({ id: 1, name: "B" }), page({ id: 2, name: "C", disconnected: true, is_active: false }), page({ id: 3, name: "D", token_status: "invalid" }), page({ id: 4, name: "A" })]
    expect(sortFanpages(list, NOW).map((p) => p.id)).toEqual([3, 4, 1, 2])
  })
})

describe("connectionsView — /connections mở gì", () => {
  const v = (q: string, fb = true) => connectionsView(new URLSearchParams(q), fb)
  it("mặc định / ?muc=facebook / quay về OAuth ⇒ quản lý Fanpage; &page=<id> ⇒ cài đặt nhận khách của Page", () => {
    expect(v("")).toEqual({ kind: "facebook" })
    expect(v("muc=facebook")).toEqual({ kind: "facebook" })
    expect(v("facebook=connected&pages=2")).toEqual({ kind: "facebook" })
    expect(v("muc=facebook&page=7")).toEqual({ kind: "facebook-page", pageId: 7 })
    expect(v("muc=facebook&page=abc")).toEqual({ kind: "facebook" })
  })
  it("mục khác (?muc=ai — nút agent nối trợ lý AI —, webhook, Zalo, nang-cao) ⇒ Cài đặt nâng cao", () => {
    for (const q of ["muc=ai", "muc=webhook-out", "muc=zalo-oa", "muc=nang-cao", "zalo_oa=connected", "muc=audit"]) expect(v(q)).toEqual({ kind: "advanced" })
  })
  it("không thấy được Fanpage (quyền / tính năng tắt / chưa dựng) ⇒ luôn Cài đặt nâng cao", () => {
    expect(v("", false)).toEqual({ kind: "advanced" })
    expect(v("muc=facebook", false)).toEqual({ kind: "advanced" })
  })
})
