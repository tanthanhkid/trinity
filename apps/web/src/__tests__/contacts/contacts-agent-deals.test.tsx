import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { contactsAgent } from "@/app/(dashboard)/contacts/_components/contacts-agent"
import { ContactDealsCard } from "@/app/(dashboard)/contacts/[id]/_components/contact-deals-card"

describe("Agent Khách hàng", () => {
  it("«Làm ngay» chỉ gồm thao tác người xem làm được", () => {
    const full = contactsAgent({ hot: true, broadcast: true, create: true, onExport: () => {} })
    expect(full.actions.map((a) => a.label)).toEqual(["Lọc khách nóng", "Gửi tin cho khách vừa nhắn", "Xuất danh sách ra Excel", "Thêm khách"])
    expect(full.actions[0].href).toBe("/contacts?lead_label=hot")
    expect(contactsAgent({ hot: false, broadcast: false, create: false }).actions).toEqual([])
    expect(full.name).toBe("Khách hàng")
  })
})

describe("Hồ sơ khách — khối Đơn hàng", () => {
  it("liệt kê đơn kèm trạng thái; không có đơn thì không hiện khối", () => {
    const { container, rerender } = render(<ContactDealsCard deals={[]} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<ContactDealsCard deals={[{ id: 1, title: "Bánh kem size 20", status: "won", created_at: "2026-12-01T02:00:00Z" }, { id: 2, title: "Hỏi giá", status: "open", created_at: "2026-11-30T02:00:00Z" }]} />)
    expect(screen.getByText("Bánh kem size 20")).toBeInTheDocument()
    expect(screen.getByText("Đã chốt")).toBeInTheDocument()
    expect(screen.getByText(/1 đã chốt · 2 đơn/)).toBeInTheDocument()
  })
})

import { reportsAgent } from "@/app/(dashboard)/reports/_components/reports-agent"
describe("Agent Báo cáo", () => {
  it("«Làm ngay» chỉ mở bảng người xem thấy", () => {
    const opened: string[] = []
    const def = reportsAgent(["customers", "custom"], (t) => opened.push(t))
    expect(def.actions.map((a) => a.label)).toEqual(["Xem báo cáo khách hàng", "Tạo báo cáo tuỳ chỉnh"])
    def.actions[1].onClick?.()
    expect(opened).toEqual(["custom"])
  })
})
