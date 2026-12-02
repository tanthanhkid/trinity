import { describe, expect, it } from "vitest"
import { HOUR_MS, formatLeft, listSignal, replyMsLeft, replyState, replyWindowNote } from "@/app/(dashboard)/inbox/_components/reply-window"
import { EMPTY_FILTER, facebookInboxParams, filterParams } from "@/lib/inbox-queries"

/** Luật 24 giờ trên ô soạn Hộp thư: trạng thái theo máy chủ, đồng hồ tính từ tin cuối của khách (mốc như `inbox.rs`). */
const NOW = Date.parse("2026-12-02T10:00:00.000Z")
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const conv = (lastInboundAgo: number | null, reply_mode: "standard" | "human_agent" | "closed", can_reply = reply_mode !== "closed") => ({
  can_reply, reply_mode, last_inbound_at: lastInboundAgo === null ? null : ago(lastInboundAgo),
})

describe("replyWindowNote", () => {
  it("trong 24 giờ: đồng hồ còn bao lâu; còn dưới 2 giờ thì cảnh báo", () => {
    const n = replyWindowNote(conv(3 * HOUR_MS + 36 * 60_000, "standard"), NOW)
    expect(n).toMatchObject({ state: "standard", text: "Còn 20 giờ 24 phút", warn: false })
    expect(replyWindowNote(conv(23 * HOUR_MS + 20 * 60_000, "standard"), NOW)).toMatchObject({ text: "Còn 40 phút", warn: true })
  })

  it("24 giờ–7 ngày: trả lời tay, đồng hồ tới mốc 7 ngày, ghi rõ thẻ trả lời của nhân viên", () => {
    const n = replyWindowNote(conv(24 * HOUR_MS, "human_agent"), NOW)
    expect(n.state).toBe("human_agent")
    expect(n.text).toBe("Trả lời tay · còn 6 ngày")
    expect(n.hint).toMatch(/chỉ nhân viên trả lời trực tiếp, trong 7 ngày/)
    expect(n.hint).toMatch(/thẻ trả lời của nhân viên/)
  })

  it("quá 7 ngày (hoặc máy chủ báo không trả lời được): khoá kèm lý do", () => {
    expect(replyWindowNote(conv(8 * 24 * HOUR_MS, "closed"), NOW)).toMatchObject({ state: "closed", warn: true })
    expect(replyWindowNote(conv(8 * 24 * HOUR_MS, "closed"), NOW).hint).toMatch(/quá 7 ngày kể từ/)
    expect(replyState({ can_reply: false, reply_mode: "standard" })).toBe("closed")
  })

  it("trạng thái theo máy chủ, đồng hồ kẹp ở 0 khi giờ máy khách lệch; thiếu mốc ⇒ không đồng hồ", () => {
    expect(replyMsLeft(conv(25 * HOUR_MS, "standard"), NOW)).toBe(0)
    expect(replyWindowNote(conv(25 * HOUR_MS, "standard"), NOW).text).toBe("Còn dưới 1 phút")
    expect(replyMsLeft(conv(null, "standard"), NOW)).toBeNull()
    expect(replyWindowNote(conv(null, "standard"), NOW).text).toBe("Trong 24 giờ")
    expect(replyMsLeft(conv(7 * 24 * HOUR_MS - 1, "human_agent"), NOW)).toBe(1)
  })

  it("định dạng thời gian còn lại", () => {
    expect(formatLeft(0)).toBe("dưới 1 phút")
    expect(formatLeft(59 * 60_000)).toBe("59 phút")
    expect(formatLeft(2 * HOUR_MS)).toBe("2 giờ")
    expect(formatLeft(3 * 24 * HOUR_MS + 4 * HOUR_MS + 5 * 60_000)).toBe("3 ngày 4 giờ")
  })
})

describe("listSignal", () => {
  it("chỉ nhắc khi sắp hết 24 giờ", () => {
    expect(listSignal(conv(23 * HOUR_MS + 20 * 60_000, "standard"), NOW)).toBe("còn 40 phút trong 24 giờ")
    expect(listSignal(conv(HOUR_MS, "standard"), NOW)).toBeNull()
    expect(listSignal(conv(30 * HOUR_MS, "human_agent"), NOW)).toBeNull()
    expect(listSignal(conv(25 * HOUR_MS, "standard"), NOW)).toBeNull()
  })
})

describe("tham số API Hộp thư", () => {
  it("Hộp thư Facebook: luôn kênh Facebook, page_id của Fanpage đang chọn, loại / chưa trả lời / tìm / trang trước", () => {
    expect(facebookInboxParams({ pageId: null, type: "", unanswered: false, q: "" })).toEqual({ channel: "facebook", limit: 60 })
    expect(facebookInboxParams({ pageId: "P", type: "comment", unanswered: true, q: " giá " }, "2026-12-01T00:00:00.000Z"))
      .toEqual({ channel: "facebook", limit: 60, page_id: "P", type: "comment", status: "unanswered", q: "giá", before: "2026-12-01T00:00:00.000Z" })
  })
  it("bộ lọc Tương tác cũ (nạp trước khi rê menu) vẫn đúng", () => {
    expect(filterParams(EMPTY_FILTER)).toEqual({})
    expect(filterParams({ ...EMPTY_FILTER, type: "comment", unanswered: true, rule: "1", from: "2026-10-16", q: " giá " }))
      .toEqual({ type: "comment", status: "unanswered", has_rule: "1", from: "2026-10-16T00:00:00+07:00", q: "giá" })
  })
})
