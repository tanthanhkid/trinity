import { beforeEach, describe, expect, it, vi } from "vitest"
// Máy chủ bật AI agent (INTEGRATIONS_MCP_ENABLED) — giữ nguyên các ca có thẻ/nút AI.
vi.mock("@/hooks/use-ai-agent", () => ({ useAiAgentEnabled: () => true }))
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

/** Tự động › Bình luận → nhắn riêng: luật của Fanpage đang chọn, ngăn sửa có «Khách sẽ thấy», chạy thử (không gửi gì), bình luận gần đây. */
const mockGet = vi.fn()
const mockPost = vi.fn()
const mockPatch = vi.fn()
vi.mock("@/lib/api-client", () => ({
  default: {
    get: (...a: unknown[]) => mockGet(...a),
    post: (...a: unknown[]) => mockPost(...a),
    patch: (...a: unknown[]) => mockPatch(...a),
    delete: vi.fn(),
  },
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }))

import { FacebookComments } from "@/app/(dashboard)/settings/_components/integrations/facebook-comments"

const PAGE = { id: 1, page_id: "111", name: "Phần mềm Trinity", is_active: true } as never
const PAGE_OBJ = { id: 1, page_id: "111222", name: "Phần mềm Trinity" }
const RULE = {
  id: 3, name: "Gửi bảng giá", page_id: "111", post_id: null, keywords: ["giá"], exclude_keywords: [], public_replies: ["Đã nhắn {ten}"],
  private_reply: "Chào {ten}, bảng giá đây", hide_if_phone: true, once_per_user: true, mode: "test", is_active: true, position: 0,
}
const COMMENT = {
  id: "9", page_id: "111", page_name: "Phần mềm Trinity", post_id: "111_5", post_url: "https://www.facebook.com/111_5", from_name: "Lan", message: "Giá sao ạ",
  commented_at: "2026-10-13T14:00:00.000Z", contact_id: 50, phone: null, rule_name: "Gửi bảng giá", status: "done", note: null, hidden: false,
  actions: { public_reply: { text: "Đã nhắn Lan", id: "r1" }, private_reply: { text: "Chào Lan, bảng giá đây", error: "Không nhắn riêng được: ứng dụng Facebook chưa có quyền" } },
}

function setup(enabled = true, rules: unknown[] = [RULE]) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === "/facebook/comment-rules") return { data: { data: rules } }
    if (url === "/facebook/comments") return { data: { data: [COMMENT, { ...COMMENT, id: "10", page_id: "999", message: "Bình luận Page khác" }] } }
    throw new Error(url)
  })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><FacebookComments page={PAGE} pages={[PAGE]} enabled={enabled} /></QueryClientProvider>)
}

/** «Thêm luật» ⇒ menu ⇒ «Tự tạo từ đầu». */
async function openNew() {
  fireEvent.click(await screen.findByRole("button", { name: /Thêm luật/ }))
  fireEvent.click(await screen.findByRole("menuitem", { name: /Tự tạo từ đầu/ }))
  await screen.findByRole("region", { name: "Luật mới" })
}

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); mockPatch.mockReset() })

describe("FacebookComments", () => {
  it("hiện luật của Fanpage đang chọn (chạy thử) và bình luận đã xử lý của Fanpage này, lỗi từng việc ghi rõ", async () => {
    setup(true, [RULE, { ...RULE, id: 4, name: "Luật Page khác", page_id: "999" }, { ...RULE, id: 5, name: "Luật cũ mọi Page", page_id: null, mode: "live" }])
    expect((await screen.findAllByText("Gửi bảng giá")).length).toBeGreaterThan(0)
    expect(screen.getByText(/Mọi bài · Đang chạy thử/)).toBeTruthy()
    expect(screen.getByText(/Đang chạy · mọi Fanpage/)).toBeTruthy()
    // Luật của Fanpage không còn nối: chỉ đọc, vẫn tắt / xoá được.
    expect(screen.getByTestId("rules-readonly").textContent).toContain("Luật Page khác")
    expect(screen.getByRole("switch", { name: "Bật/tắt luật Luật Page khác" })).toBeTruthy()
    expect(await screen.findByText("Giá sao ạ")).toBeTruthy()
    expect(screen.queryByText("Bình luận Page khác")).toBeNull()
    expect(screen.getByText(/Đã trả lời công khai: “Đã nhắn Lan”/)).toBeTruthy()
    expect(screen.getByText(/Chưa nhắn riêng qua Messenger.*chưa có quyền/)).toBeTruthy()
  })

  it("«Khách sẽ thấy» đổi theo chữ đang gõ, {ten} thành tên mẫu", async () => {
    setup()
    await screen.findByTestId("rule-editor")
    const pv = screen.getByTestId("comment-preview")
    expect(pv.textContent).toContain("Đã nhắn Lan")
    expect(pv.textContent).toContain("Chào Lan, bảng giá đây")
    fireEvent.change(screen.getByLabelText(/Nhắn riêng qua Messenger/), { target: { value: "Gửi {ten} giá mới" } })
    expect(pv.textContent).toContain("Gửi Lan giá mới")
  })

  it("chạy thử: gọi máy chủ chạy thử với Fanpage đang chọn, hiện việc sẽ làm", async () => {
    setup()
    mockPost.mockResolvedValueOnce({ data: { matched_rule: { id: 3, name: "Gửi bảng giá", mode: "test" }, phone_found: null, actions: { private_reply: { text: "Chào Lan, bảng giá đây" } } } })
    fireEvent.change(screen.getByLabelText("Bình luận mẫu"), { target: { value: "giá?" } })
    fireEvent.click(screen.getByRole("button", { name: "Thử" }))
    await waitFor(() => expect(screen.getByTestId("dry-run-result").textContent).toMatch(/Sẽ nhắn riêng/))
    expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules/dry-run", expect.objectContaining({ message: "giá?", page_id: "111" }))
  })

  it("chưa có quyền bình luận ⇒ nhắc, vẫn soạn luật được", async () => {
    setup(false)
    expect(screen.getByText(/chưa được cấp quyền đọc và trả lời bình luận/)).toBeTruthy()
    expect(await screen.findByRole("button", { name: /Thêm luật/ })).toBeTruthy()
  })

  it("chưa có luật ⇒ 3 mẫu phổ biến + tự tạo từ đầu", async () => {
    setup(true, [])
    expect(await screen.findByText("Chưa có luật bình luận nào")).toBeTruthy()
    expect(screen.getAllByTestId("mau-card")).toHaveLength(3)
    fireEvent.click(screen.getByRole("button", { name: "Tự tạo từ đầu" }))
    expect(await screen.findByRole("region", { name: "Luật mới" })).toBeTruthy()
  })

  it("luật mới gắn Fanpage đang chọn (không có ô chọn Fanpage); một bài: dán link; lỗi máy chủ hiện ngay trong ngăn sửa", async () => {
    setup()
    await openNew()
    expect(screen.queryByRole("combobox", { name: /Áp cho Fanpage/ })).toBeNull()
    fireEvent.change(screen.getByLabelText(/Tên luật/), { target: { value: "Ảnh bìa" } })
    fireEvent.click(screen.getByRole("radio", { name: "Một bài" }))
    fireEvent.change(screen.getByLabelText(/Chỉ bài này/), { target: { value: "https://www.facebook.com/photo/?fbid=122112283401318324" } })
    fireEvent.change(screen.getByLabelText(/Nhắn riêng qua Messenger/), { target: { value: "Chào {ten}" } })
    mockPost.mockRejectedValueOnce(Object.assign(new Error("400"), { response: { status: 400, data: { message: "Không đọc được bài từ link này" } } }))
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules", expect.objectContaining({ page_id: "111", post_id: "https://www.facebook.com/photo/?fbid=122112283401318324", mode: "test" })))
    expect((await screen.findByTestId("rule-form-error")).textContent).toMatch(/Không đọc được bài/)
  })

  it("link bài của Fanpage chưa nối ⇒ báo lỗi, không gửi; bài của Fanpage khác ⇒ bảo đổi ở thanh bên", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/comment-rules") return { data: { data: [] } }
      if (url === "/facebook/comments") return { data: { data: [] } }
      throw new Error(url)
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><FacebookComments page={PAGE} pages={[PAGE, { id: 2, page_id: "2222222", name: "B" } as never]} enabled /></QueryClientProvider>)
    fireEvent.click(await screen.findByRole("button", { name: "Tự tạo từ đầu" }))
    fireEvent.change(await screen.findByLabelText(/Tên luật/), { target: { value: "Sai page" } })
    fireEvent.click(screen.getByRole("radio", { name: "Một bài" }))
    fireEvent.change(screen.getByLabelText(/Chỉ bài này/), { target: { value: "https://www.facebook.com/999999_123456" } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    expect((await screen.findByTestId("rule-form-error")).textContent).toMatch(/chưa nối/)
    fireEvent.change(screen.getByLabelText(/Chỉ bài này/), { target: { value: "https://www.facebook.com/2222222_123456" } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    await waitFor(() => expect(screen.getByTestId("rule-form-error").textContent).toMatch(/thanh bên/))
    expect(mockPost).not.toHaveBeenCalled()
  })

  it("sửa luật cũ «Mọi Fanpage» giữ nguyên phạm vi", async () => {
    setup(true, [{ ...RULE, page_id: null }])
    await screen.findByTestId("rule-editor")
    expect(screen.getByText(/áp cho mọi Fanpage \(tạo trước đây\)/)).toBeTruthy()
    mockPatch.mockResolvedValueOnce({ data: { ...RULE, page_id: null } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/facebook/comment-rules/3", expect.objectContaining({ page_id: null, post_id: null })))
  })

  it("công tắc Bật luật đổi ngay trên máy chủ (không chờ Lưu luật)", async () => {
    setup()
    mockPatch.mockResolvedValueOnce({ data: { ...RULE, is_active: false } })
    fireEvent.click(await screen.findByRole("switch", { name: "Bật luật" }))
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/facebook/comment-rules/3", { is_active: false }))
  })

  it("bản trên máy chủ đổi khi ngăn sửa đang sạch ⇒ nạp bản mới; đang sửa dở ⇒ báo, không ghi đè", async () => {
    let rule = RULE
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/comment-rules") return { data: { data: [rule] } }
      if (url === "/facebook/comments") return { data: { data: [] } }
      throw new Error(url)
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><FacebookComments page={PAGE} pages={[PAGE]} enabled /></QueryClientProvider>)
    await screen.findByTestId("rule-editor")
    rule = { ...RULE, private_reply: "Bản mới từ trợ lý" }
    await qc.invalidateQueries()
    await waitFor(() => expect(screen.getByLabelText(/Nhắn riêng qua Messenger/)).toHaveValue("Bản mới từ trợ lý"))
    fireEvent.change(screen.getByLabelText(/Tên luật/), { target: { value: "Đang sửa dở" } })
    rule = { ...rule, private_reply: "Bản mới hơn nữa" }
    await qc.invalidateQueries()
    expect(await screen.findByText(/vừa được sửa ở nơi khác/)).toBeTruthy()
    expect(screen.getByLabelText(/Tên luật/)).toHaveValue("Đang sửa dở")
  })

  it("?luat= giữ luật được trỏ tới khi Fanpage tải xong sau", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/comment-rules") return { data: { data: [RULE, { ...RULE, id: 8, name: "Luật vừa tạo" }] } }
      if (url === "/facebook/comments") return { data: { data: [] } }
      throw new Error(url)
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (page: unknown) => <QueryClientProvider client={qc}><FacebookComments page={page as never} pages={[PAGE]} enabled selected={8} /></QueryClientProvider>
    const { rerender } = render(ui(null))
    rerender(ui(PAGE))
    expect(await screen.findByRole("region", { name: "Sửa luật Luật vừa tạo" })).toBeTruthy()
  })

  it("?luat= của Fanpage khác ⇒ đổi Fanpage đang làm việc", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/comment-rules") return { data: { data: [RULE, { ...RULE, id: 8, page_id: "2222222" }] } }
      if (url === "/facebook/comments") return { data: { data: [] } }
      throw new Error(url)
    })
    const sw = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><FacebookComments page={PAGE} pages={[PAGE, { id: 2, page_id: "2222222", name: "B" } as never]} enabled selected={8} onSwitchPage={sw} /></QueryClientProvider>)
    await waitFor(() => expect(sw).toHaveBeenCalledWith("2222222"))
  })

  it("explicitPageRef đọc id Page từ mọi dạng link", async () => {
    const { explicitPageRef } = await import("@/app/(dashboard)/settings/_components/integrations/facebook-comments")
    expect(explicitPageRef("https://www.facebook.com/1090368650834107_122112283401318324")).toEqual({ kind: "pair", id: "1090368650834107" })
    expect(explicitPageRef("https://www.facebook.com/permalink.php?story_fbid=123456&id=999999")).toEqual({ kind: "id", id: "999999" })
    expect(explicitPageRef("https://www.facebook.com/999999/posts/123456")).toEqual({ kind: "path", id: "999999" })
    expect(explicitPageRef("https://www.facebook.com/photo/?fbid=122112283401318324")).toBeNull()
  })

  it("không có thuật ngữ kỹ thuật", async () => {
    const { container } = setup()
    await screen.findByText("Giá sao ạ")
    expect(container.textContent).not.toMatch(/webhook|API|token|MCP|PSID/i)
  })

  it("trả lời tay: chọn nhắn riêng, gửi đúng API; lọc chưa trả lời gọi máy chủ với unanswered=1", async () => {
    setup()
    mockPost.mockResolvedValueOnce({ data: { id: "9", answered: true } })
    await screen.findByText("Giá sao ạ")
    fireEvent.click(screen.getByTestId("comment-reply-open"))
    fireEvent.click(screen.getByRole("button", { name: "Nhắn riêng (Messenger)" }))
    fireEvent.change(screen.getByLabelText("Nội dung trả lời"), { target: { value: "Em gửi bảng giá ạ" } })
    fireEvent.click(screen.getByTestId("comment-reply-send"))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/comments/9/reply", { text: "Em gửi bảng giá ạ", mode: "private" }))
    fireEvent.click(screen.getByTestId("comments-unanswered"))
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith("/facebook/comments", { params: { limit: 30, unanswered: 1 } }))
  })

  describe("tìm bài ngay trên Fanpage", () => {
    const POSTS = {
      data: [
        { id: "111222_700001", message: "Khuyến mãi Tết\n  đồng giá 99k", created_time: "2026-11-01T03:00:00Z", permalink_url: "https://www.facebook.com/111/posts/7", picture_url: "https://img.example/7.jpg" },
        { id: "111222_700002", message: "", created_time: null, permalink_url: null, picture_url: null },
        { id: "111222_700009", message: "Tuyển dụng", created_time: "2026-10-01T03:00:00Z", permalink_url: null, picture_url: null },
      ],
      scanned: 100, has_more: true,
    }
    const routes = (posts: unknown = POSTS) => mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/comment-rules") return { data: { data: [] } }
      if (url === "/facebook/comments") return { data: { data: [] } }
      if (url === "/facebook/pages/1/posts") {
        if (posts instanceof Error) throw posts
        return { data: posts }
      }
      throw new Error(url)
    })
    const postCalls = () => mockGet.mock.calls.filter((c) => /^\/facebook\/pages\/\d+\/posts/.test(c[0] as string))
    const renderWith = (page: Record<string, unknown>) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(<QueryClientProvider client={qc}><FacebookComments page={page as never} pages={[page] as never} enabled /></QueryClientProvider>)
    }
    const openOnePost = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Tự tạo từ đầu" }))
      await screen.findByLabelText(/Tên luật/)
      fireEvent.click(screen.getByRole("radio", { name: "Một bài" }))
    }

    it("tải 100 bài MỘT lần mỗi Page, gõ chữ lọc ở client (bỏ dấu); chọn bài ⇒ điền post_id và lưu đúng", async () => {
      routes(); renderWith({ ...PAGE_OBJ, is_active: true })
      await openOnePost()
      fireEvent.change(screen.getByLabelText(/Tên luật/), { target: { value: "Tết" } })
      const finder = screen.getByLabelText(/tìm bài trên Fanpage/i)
      fireEvent.focus(finder)
      await waitFor(() => expect(postCalls()).toEqual([["/facebook/pages/1/posts", { params: { q: "", limit: 100 } }]]))
      expect(await screen.findByText("Tuyển dụng")).toBeTruthy()
      expect(screen.getByText("(Bài không có chữ)")).toBeTruthy()
      fireEvent.change(finder, { target: { value: "KHUYEN mai" } })
      expect(screen.queryByText("Tuyển dụng")).toBeNull()
      fireEvent.change(finder, { target: { value: "khuyến mãi tết" } })
      expect(screen.getByText("Khuyến mãi Tết đồng giá 99k")).toBeTruthy()
      expect(postCalls()).toHaveLength(1)
      expect(screen.getByText(/Chỉ tìm trong 100 bài gần nhất/)).toBeTruthy()
      fireEvent.click(screen.getByText("Khuyến mãi Tết đồng giá 99k"))
      expect((screen.getByLabelText(/Chỉ bài này/) as HTMLInputElement).value).toBe("https://www.facebook.com/111222_700001")
      fireEvent.change(screen.getByLabelText(/Nhắn riêng qua Messenger/), { target: { value: "Chào {ten}" } })
      mockPost.mockResolvedValueOnce({ data: { ...RULE, id: 5, page_id: "111222", post_id: "111222_700001" } })
      fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
      await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules", expect.objectContaining({ page_id: "111222", post_id: "https://www.facebook.com/111222_700001" })))
    })

    it("Fanpage đang chọn đang tắt ⇒ khoá tạo luật mới (có link Kết nối); sửa luật cũ thì không tìm bài, báo rõ", async () => {
      mockGet.mockImplementation(async (url: string) => {
        if (url === "/facebook/comment-rules") return { data: { data: [{ ...RULE, page_id: "111222" }] } }
        if (url === "/facebook/comments") return { data: { data: [] } }
        throw new Error(url)
      })
      renderWith({ ...PAGE_OBJ, is_active: false })
      expect(await screen.findByTestId("page-lock")).toHaveTextContent("đang tắt hoặc đã ngắt kết nối")
      expect(screen.getByRole("button", { name: /Thêm luật/ })).toBeDisabled()
      await screen.findByTestId("rule-editor")
      fireEvent.click(screen.getByRole("radio", { name: "Một bài" }))
      expect((screen.getByLabelText(/tìm bài trên Fanpage/i) as HTMLInputElement).disabled).toBe(true)
      expect(screen.getByText(/đang tắt hoặc đã ngắt kết nối nên chưa tìm bài/)).toBeTruthy()
      expect(postCalls()).toHaveLength(0)
    })

    it("lỗi từ Facebook hiện câu của máy chủ", async () => {
      routes(Object.assign(new Error("422"), { response: { status: 422, data: { message: "Không tải bài viết của Fanpage được: token Fanpage hết hạn, hãy kết nối lại Fanpage." } } }))
      renderWith({ ...PAGE_OBJ, is_active: true })
      await openOnePost()
      fireEvent.focus(screen.getByLabelText(/tìm bài trên Fanpage/i))
      expect((await screen.findByRole("alert")).textContent).toMatch(/token Fanpage hết hạn/)
    })

    it("Page chưa có bài ⇒ gợi ý dán link", async () => {
      routes({ data: [], scanned: 0, has_more: false }); renderWith({ ...PAGE_OBJ, is_active: true })
      await openOnePost()
      fireEvent.focus(screen.getByLabelText(/tìm bài trên Fanpage/i))
      expect(await screen.findByText(/Fanpage chưa có bài nào/)).toBeTruthy()
    })

    it("không khớp từ khoá ⇒ báo số bài đã quét; nút Tải lại gọi lại máy chủ", async () => {
      routes(); renderWith({ ...PAGE_OBJ, is_active: true })
      await openOnePost()
      const finder = screen.getByLabelText(/tìm bài trên Fanpage/i)
      fireEvent.focus(finder)
      await screen.findByText("Tuyển dụng")
      fireEvent.change(finder, { target: { value: "zzz" } })
      expect(screen.getByText(/Không thấy bài nào khớp trong 100 bài gần nhất/)).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "Tải lại danh sách bài" }))
      await waitFor(() => expect(postCalls()).toHaveLength(2))
    })

    it("giữ dán link bài", async () => {
      routes(); renderWith({ ...PAGE_OBJ, is_active: true })
      await openOnePost()
      expect(screen.getByPlaceholderText("Dán link bài")).toBeTruthy()
    })
  })
})

describe("Luật kèm ảnh/video (#749) và «Trả lời khi» (#746)", () => {
  beforeEach(() => {
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() })
  })
  function mockUpload(item: { key: string; type: "image" | "video"; content_type: string }) {
    mockPost.mockImplementation(async (url: string, body: unknown) => {
      if (url === "/social/media/upload-token") throw Object.assign(new Error("400"), { isAxiosError: true, response: { status: 400, data: { message: "Tệp hợp lệ, upload trực tiếp" } } })
      if (url === "/social/media") return { data: { ...item, size: 10 } }
      if (url === "/facebook/comment-rules") return { data: { ...RULE, id: 8, ...(body as object), public_reply_media: null, private_reply_media: null } }
      throw new Error(url)
    })
  }

  it("nhắn riêng kèm video tải từ máy: gửi key thư viện, báo rõ chữ đi trước, video gửi khi khách nhắn lại", async () => {
    setup()
    await openNew()
    mockUpload({ key: "social/clip.mp4", type: "video", content_type: "video/mp4" })
    fireEvent.change(screen.getByLabelText(/Tên luật/), { target: { value: "Menu" } })
    const file = new File(["x"], "clip.mp4", { type: "video/mp4" })
    fireEvent.change(screen.getByLabelText("Kèm ảnh hoặc video từ máy"), { target: { files: [file] } })
    expect((await screen.findAllByText(/Video: clip.mp4/)).length).toBeGreaterThan(0)
    expect(screen.getByTestId("private-media-hint").textContent).toMatch(/gửi chữ trước.*khi khách nhắn lại/)
    expect(screen.getByTestId("comment-preview").textContent).toContain("[Video: clip.mp4]")
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules", expect.objectContaining({ private_reply_media: "social/clip.mp4", public_reply_media: null, keywords: [] })))
  })

  it("trả lời công khai chỉ nhận ảnh: chọn video bị chặn ngay, không tải lên", async () => {
    setup()
    await openNew()
    mockUpload({ key: "social/a.png", type: "image", content_type: "image/png" })
    fireEvent.change(screen.getByLabelText("Kèm ảnh từ máy"), { target: { files: [new File(["x"], "v.mp4", { type: "video/mp4" })] } })
    expect((await screen.findByRole("alert")).textContent).toMatch(/không cho gửi video trong bình luận/)
    expect(mockPost).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText("Kèm ảnh từ máy"), { target: { files: [new File(["x"], "menu.png", { type: "image/png" })] } })
    expect((await screen.findAllByText(/Ảnh: menu.png/)).length).toBeGreaterThan(0)
  })

  it("video nhắn riêng quá 25 MB bị chặn ngay, không tải lên", async () => {
    setup()
    await openNew()
    mockUpload({ key: "social/lon.mp4", type: "video", content_type: "video/mp4" })
    const big = new File(["x"], "lon.mp4", { type: "video/mp4" })
    Object.defineProperty(big, "size", { value: 30 * 1024 * 1024 })
    fireEvent.change(screen.getByLabelText("Kèm ảnh hoặc video từ máy"), { target: { files: [big] } })
    expect((await screen.findByRole("alert")).textContent).toMatch(/tối đa 25 MB/)
    expect(mockPost).not.toHaveBeenCalled()
  })

  it("luật có từ khoá hiện «Bình luận có từ khoá»; chọn «Mọi bình luận» thì lưu không từ khoá", async () => {
    setup()
    await screen.findByTestId("rule-editor")
    expect(screen.getByRole("radio", { name: "Bình luận có từ khoá" }).getAttribute("aria-checked")).toBe("true")
    expect(screen.getByLabelText(/Bình luận có một trong các từ/)).toBeTruthy()
    fireEvent.click(screen.getByRole("radio", { name: "Mọi bình luận" }))
    expect(screen.getByTestId("match-all-hint")).toBeTruthy()
    mockPatch.mockResolvedValue({ data: { ...RULE, keywords: [] } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith("/facebook/comment-rules/3", expect.objectContaining({ keywords: [] })))
  })

  it("«Bình luận có từ khoá» mà để trống ⇒ báo, không lưu", async () => {
    setup()
    await screen.findByTestId("rule-editor")
    fireEvent.change(screen.getByLabelText(/Bình luận có một trong các từ/), { target: { value: " " } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    expect((await screen.findByTestId("rule-form-error")).textContent).toMatch(/ít nhất một từ khoá/)
    expect(mockPatch).not.toHaveBeenCalled()
  })

  it("bình luận: ảnh kèm trả lời và video chờ khách nhắn lại hiện rõ", async () => {
    const withMedia = {
      ...COMMENT,
      actions: {
        public_reply: { text: "Menu nè", id: "r1", media: { key: "k1", type: "image", content_type: "image/png", name: "menu.png" } },
        private_reply: { text: "Chào Lan", message_id: "m1", media: { key: "k2", type: "video", content_type: "video/mp4", name: "clip.mp4" }, media_status: "pending" },
      },
    }
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/comment-rules") return { data: { data: [RULE] } }
      if (url === "/facebook/comments") return { data: { data: [withMedia] } }
      throw new Error(url)
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><FacebookComments page={PAGE} pages={[PAGE]} enabled /></QueryClientProvider>)
    expect(await screen.findByText(/Đã trả lời công khai: “Menu nè” kèm ảnh «menu.png»/)).toBeTruthy()
    expect(screen.getByText(/Chờ khách nhắn lại để gửi video «clip.mp4»/)).toBeTruthy()
  })
})
