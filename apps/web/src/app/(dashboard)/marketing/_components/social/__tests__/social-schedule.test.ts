import { describe, expect, it } from "vitest"
import type { SocialAccount, SocialPost, SocialTarget } from "@/hooks/use-social"
import {
  accountsForPage, countByDay, failedBefore, firstLine, groupUpcoming, longDay, postsInScope, postsOnDay, rowStatus, shortDay,
} from "../social-schedule"

const target = (account_id: number, status: SocialTarget["status"]): SocialTarget => ({
  id: account_id * 10, account_id, account_name: `P${account_id}`, network: "facebook", caption: null, status, attempts: 0, url: null, last_error: null, published_at: null,
})
let seq = 0
const post = (at: string, targets: SocialTarget[], status: SocialPost["status"] = "scheduled"): SocialPost => ({
  id: ++seq, content: "Dòng đầu\nDòng hai", media: [], scheduled_at: at, status, source: "web", created_at: at, targets,
})
const acc = (id: number, external_id: string, extra: Partial<SocialAccount> = {}): SocialAccount => ({
  id, network: "facebook", external_id, name: `Page ${id}`, avatar_url: null, status: "active", last_error: null, ...extra,
})

describe("lịch đăng theo Fanpage", () => {
  it("khớp kênh đăng bài với Fanpage qua page_id, bỏ kênh đã gỡ", () => {
    const list = [acc(1, "111"), acc(2, "222"), acc(3, "111", { removed: true })]
    expect(accountsForPage(list, "111").map((a) => a.id)).toEqual([1])
    expect(accountsForPage(list, "999")).toEqual([])
  })

  it("chỉ bài có lượt đăng lên Fanpage đang chọn; không biết Fanpage thì không lọc", () => {
    const a = post("2026-12-02T01:00:00Z", [target(1, "queued")])
    const b = post("2026-12-02T02:00:00Z", [target(2, "queued")])
    const c = post("2026-12-02T03:00:00Z", [target(1, "queued"), target(2, "queued")])
    expect(postsInScope([a, b, c], new Set([1])).map((p) => p.id)).toEqual([a.id, c.id])
    expect(postsInScope([a, b, c], null)).toHaveLength(3)
  })

  it("trạng thái theo lượt đăng của Page này, không theo bài chung", () => {
    const p = post("2026-12-02T01:00:00Z", [target(1, "published"), target(2, "failed")], "partial")
    expect(rowStatus(p, new Set([1]))).toBe("published")
    expect(rowStatus(p, new Set([2]))).toBe("failed")
    expect(rowStatus(p, null)).toBe("partial")
    expect(rowStatus(post("2026-12-02T01:00:00Z", [target(1, "cancelled")]), new Set([1]))).toBe("cancelled")
    expect(rowStatus(post("2026-12-02T01:00:00Z", [target(1, "publishing")]), new Set([1]))).toBe("publishing")
    expect(rowStatus(post("2026-12-02T01:00:00Z", [target(1, "queued")]), new Set([1]))).toBe("scheduled")
  })

  it("nhóm Hôm nay · Ngày mai · Tuần này theo giờ Việt Nam", () => {
    const today = "2026-12-02"
    // 23:30 ngày 01/12 UTC = 06:30 ngày 02/12 giờ VN ⇒ Hôm nay.
    const vnMorning = post("2026-12-01T23:30:00Z", [target(1, "queued")])
    const tomorrow = post("2026-12-03T01:00:00Z", [target(1, "queued")])
    const week = post("2026-12-06T01:00:00Z", [target(1, "queued")])
    const tooFar = post("2026-12-09T01:00:00Z", [target(1, "queued")])
    const past = post("2026-12-01T01:00:00Z", [target(1, "published")], "published")
    const cancelled = post("2026-12-02T05:00:00Z", [target(1, "cancelled")], "cancelled")
    const g = groupUpcoming([week, tooFar, past, tomorrow, cancelled, vnMorning], today)
    expect(g.map((x) => x.key)).toEqual(["today", "tomorrow", "week"])
    expect(g[0].posts.map((p) => p.id)).toEqual([vnMorning.id])
    expect(g[0].title).toBe("Hôm nay · Thứ Tư 02/12")
    expect(g[1].posts.map((p) => p.id)).toEqual([tomorrow.id])
    expect(g[2].posts.map((p) => p.id)).toEqual([week.id])
  })

  it("bài đã huỷ trên Page này không hiện dù bài chung còn chạy ở Page khác", () => {
    const p = post("2026-12-02T03:00:00Z", [target(1, "cancelled"), target(2, "queued")])
    expect(groupUpcoming([p], "2026-12-02", new Set([1]))[0].posts).toEqual([])
    expect(groupUpcoming([p], "2026-12-02", new Set([2]))[0].posts).toHaveLength(1)
    expect(postsOnDay([p], "2026-12-02", new Set([1]))).toEqual([])
  })

  it("bài lỗi trước hôm nay để thử lại; đếm bài theo ngày cho lịch tháng", () => {
    const failed = post("2026-11-30T01:00:00Z", [target(1, "failed")], "failed")
    const okOther = post("2026-11-30T02:00:00Z", [target(1, "published"), target(2, "failed")], "partial")
    expect(failedBefore([failed, okOther], "2026-12-02", new Set([1])).map((p) => p.id)).toEqual([failed.id])
    const m = countByDay([failed, okOther], new Set([1]))
    expect(m.get("2026-11-30")).toEqual({ n: 2, failed: true })
  })

  it("chữ hiển thị", () => {
    expect(longDay("2026-12-06")).toBe("Chủ nhật 06/12")
    expect(shortDay("2026-12-04")).toBe("T6 04/12")
    expect(firstLine("\n  Mở bán matcha  \nDòng 2")).toBe("Mở bán matcha")
  })
})
