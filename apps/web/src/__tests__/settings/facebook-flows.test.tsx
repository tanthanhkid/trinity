import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

/** Tự động › Kịch bản nhắn tin: các bước | điện thoại, chạy thử trong khung (không gửi gì), lượt chạy, tạo mới. */
const mockGet = vi.fn()
const mockPost = vi.fn()
const mockPatch = vi.fn()
vi.mock("@/lib/api-client", () => ({
  default: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a), patch: (...a: unknown[]) => mockPatch(...a), delete: vi.fn() },
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }))

import { toast } from "sonner"
import { FacebookFlows, flowProblem, newStepId } from "@/app/(dashboard)/settings/_components/integrations/facebook-flows"

const PAGE = { id: 1, page_id: "111", name: "Trinity Software", is_active: true } as never
const FLOW = {
  id: 7, name: "Hỏi học phí", page_id: "111", page_name: "Trinity Software", trigger: "keyword", keywords: ["học phí", "giá"], chat_link_id: null, chat_link_name: null,
  steps: [
    { id: "s1", text: "Chào {ten}!" },
    { id: "s2", text: "Bạn quan tâm khoá nào?", buttons: [{ title: "Trẻ em", next: "s3" }, { title: "Người lớn", next: null }] },
    { id: "s3", text: "Cho mình xin SĐT nhé", ask: "phone", wait_minutes: 5 },
  ],
  is_active: false, starts: 12, completes: 8, running: 2, updated_at: "2026-10-14T01:00:00.000Z",
}
const RUNS = [{ id: 1, flow_id: 7, conversation_id: 3, customer_name: "Lan", contact_id: 9, step_id: "s2", status: "waiting_button", due_at: null, note: null, started_at: "2026-10-14T02:00:00.000Z", updated_at: "2026-10-14T02:00:00.000Z" }]

function renderIt(flows: unknown[], highlight?: number, onSwitchPage = vi.fn()) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === "/facebook/flows") return { data: { data: flows } }
    if (url.endsWith("/runs")) return { data: { data: RUNS } }
    return { data: { data: [] } }
  })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><FacebookFlows page={PAGE} pages={[PAGE, { id: 2, page_id: "222", name: "B" } as never]} highlight={highlight} onSwitchPage={onSwitchPage} /></QueryClientProvider>)
}

describe("FacebookFlows", () => {
  beforeEach(() => { vi.clearAllMocks() })

  it("hàm thuần: mã bước mới không trùng; kiểm thiếu tên/từ khoá/nội dung/chữ nút", () => {
    expect(newStepId([{ id: "s1", text: "a" }, { id: "s3", text: "b" }])).toBe("s4")
    expect(newStepId([{ id: "s2", text: "a" }])).toBe("s3")
    expect(flowProblem("", "keyword", ["a"], "", [{ id: "s1", text: "x" }])).toMatch(/tên/)
    expect(flowProblem("A", "keyword", [], "", [{ id: "s1", text: "x" }])).toMatch(/từ khoá/)
    expect(flowProblem("A", "chat_link", [], "", [{ id: "s1", text: "x" }])).toMatch(/link/)
    expect(flowProblem("A", "first_message", [], "", [{ id: "s1", text: " " }])).toMatch(/Bước 1/)
    expect(flowProblem("A", "first_message", [], "", [{ id: "s1", text: "x", buttons: [{ title: "", next: null }] }])).toMatch(/nút/)
    expect(flowProblem("A", "first_message", [], "", [{ id: "s1", text: "x" }])).toBeNull()
  })

  it("tiêu đề, số lượt; kịch bản được trỏ tới mở sẵn lượt chạy; danh sách bước đọc như hội thoại", async () => {
    renderIt([FLOW], 7)
    expect(await screen.findByRole("heading", { name: "Hỏi học phí" })).toBeInTheDocument()
    const ed = screen.getByTestId("flow-editor")
    expect(ed.textContent).toContain("12 lượt chạy · 8 đi hết · 2 đang dở")
    expect(screen.getAllByTestId("flow-step-row")).toHaveLength(3)
    expect(ed.textContent).toContain("Gửi tin và 2 nút cho khách chọn")
    expect(ed.textContent).toContain("Nút «Người lớn» → kết thúc")
    expect(ed.textContent).toContain("Chờ 5 phút rồi hỏi số điện thoại")
    expect(await screen.findByTestId("flow-runs")).toHaveTextContent("Lan")
    expect(screen.getByTestId("flow-runs")).toHaveTextContent("Chờ khách bấm nút")
  })

  it("kịch bản được trỏ tới thuộc Fanpage khác ⇒ đổi Fanpage đang làm việc", async () => {
    const sw = vi.fn()
    renderIt([{ ...FLOW, page_id: "222" }], 7, sw)
    await waitFor(() => expect(sw).toHaveBeenCalledWith("222"))
  })

  it("kịch bản của Fanpage đã gỡ: chỉ đọc, vẫn tắt / xoá được", async () => {
    renderIt([FLOW, { ...FLOW, id: 8, name: "Kịch bản Page gỡ", page_id: "999", page_name: null }])
    const ro = await screen.findByTestId("flows-readonly")
    expect(ro.textContent).toContain("Kịch bản Page gỡ")
    expect(ro.textContent).toContain("Fanpage đã gỡ")
    mockPatch.mockResolvedValue({ data: {} })
    fireEvent.click(screen.getByRole("switch", { name: "Bật kịch bản Kịch bản Page gỡ" }))
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/facebook/flows/8", { is_active: true }))
  })

  it("Fanpage đang chọn đang tắt ⇒ khoá tạo mới, có lời giải thích + link Kết nối", async () => {
    mockGet.mockImplementation(async () => ({ data: { data: [] } }))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const off = { ...(PAGE as object), is_active: false } as never
    render(<QueryClientProvider client={qc}><FacebookFlows page={off} pages={[off]} /></QueryClientProvider>)
    expect(await screen.findByTestId("page-lock")).toHaveTextContent("đang tắt hoặc đã ngắt kết nối")
    expect(screen.getByRole("button", { name: "Tự tạo từ đầu" })).toBeDisabled()
  })

  it("bật kịch bản gửi PATCH is_active", async () => {
    renderIt([FLOW])
    mockPatch.mockResolvedValue({ data: { ...FLOW, is_active: true } })
    fireEvent.click(await screen.findByRole("switch", { name: "Bật kịch bản Hỏi học phí" }))
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/facebook/flows/7", { is_active: true }))
  })

  it("bấm bước ⇒ khung điện thoại tô sáng đúng tin, thay {ten}; «Sửa» mở ngăn sửa thay điện thoại", async () => {
    renderIt([FLOW])
    await screen.findByTestId("flow-editor")
    fireEvent.click(screen.getAllByTestId("flow-step-row")[2].querySelector("button[aria-pressed]") as HTMLElement)
    const phone = screen.getByLabelText(/Xem trước: khách thấy gì/)
    expect(phone.textContent).toContain("Chào Lan!")
    expect(phone.textContent).toContain("Trẻ em")
    expect(phone.textContent).toContain("5 phút sau…")
    expect(phone.querySelector(".is-hl")?.textContent).toBe("Cho mình xin SĐT nhé")
    fireEvent.click(screen.getByRole("button", { name: "Sửa bước 2" }))
    expect(screen.getByTestId("step-panel")).toBeInTheDocument()
    expect(screen.getByLabelText("Nội dung tin")).toHaveValue("Bạn quan tâm khoá nào?")
  })

  it("chạy thử từ đầu: phát trong khung, bấm nút rẽ nhánh — không gọi máy chủ", async () => {
    renderIt([FLOW])
    await screen.findByTestId("flow-editor")
    mockPost.mockClear()
    // Giảm chuyển động ⇒ phát không chờ «đang soạn…».
    const mm = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList)
    fireEvent.click(screen.getByRole("button", { name: /Chạy thử từ đầu/ }))
    const phone = () => screen.getByLabelText(/Xem trước: khách thấy gì/)
    await waitFor(() => expect(phone().textContent).toContain("Bạn quan tâm khoá nào?"))
    fireEvent.click(screen.getByRole("button", { name: "Trẻ em" }))
    await waitFor(() => expect(phone().textContent).toContain("Cho mình xin SĐT nhé"))
    fireEvent.click(screen.getByRole("button", { name: "0909 123 456" }))
    await waitFor(() => expect(phone().textContent).toContain("Hết kịch bản"))
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockPatch).not.toHaveBeenCalled()
    mm.mockRestore()
  })

  it("bản trên máy chủ đổi khi bản nháp đang sạch ⇒ nạp bản mới", async () => {
    let flow = FLOW
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/flows") return { data: { data: [flow] } }
      return { data: { data: [] } }
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><FacebookFlows page={PAGE} pages={[PAGE]} /></QueryClientProvider>)
    await screen.findByTestId("flow-editor")
    flow = { ...FLOW, steps: [{ id: "s1", text: "Chào mới từ trợ lý" }, ...FLOW.steps.slice(1)] }
    await qc.invalidateQueries()
    await waitFor(() => expect(screen.getAllByTestId("flow-step-row")[0].textContent).toContain("Chào mới từ trợ lý"))
    expect(screen.queryByText(/vừa được sửa ở nơi khác/)).toBeNull()
  })

  it("lưu bước mới khi có khách đang dở ⇒ hỏi lại trước khi gửi", async () => {
    renderIt([FLOW])
    await screen.findByTestId("flow-editor")
    fireEvent.click(screen.getByRole("button", { name: "Sửa bước 1" }))
    fireEvent.change(screen.getByLabelText("Nội dung tin"), { target: { value: "Chào {ten} nha" } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu thay đổi" }))
    expect(await screen.findByText(/2 khách đang ở giữa kịch bản sẽ dừng lại/)).toBeInTheDocument()
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it("trống ⇒ 3 mẫu phổ biến; tự tạo: thiếu từ khoá thì báo lỗi; đủ thì gửi đúng thân (Fanpage đang chọn, bước thêm có mã s2)", async () => {
    renderIt([])
    expect(await screen.findByText("Chưa có kịch bản nhắn tin nào")).toBeInTheDocument()
    expect(screen.getAllByTestId("mau-card")).toHaveLength(3)
    fireEvent.click(screen.getByRole("button", { name: "Tự tạo từ đầu" }))
    fireEvent.change(screen.getByLabelText("Tên kịch bản"), { target: { value: "Chào khách" } })
    fireEvent.change(screen.getByLabelText("Nội dung tin"), { target: { value: "Xin chào {ten}" } })
    fireEvent.click(screen.getByRole("button", { name: /^Tạo kịch bản$/ }))
    expect(toast.error).toHaveBeenCalledWith("Nhập ít nhất một từ khoá")
    fireEvent.change(screen.getByLabelText(/Từ khoá/), { target: { value: "giá, học phí" } })
    mockPost.mockResolvedValue({ data: FLOW })
    fireEvent.click(screen.getByRole("button", { name: /^Tạo kịch bản$/ }))
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith("/facebook/flows", {
        name: "Chào khách",
        page_id: "111",
        trigger: "keyword",
        keywords: ["giá", "học phí"],
        chat_link_id: null,
        steps: [{ id: "s1", text: "Xin chào {ten}" }],
      }),
    )
  })
})
