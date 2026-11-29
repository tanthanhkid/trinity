import { describe, expect, it, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

const perms = vi.hoisted(() => ({ catalog: true }))
const mutateAsync = vi.hoisted(() => vi.fn())
vi.mock("@/lib/rbac", () => ({ usePermissions: () => ({ can: () => perms.catalog }) }))
vi.mock("@/hooks/use-settings-options", () => ({
  useCreateSettingOption: () => ({ mutateAsync, isPending: false }),
  slugifyValue: (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""),
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

class RO { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", RO)
Element.prototype.scrollIntoView = vi.fn()

import { SourcePicker } from "@/components/source-picker"

const OPTIONS = [{ id: 1, label: "Zalo" }, { id: 2, label: "Giới thiệu" }]

function open(onChange = vi.fn()) {
  render(<SourcePicker value="" onChange={onChange} options={OPTIONS} />)
  fireEvent.click(screen.getByRole("button"))
  return onChange
}

describe("SourcePicker", () => {
  beforeEach(() => { mutateAsync.mockReset(); perms.catalog = true })

  it("chọn nguồn có sẵn", () => {
    const onChange = open()
    fireEvent.click(screen.getByText("Giới thiệu"))
    expect(onChange).toHaveBeenCalledWith("2")
  })

  it("Quản trị gõ tên mới ⇒ có dòng «Tạo nguồn», tạo xong chọn luôn nguồn mới (mã sinh từ tên, bỏ dấu)", async () => {
    mutateAsync.mockResolvedValue({ id: 9, label: "Đối tác Đà Nẵng" })
    const onChange = open()
    fireEvent.change(screen.getByPlaceholderText(/gõ tên nguồn mới/), { target: { value: "Đối tác Đà Nẵng" } })
    fireEvent.click(await screen.findByText(/Tạo nguồn/))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("9"))
    expect(mutateAsync).toHaveBeenCalledWith({ group_key: "contact_source", value: "doi_tac_da_nang", label: "Đối tác Đà Nẵng" })
  })

  it("gõ đúng tên nguồn đã có (không phân biệt hoa thường/dấu) ⇒ không đề nghị tạo trùng", () => {
    open()
    fireEvent.change(screen.getByPlaceholderText(/gõ tên nguồn mới/), { target: { value: "gioi thieu" } })
    expect(screen.queryByText(/Tạo nguồn/)).toBeNull()
  })

  it("không có quyền cấu hình danh mục ⇒ không có dòng tạo, chỉ chọn nguồn có sẵn", () => {
    perms.catalog = false
    open()
    fireEvent.change(screen.getByPlaceholderText("Tìm nguồn…"), { target: { value: "Nguồn lạ" } })
    expect(screen.queryByText(/Tạo nguồn/)).toBeNull()
    expect(screen.getByText(/Nhờ quản trị viên thêm nguồn mới/)).toBeInTheDocument()
  })
})
