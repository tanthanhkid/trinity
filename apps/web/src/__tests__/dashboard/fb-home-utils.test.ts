import { describe, expect, it } from "vitest"
import {
  attentionItems,
  awaitingSummary,
  countFailedPosts,
  pageConnectionRows,
} from "@/app/(dashboard)/dashboard/_components/fb-home-utils"

const H = 3_600_000
const NOW = Date.parse("2026-12-02T10:00:00Z")
const ago = (h: number) => new Date(NOW - h * H).toISOString()
const PAGE = { id: 1, page_id: "111", name: "Tiệm A", token_status: "valid", disconnected: false, is_active: true, subscribed: true, posting: "on" } as never

describe("Tổng quan Facebook — logic thuần", () => {
  it("tin chờ theo Page; sắp quá 24 giờ = 20–24 giờ từ tin cuối của khách, còn trong cửa sổ thường", () => {
    const rows = [
      { page_id: "111", last_inbound_at: ago(1), reply_mode: "standard" as const },
      { page_id: "111", last_inbound_at: ago(21), reply_mode: "standard" as const },
      { page_id: "111", last_inbound_at: ago(30), reply_mode: "human_agent" as const },
      { page_id: "222", last_inbound_at: ago(22), reply_mode: "standard" as const },
      { page_id: "111", last_inbound_at: ago(200), reply_mode: "closed" as const, can_reply: false },
    ]
    expect(awaitingSummary(rows, "111", NOW)).toEqual({ waiting: 3, expiring: 1 })
    expect(awaitingSummary(rows, null, NOW)).toEqual({ waiting: 4, expiring: 2 })
  })

  it("kết nối của Page: ổn / chưa nhận tin / mất quyền / chưa bật đăng bài — không tô xanh thứ chưa có", () => {
    expect(pageConnectionRows(PAGE).map((r) => r.tone)).toEqual(["ok", "ok", "ok"])
    expect(pageConnectionRows({ ...(PAGE as object), subscribed: false, posting: null } as never).map((r) => r.tone)).toEqual(["warn", "warn", "off"])
    expect(pageConnectionRows({ ...(PAGE as object), token_status: "expired" } as never).every((r) => r.tone === "bad")).toBe(true)
  })

  it("cần xử lý: chỉ mục có dữ liệu thật", () => {
    expect(attentionItems({ page: PAGE, expiring: 0, failedPosts: 0, pendingAi: 0 })).toEqual([])
    const broken = { ...(PAGE as object), disconnected: true } as never
    expect(attentionItems({ page: broken, expiring: 4, failedPosts: 2, pendingAi: 1 }).map((i) => i.key)).toEqual(["page", "expiring", "posts", "ai"])
  })

  it("bài lỗi: chỉ bài Facebook lỗi của tài khoản đăng bài trùng id Page", () => {
    const posts = [
      { targets: [{ account_id: 5, network: "facebook", status: "failed" }] },
      { targets: [{ account_id: 6, network: "facebook", status: "failed" }] },
      { targets: [{ account_id: 5, network: "facebook", status: "published" }] },
    ]
    const accounts = [{ id: 5, external_id: "111" }, { id: 6, external_id: "222" }]
    expect(countFailedPosts(posts, accounts, "111")).toBe(1)
    expect(countFailedPosts(posts, accounts, null)).toBe(2)
    expect(countFailedPosts(posts, accounts, "999")).toBe(0)
  })
})
