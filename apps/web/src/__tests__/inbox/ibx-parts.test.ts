import { describe, expect, it } from "vitest"
import { avatarTone, groupByDay, inboxPulse, shortSpan, waitInfo } from "@/app/(dashboard)/inbox/_components/ibx-parts"
import type { Interaction } from "@/lib/inbox-queries"

/** Mảnh trình bày của Hộp thư: chỉ suy ra từ dòng đã tải — màu avatar, chip «chờ bao lâu», nhóm theo ngày, số nhanh. */
const NOW = Date.parse("2026-12-11T05:00:00.000Z") // 12:00 giờ VN
const row = (over: Partial<Interaction>): Interaction => ({
  key: "k", channel: "facebook", type: "message", page_id: "P", channel_name: "", at: new Date(NOW).toISOString(), customer_name: "Lan",
  contact_id: null, text: null, post_url: null, rule_name: null, auto_result: null, hidden: false, status: "unanswered", ref: {}, ...over,
})

describe("ibx-parts", () => {
  it("màu avatar ổn định theo tên, không phân biệt hoa thường / khoảng trắng hai đầu", () => {
    expect(avatarTone("Nguyễn Lan")).toBe(avatarTone("  nguyễn lan "))
    const tones = new Set(["An", "Bình", "Chi", "Dũng", "Hoa", "Khoa", "Linh", "Minh"].map(avatarTone))
    expect(tones.size).toBeGreaterThan(2)
  })

  it("chờ bao lâu: chỉ dòng chưa trả lời; tin nhắn tính từ tin cuối của khách; mức gấp 30 phút / 2 giờ", () => {
    expect(waitInfo(row({ status: "answered" }), NOW)).toBeNull()
    expect(waitInfo(row({ at: new Date(NOW - 10_000).toISOString() }), NOW)?.label).toBe("Vừa nhắn")
    expect(waitInfo(row({ at: new Date(NOW - 12 * 60_000).toISOString() }), NOW)).toMatchObject({ label: "Chờ 12 phút", urgency: "fresh" })
    expect(waitInfo(row({ at: new Date(NOW - 45 * 60_000).toISOString() }), NOW)?.urgency).toBe("warm")
    const msg = row({ at: new Date(NOW).toISOString(), last_inbound_at: new Date(NOW - 3 * 3600_000).toISOString() })
    expect(waitInfo(msg, NOW)).toMatchObject({ label: "Chờ 3 giờ", urgency: "late" })
    expect(shortSpan(50 * 3600_000)).toBe("2 ngày")
  })

  it("nhóm Hôm nay / Hôm qua / Cũ hơn theo giờ VN, giữ thứ tự trong nhóm, bỏ nhóm rỗng", () => {
    const g = groupByDay([
      { at: "2026-12-11T01:00:00.000Z", id: 1 },
      { at: "2026-12-10T16:30:00.000Z", id: 2 }, // 23:30 hôm qua (VN)
      { at: "2026-12-11T00:10:00.000Z", id: 3 },
      { at: "2026-12-01T00:00:00.000Z", id: 4 },
    ], "2026-12-11")
    expect(g.map((x) => [x.group, x.rows.map((r) => r.id)])).toEqual([["today", [1, 3]], ["yesterday", [2]], ["older", [4]]])
    expect(groupByDay([{ at: "2026-12-11T01:00:00.000Z" }], "2026-12-11").map((x) => x.group)).toEqual(["today"])
  })

  it("số nhanh: chờ trả lời, có tin mới, sắp hết 24 giờ, chờ lâu", () => {
    const p = inboxPulse([
      row({ key: "a", unread_count: 2 }),
      row({ key: "b", status: "staff", type: "comment" }),
      row({ key: "c", at: new Date(NOW - 5 * 3600_000).toISOString() }),
    ], NOW, (r) => r.key === "a", true)
    expect(p).toEqual({ waiting: 2, unread: 1, expiring: 1, late: 1, more: true })
  })
})
