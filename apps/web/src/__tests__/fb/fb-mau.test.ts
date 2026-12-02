import { describe, expect, it } from "vitest"
import { MAU, NGANH, mauPhoBien, mauValues, draftTime, fill, type Nganh } from "@/components/fb/mau/mau-data"
import { buildComment, buildDrafts, buildFlow, commentProblem, flowInputProblem, mauPreview } from "@/components/fb/mau/mau-build"
import { answer, checkSteps, nextAfter, previewPath, runFrom } from "@/app/(dashboard)/settings/_components/integrations/facebook-flows-sim"
import type { FlowStep } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

const NOW = new Date(2026, 11, 2, 21, 0) // Thứ Tư 02/12, 21:00

describe("Thư viện mẫu", () => {
  it("mỗi mẫu × mỗi ngành đều qua kiểm giới hạn của máy chủ, chỉ còn {ten} chưa thay", () => {
    for (const m of MAU) {
      for (const n of Object.keys(NGANH) as Nganh[]) {
        const v = mauValues(m, n, "Shop Test", {})
        const texts: string[] = []
        if (m.loai === "bl") {
          const r = buildComment(m, v, "111")
          expect(commentProblem(r), m.id).toBeNull()
          expect(r.mode).toBe("test")
          expect(r.page_id).toBe("111")
          texts.push(...r.public_replies, r.private_reply ?? "")
        } else if (m.loai === "kb") {
          const f = buildFlow(m, v, "111")
          expect(flowInputProblem(f), `${m.id}/${n}`).toBeNull()
          expect(f.is_active).toBe(false)
          expect(f.trigger).not.toBe("chat_link")
          texts.push(...f.steps.map((s) => s.text), ...f.steps.flatMap((s) => (s.buttons ?? []).map((b) => b.title)))
        } else {
          const d = buildDrafts(m, v, NOW)
          expect(d).toHaveLength(3)
          for (const x of d) expect(new Date(x.scheduled_at as string).getTime()).toBeGreaterThan(NOW.getTime())
          texts.push(...d.map((x) => x.content ?? ""))
        }
        for (const t of texts) expect(t.replace(/\{ten\}/g, ""), `${m.id}: ${t}`).not.toMatch(/\{\w+\}/)
        expect(mauPreview(m, v, NOW).lines.length).toBeGreaterThan(1)
      }
    }
  })

  it("có 12 mẫu, id không trùng, mỗi loại có 3 mẫu phổ biến cho trạng thái trống", () => {
    expect(MAU).toHaveLength(12)
    expect(new Set(MAU.map((m) => m.id)).size).toBe(12)
    for (const l of ["bl", "kb", "ld"] as const) expect(mauPhoBien(l)).toHaveLength(3)
  })

  it("điền giá trị: giữ {ten}, thay {shop} cả khi nằm trong giá trị khác", () => {
    expect(fill("{ten} — {loi}", { loi: "{shop} chào", shop: "Mây" })).toBe("{ten} — Mây chào")
  })

  it("giờ đăng nháp: giờ đã qua đẩy sang hôm sau; Chủ nhật tới", () => {
    expect(draftTime(0, "19:30", NOW).getDate()).toBe(3)
    const sun = draftTime(-1, "09:00", NOW)
    expect(sun.getDay()).toBe(0)
    expect(sun.getDate()).toBe(6)
    expect(draftTime(-8, "09:00", NOW).getDate()).toBe(13)
  })
})

const STEPS: FlowStep[] = [
  { id: "s1", text: "Chào {ten}", buttons: [{ title: "Đặt", next: "s2" }, { title: "Gặp NV", next: "s4" }] },
  { id: "s2", text: "Xin SĐT", ask: "phone" },
  { id: "s3", text: "Cảm ơn", wait_minutes: 90, next: null },
  { id: "s4", text: "NV trả lời ngay", next: null },
]

describe("Chạy thử kịch bản trên trình duyệt", () => {
  it("next ghi rõ thắng, không có thì bước kế, null kết thúc", () => {
    expect(nextAfter(STEPS, STEPS[1])).toBe("s3")
    expect(nextAfter(STEPS, STEPS[2])).toBeNull()
  })

  it("dừng ở nút, khách chọn rẽ nhánh, hỏi SĐT có nút điền nhanh, chờ hiện dòng «sau…»", () => {
    const a = runFrom(STEPS, "s1")
    expect(a.lines.at(-1)).toMatchObject({ kind: "page", text: "Chào Lan", buttons: ["Đặt", "Gặp NV"] })
    expect(a.waiting.kind).toBe("buttons")
    const b = answer(STEPS, a.waiting, 0)
    expect(b).toMatchObject({ line: { kind: "user", text: "Đặt" }, next: "s2" })
    const c = runFrom(STEPS, b!.next)
    expect(c.waiting).toMatchObject({ kind: "ask", ask: "phone" })
    const d = answer(STEPS, c.waiting, 0)
    const e = runFrom(STEPS, d!.next)
    expect(e.lines[0]).toMatchObject({ kind: "note", text: "1 giờ 30 phút sau…" })
    expect(e.waiting.kind).toBe("end")
    expect(answer(STEPS, a.waiting, 5)).toBeNull()
  })

  it("hai nút cùng chữ rẽ đúng nhánh theo vị trí; bước có chờ đếm lại số tin gửi liên tiếp", () => {
    const dup: FlowStep[] = [{ id: "a", text: "x", buttons: [{ title: "Có", next: "b" }, { title: "Có", next: "c" }] }, { id: "b", text: "B", next: null }, { id: "c", text: "C", next: null }]
    expect(answer(dup, runFrom(dup, "a").waiting, 1)?.next).toBe("c")
    const long: FlowStep[] = Array.from({ length: 14 }, (_x, i) => ({ id: `s${i}`, text: `${i}`, ...(i === 8 ? { wait_minutes: 5 } : {}) }))
    expect(runFrom(long, "s0").waiting).toMatchObject({ kind: "end", reason: expect.stringMatching(/Hết kịch bản/) })
  })

  it("vòng tự gửi bị chặn khi kiểm; chạy thử không lặp mãi", () => {
    const loop: FlowStep[] = [{ id: "a", text: "1", next: "b" }, { id: "b", text: "2", next: "a" }]
    expect(checkSteps(loop)).toMatch(/vòng/)
    expect(runFrom(loop, "a").waiting).toMatchObject({ kind: "end" })
    expect(checkSteps([{ id: "a", text: "x", buttons: [{ title: "123456789012345678901", next: null }] }])).toMatch(/20 ký tự/)
    expect(checkSteps([{ id: "a", text: "x", next: "zz" }])).toMatch(/không còn/)
    expect(checkSteps(STEPS)).toBeNull()
  })

  it("xem tĩnh đi đường ngắn nhất tới bước được chọn, kèm lựa chọn của khách", () => {
    const lines = previewPath(STEPS, "s4")
    expect(lines.map((l) => ("text" in l ? l.text : ""))).toEqual(["Chào Lan", "Gặp NV", "NV trả lời ngay"])
    const def = previewPath(STEPS)
    expect(def.map((l) => l.id)).toEqual(["s1", "u-s1", "s2", "u-s2", "w-s3", "s3"])
    expect(previewPath([...STEPS, { id: "s5", text: "lạc" }], "s5").some((l) => l.id === "unreachable")).toBe(true)
  })
})
