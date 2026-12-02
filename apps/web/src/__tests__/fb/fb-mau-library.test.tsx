import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

/** Tự động › Thư viện mẫu: lọc theo loại/mục tiêu, xem trước, «Dùng mẫu này» tạo thật ở chế độ thử + Hoàn tác xoá. */
const mockPost = vi.fn()
const mockDelete = vi.fn()
const push = vi.fn()
let search = new URLSearchParams()
vi.mock("@/lib/api-client", () => ({
  default: { get: vi.fn(async () => ({ data: { data: [] } })), post: (...a: unknown[]) => mockPost(...a), patch: vi.fn(), delete: (...a: unknown[]) => mockDelete(...a) },
}))
vi.mock("next/navigation", () => ({ useSearchParams: () => search, useRouter: () => ({ push }), usePathname: () => "/marketing/tu-dong/mau" }))
vi.mock("@/hooks/use-current-fanpage", () => ({ useCurrentFanpage: () => ({ current: { id: 1, page_id: "111", name: "Tiệm Test", is_active: true }, pages: [], setCurrent: vi.fn() }) }))
vi.mock("@/hooks/use-org-features", () => ({ useOrgFeatures: () => ({ features: {} }) }))
vi.mock("@/lib/rbac", () => ({ usePermissions: () => ({ can: () => true }) }))
const undo = vi.fn()
vi.mock("@/components/ui/undo-toast", () => ({ showUndoToast: (_m: unknown, o: { onUndo: () => void }) => undo.mockImplementation(o.onUndo) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { MauLibrary } from "@/components/fb/mau/mau-library"

function renderIt(q: string) {
  search = new URLSearchParams(q)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MauLibrary /></QueryClientProvider>)
}

beforeEach(() => { vi.clearAllMocks() })

describe("Thư viện mẫu", () => {
  it("?loai=bl chỉ hiện mẫu bình luận; chip mục tiêu lọc tiếp", () => {
    renderIt("loai=bl")
    expect(screen.getAllByTestId("mau-card")).toHaveLength(4)
    fireEvent.click(screen.getByRole("button", { name: "Minigame tăng tương tác" }))
    expect(screen.getAllByTestId("mau-card")).toHaveLength(1)
  })

  it("xem trước đổi theo ô điền và ngành; «Dùng mẫu này» tạo luật ở chạy thử cho Fanpage đang chọn, Hoàn tác xoá", async () => {
    renderIt("mau=gia-bl")
    const phone = screen.getByLabelText(/Xem trước: khách thấy gì/)
    expect(phone.textContent).toContain("bánh khúc cây")
    fireEvent.click(screen.getByRole("radio", { name: "Spa" }))
    expect(phone.textContent).toContain("gội dưỡng sinh")
    fireEvent.change(screen.getByLabelText("Bảng giá gửi khách"), { target: { value: "gói A 100.000 ₫" } })
    expect(phone.textContent).toContain("Chào Lan, gói A 100.000 ₫")
    mockPost.mockResolvedValueOnce({ data: { id: 42, name: "Hỏi giá → nhắn riêng bảng giá" } })
    fireEvent.click(screen.getByRole("button", { name: "Dùng mẫu này" }))
    await waitFor(() => expect(push).toHaveBeenCalledWith("/marketing/tu-dong/binh-luan?luat=42"))
    expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules", expect.objectContaining({ page_id: "111", mode: "test", private_reply: "Chào {ten}, gói A 100.000 ₫. Trả lời tin này để đặt nhé!" }))
    undo()
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("/facebook/comment-rules/42"))
  })

  it("mẫu kịch bản tạo ở trạng thái tắt cho Fanpage đang chọn", async () => {
    renderIt("mau=chao")
    mockPost.mockResolvedValueOnce({ data: { id: 9, name: "Chào khách mới" } })
    fireEvent.click(screen.getByRole("button", { name: "Dùng mẫu này" }))
    await waitFor(() => expect(push).toHaveBeenCalledWith("/marketing/tu-dong/kich-ban?kich-ban=9"))
    expect(mockPost).toHaveBeenCalledWith("/facebook/flows", expect.objectContaining({ trigger: "first_message", is_active: false, page_id: "111" }))
  })

  it("mẫu lịch đăng: 3 bài nháp, không gọi đăng", async () => {
    renderIt("mau=lich-deu")
    mockPost.mockImplementation(async () => ({ data: { data: { id: Math.random() } } }))
    fireEvent.click(screen.getByRole("button", { name: "Dùng mẫu này" }))
    await waitFor(() => expect(push).toHaveBeenCalledWith("/marketing/noi-dung/nhap"))
    expect(mockPost).toHaveBeenCalledTimes(3)
    for (const c of mockPost.mock.calls) expect(c[0]).toBe("/social/drafts")
  })
})
