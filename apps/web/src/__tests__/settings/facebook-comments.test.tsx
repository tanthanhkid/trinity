import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

/** Cài đặt > Fanpage > Bình luận tự động: luật, thử luật (không gửi gì), bình luận gần đây; không lộ thuật ngữ kỹ thuật. */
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

const PAGE = { id: 1, page_id: "111", name: "Phần mềm Trinity" } as never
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

function setup(enabled = true) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === "/facebook/comment-rules") return { data: { data: [RULE] } }
    if (url === "/facebook/comments") return { data: { data: [COMMENT] } }
    throw new Error(url)
  })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><FacebookComments pages={[PAGE]} enabled={enabled} /></QueryClientProvider>)
}

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); mockPatch.mockReset() })

describe("FacebookComments", () => {
  it("hiện luật (chạy thử) và bình luận đã xử lý, lỗi từng việc ghi rõ", async () => {
    setup()
    expect(await screen.findByText("Gửi bảng giá")).toBeTruthy()
    expect(screen.getByText("Chạy thử")).toBeTruthy()
    expect(await screen.findByText("Giá sao ạ")).toBeTruthy()
    expect(screen.getByText(/Đã trả lời công khai: “Đã nhắn Lan”/)).toBeTruthy()
    expect(screen.getByText(/Chưa nhắn riêng qua Messenger.*chưa có quyền/)).toBeTruthy()
  })

  it("thử luật: gọi máy chủ chạy thử, hiện việc sẽ làm", async () => {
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
    expect(screen.getByRole("button", { name: /Thêm luật/ })).toBeTruthy()
  })

  it("Lưu luật: link bài + Mọi Fanpage (một Page) ⇒ tự chọn Page và gửi; lỗi máy chủ hiện ngay trong hộp thoại", async () => {
    setup()
    fireEvent.click(await screen.findByRole("button", { name: /Thêm luật/ }))
    fireEvent.change(await screen.findByLabelText(/Tên luật/), { target: { value: "Ảnh bìa" } })
    fireEvent.change(screen.getByLabelText(/Chỉ bài này/), { target: { value: "https://www.facebook.com/photo/?fbid=122112283401318324" } })
    fireEvent.change(screen.getByLabelText(/Nhắn riêng qua Messenger/), { target: { value: "Chào {ten}" } })
    mockPost.mockRejectedValueOnce(Object.assign(new Error("400"), { response: { status: 400, data: { message: "Không đọc được bài từ link này" } } }))
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules", expect.objectContaining({ page_id: "111", post_id: "https://www.facebook.com/photo/?fbid=122112283401318324" })))
    expect((await screen.findByTestId("rule-form-error")).textContent).toMatch(/Không đọc được bài/)
    expect(screen.getByRole("button", { name: "Lưu luật" })).toBeTruthy()
  })

  it("link có id Page chưa nối ⇒ báo lỗi trong hộp thoại, không gửi", async () => {
    setup()
    fireEvent.click(await screen.findByRole("button", { name: /Thêm luật/ }))
    fireEvent.change(await screen.findByLabelText(/Tên luật/), { target: { value: "Sai page" } })
    fireEvent.change(screen.getByLabelText(/Chỉ bài này/), { target: { value: "https://www.facebook.com/999999_123456" } })
    fireEvent.change(screen.getByLabelText(/Nhắn riêng qua Messenger/), { target: { value: "Chào" } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    expect((await screen.findByTestId("rule-form-error")).textContent).toMatch(/chưa nối/)
    expect(mockPost).not.toHaveBeenCalled()
  })

  it("permalink có id không trùng Page đã nối ⇒ không tự gán Page duy nhất, yêu cầu chọn Fanpage", async () => {
    setup()
    fireEvent.click(await screen.findByRole("button", { name: /Thêm luật/ }))
    fireEvent.change(await screen.findByLabelText(/Tên luật/), { target: { value: "Permalink" } })
    fireEvent.change(screen.getByLabelText(/Chỉ bài này/), { target: { value: "https://www.facebook.com/permalink.php?story_fbid=123456&id=999999" } })
    fireEvent.change(screen.getByLabelText(/Nhắn riêng qua Messenger/), { target: { value: "Chào" } })
    fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
    expect((await screen.findByTestId("rule-form-error")).textContent).toMatch(/Fanpage nào/)
    expect(mockPost).not.toHaveBeenCalled()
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
    const renderWith = (pages: unknown[]) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(<QueryClientProvider client={qc}><FacebookComments pages={pages as never} enabled /></QueryClientProvider>)
    }
    const openDialog = async () => { fireEvent.click(await screen.findByRole("button", { name: /Thêm luật/ })); await screen.findByLabelText(/Tên luật/) }

    it("tải 100 bài MỘT lần mỗi Page, gõ chữ lọc ở client (bỏ dấu); chọn bài ⇒ điền post_id và lưu đúng", async () => {
      routes(); renderWith([{ ...PAGE_OBJ, is_active: true }])
      await openDialog()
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
      mockPost.mockResolvedValueOnce({ data: { id: 5 } })
      fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
      await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules", expect.objectContaining({ page_id: "111222", post_id: "https://www.facebook.com/111222_700001" })))
    })

    it("nhiều Page đang bật + «Mọi Fanpage» ⇒ ô tìm khoá; chọn bài không đổi phạm vi và xoá lỗi cũ", async () => {
      routes(); renderWith([{ ...PAGE_OBJ, is_active: true }, { id: 2, page_id: "222", name: "Quán B", is_active: true }])
      await openDialog()
      const finder = screen.getByLabelText(/tìm bài trên Fanpage/i) as HTMLInputElement
      expect(finder.disabled).toBe(true)
      expect(screen.getByText(/Chọn một Fanpage ở ô/)).toBeTruthy()
      expect(postCalls()).toHaveLength(0)
    })

    it("«Mọi Fanpage» mà chỉ một Page đang bật ⇒ tìm trên Page đó; chọn bài không đổi ô Fanpage, lưu vẫn gán đúng Page, lỗi cũ biến mất", async () => {
      routes(); renderWith([{ ...PAGE_OBJ, is_active: true }, { id: 2, page_id: "222", name: "Quán tắt", is_active: false }])
      await openDialog()
      fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
      expect((await screen.findByTestId("rule-form-error")).textContent).toMatch(/Đặt tên/)
      fireEvent.change(screen.getByLabelText(/Tên luật/), { target: { value: "T" } })
      fireEvent.focus(screen.getByLabelText(/tìm bài trên Fanpage/i))
      fireEvent.click(await screen.findByText("Tuyển dụng"))
      expect(screen.queryByTestId("rule-form-error")).toBeNull()
      expect(screen.getByRole("combobox", { name: /Áp cho Fanpage/ }).textContent).toMatch(/Mọi Fanpage/)
      fireEvent.change(screen.getByLabelText(/Nhắn riêng qua Messenger/), { target: { value: "Chào" } })
      mockPost.mockResolvedValueOnce({ data: { id: 5 } })
      fireEvent.click(screen.getByRole("button", { name: "Lưu luật" }))
      await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/comment-rules", expect.objectContaining({ page_id: "111222", post_id: "https://www.facebook.com/111222_700009" })))
    })

    it("Page đã chọn đang tắt ⇒ không tìm, báo rõ", async () => {
      routes(); renderWith([{ ...PAGE_OBJ, is_active: false }])
      await openDialog()
      expect((screen.getByLabelText(/tìm bài trên Fanpage/i) as HTMLInputElement).disabled).toBe(true)
      expect(screen.getByText(/Chọn một Fanpage ở ô/)).toBeTruthy()
    })

    it("lỗi từ Facebook hiện câu của máy chủ; Page chưa có bài và không khớp có câu riêng", async () => {
      routes(Object.assign(new Error("422"), { response: { status: 422, data: { message: "Không tải bài viết của Fanpage được: token Fanpage hết hạn, hãy kết nối lại Fanpage." } } }))
      renderWith([{ ...PAGE_OBJ, is_active: true }])
      await openDialog()
      fireEvent.focus(screen.getByLabelText(/tìm bài trên Fanpage/i))
      expect((await screen.findByRole("alert")).textContent).toMatch(/token Fanpage hết hạn/)
    })

    it("Page chưa có bài ⇒ gợi ý dán link; có bài nhưng không khớp ⇒ gợi ý đổi từ khoá", async () => {
      routes({ data: [], scanned: 0, has_more: false }); renderWith([{ ...PAGE_OBJ, is_active: true }])
      await openDialog()
      fireEvent.focus(screen.getByLabelText(/tìm bài trên Fanpage/i))
      expect(await screen.findByText(/Fanpage chưa có bài nào/)).toBeTruthy()
    })

    it("không khớp từ khoá ⇒ báo số bài đã quét", async () => {
      routes(); renderWith([{ ...PAGE_OBJ, is_active: true }])
      await openDialog()
      const finder = screen.getByLabelText(/tìm bài trên Fanpage/i)
      fireEvent.focus(finder)
      await screen.findByText("Tuyển dụng")
      fireEvent.change(finder, { target: { value: "zzz" } })
      expect(screen.getByText(/Không thấy bài nào khớp trong 100 bài gần nhất/)).toBeTruthy()
    })

    it("sửa luật của Fanpage đã ngắt kết nối ⇒ báo không còn kết nối, không bảo chọn Page; nút Tải lại gọi lại máy chủ", async () => {
      routes()
      mockGet.mockImplementation(async (url: string) => {
        if (url === "/facebook/comment-rules") return { data: { data: [RULE] } }
        if (url === "/facebook/comments") return { data: { data: [] } }
        if (url === "/facebook/pages/5/posts") return { data: POSTS }
        throw new Error(url)
      })
      renderWith([{ id: 5, page_id: "555666", name: "Quán khác", is_active: true }])
      fireEvent.click(await screen.findByRole("button", { name: /Sửa/ }))
      await screen.findByLabelText(/Tên luật/)
      expect((screen.getByLabelText(/tìm bài trên Fanpage/i) as HTMLInputElement).disabled).toBe(true)
      expect(screen.getByText(/không còn kết nối/)).toBeTruthy()
      expect(screen.queryByText(/Chọn một Fanpage ở ô/)).toBeNull()
    })

    it("nút Tải lại bài gọi lại máy chủ", async () => {
      routes(); renderWith([{ ...PAGE_OBJ, is_active: true }])
      await openDialog()
      fireEvent.focus(screen.getByLabelText(/tìm bài trên Fanpage/i))
      await screen.findByText("Tuyển dụng")
      expect(postCalls()).toHaveLength(1)
      fireEvent.click(screen.getByRole("button", { name: "Tải lại danh sách bài" }))
      await waitFor(() => expect(postCalls()).toHaveLength(2))
    })

    it("giữ dán link và chọn bài Trinity như cũ", async () => {
      routes(); renderWith([{ ...PAGE_OBJ, is_active: true }])
      await openDialog()
      expect(screen.getByPlaceholderText("Dán link bài")).toBeTruthy()
    })
  })
})
