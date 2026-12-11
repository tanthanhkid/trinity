import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
// Máy chủ bật AI agent (INTEGRATIONS_MCP_ENABLED) — giữ nguyên các ca có thẻ/nút AI.
vi.mock("@/hooks/use-ai-agent", () => ({ useAiAgentEnabled: () => true }))
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useAuthStore } from "@/store/auth"

/** Kết nối Facebook (thiết kế «Chỉ Facebook»): danh sách Fanpage, trạng thái, quyền, nối lại, cách sửa, gỡ có Hoàn tác, xoá Page đã gỡ, agent. */
const mockGet = vi.fn()
const mockPost = vi.fn()
const mockDelete = vi.fn()
vi.mock("@/lib/api-client", () => ({
  default: {
    get: (...a: unknown[]) => mockGet(...a),
    post: (...a: unknown[]) => mockPost(...a),
    patch: vi.fn(),
    delete: (...a: unknown[]) => mockDelete(...a),
  },
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toasts) }))
/** Nút «Hoàn tác» của toast gỡ gần nhất (deferWithUndo đi qua toast.success kèm action). */
const undoLast = () => {
  const call = [...toasts.success.mock.calls].reverse().find((c) => (c[1] as { action?: unknown } | undefined)?.action)
  ;(call?.[1] as { action: { onClick: () => void } }).action.onClick()
}
const nav = vi.hoisted(() => ({ search: new URLSearchParams(""), push: vi.fn(), replace: vi.fn() }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.search,
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  usePathname: () => "/connections",
}))

import { FacebookPages } from "@/app/(dashboard)/connections/_components/facebook-pages"
import { useAgentStore } from "@/components/fb/screen-agent"
import { FacebookPanel } from "@/app/(dashboard)/settings/_components/integrations/facebook-panel"

const INITIAL = useAuthStore.getState()
const STATUS = {
  configured: true, app_id_set: true, app_secret_set: true, base_url_set: true, verify_token_set: true, secret_key_configured: true,
  graph_version: "v25.0", webhook_url: null, oauth_redirect_uri: null, scopes: [], comment_automation: true,
}
const page = (over: Record<string, unknown>) => ({
  id: 1, page_id: "111", name: "Page Ổn", token_status: "active", token_checked_at: null, token_expires_at: null, data_access_expires_at: null,
  subscribed: true, default_assignee_id: 5, contact_source_id: 3, is_active: true, created_at: "2026-10-07T01:00:00.000Z", posting: "on", disconnected: false, ...over,
})
const OK = page({})
const LOST = page({ id: 2, page_id: "222", name: "Page Mất", token_status: "invalid" })

function setup(pages: unknown[] = [OK, LOST]) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === "/facebook/status") return { data: STATUS }
    if (url === "/facebook/pages") return { data: { data: pages } }
    throw new Error(`unexpected GET ${url}`)
  })
}
function renderPages(advancedVisible = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><FacebookPages advancedVisible={advancedVisible} /></QueryClientProvider>)
}

beforeEach(() => {
  mockGet.mockReset(); mockPost.mockReset(); mockDelete.mockReset(); nav.search = new URLSearchParams(""); toasts.success.mockReset()
  useAuthStore.setState({ permissions: { "integrations.webhooks": true } as never, user: { id: 5, email: "me@x", full_name: "Tôi", avatar_url: null, manager_id: null } })
})
afterEach(() => { useAuthStore.setState(INITIAL, true); vi.useRealTimers() })

describe("<FacebookPages>", () => {
  it("tài khoản + danh sách: Page mất quyền lên đầu, có Nối lại; Page ổn có Gỡ Fanpage và quyền đã cấp", async () => {
    setup()
    renderPages()
    expect(await screen.findByText("Page Mất")).toBeTruthy()
    expect(screen.getByTestId("fb-acc-summary").textContent).toBe("Đang nối 2 Fanpage · 1 cần nối lại")
    const rows = screen.getAllByTestId(/^fb-row-/)
    expect(rows[0].getAttribute("data-testid")).toBe("fb-row-2")
    expect(screen.getByTestId("fb-status-2").textContent).toBe("Mất quyền")
    expect(screen.getByTestId("fb-status-1").textContent).toBe("Đang nối")
    expect(rows[0].textContent).toMatch(/Nối lại/)
    expect(rows[1].textContent).toMatch(/Gỡ Fanpage/)
    expect(screen.getByLabelText("Quyền đã cấp cho Page Ổn").textContent).toBe("MessengerBình luậnĐăng bài")
    expect(screen.getByLabelText("Quyền đã cấp cho Page Mất").textContent).toMatch(/Messenger — mất quyền/)
    expect(screen.getByRole("link", { name: "Cài đặt nhận khách của Page Ổn" }).getAttribute("href")).toBe("/connections?muc=facebook&page=1")
    expect(screen.getByTestId("fb-advanced-link").getAttribute("href")).toBe("/connections?muc=nang-cao")
    expect(document.body.textContent).not.toMatch(/Zalo|MCP/)
  })

  it("Chọn thêm Fanpage / Nối lại: xin URL đăng nhập Facebook", async () => {
    setup()
    mockPost.mockResolvedValue({ data: { url: "https://www.facebook.com/dialog" } })
    const assign = vi.fn()
    Object.defineProperty(window, "location", { value: { ...window.location, set href(v: string) { assign(v) }, pathname: "/connections", search: "" }, configurable: true })
    renderPages()
    const btn = await screen.findByRole("button", { name: /Chọn thêm Fanpage/ }) as HTMLButtonElement
    await waitFor(() => expect(btn.disabled).toBe(false))
    fireEvent.click(btn)
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/connect-url"))
  })

  it("Cách sửa: mở ra mới soạn tin nhờ quản trị Page (POST admin-guide), có nút Sao chép tin", async () => {
    setup()
    mockPost.mockResolvedValue({ data: { page_id: "222", page_name: "Page Mất", recipient: null, steps: [], permissions: [], manage_url: null, text: "Nhờ anh nối lại Page Mất", sent: false } })
    renderPages()
    await screen.findByText("Page Mất")
    expect(mockPost).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText("Cách sửa"))
    expect((await screen.findByTestId("fb-admin-guide-text")).textContent).toBe("Nhờ anh nối lại Page Mất")
    expect(mockPost).toHaveBeenCalledWith("/facebook/pages/2/admin-guide", {})
    expect(screen.getByRole("button", { name: /Sao chép tin/ })).toBeTruthy()
  })

  it("Gỡ Fanpage: ẩn ngay, Hoàn tác trong thời gian chờ thì KHÔNG gọi DELETE", async () => {
    setup()
    renderPages()
    await screen.findByText("Page Ổn")
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole("button", { name: "Gỡ Fanpage" }))
    expect(screen.queryByText("Page Ổn")).toBeNull()
    act(() => undoLast())
    expect(screen.getByText("Page Ổn")).toBeTruthy()
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(mockDelete).not.toHaveBeenCalled()
  })

  it("Gỡ Fanpage: không hoàn tác ⇒ hết thời gian mới gọi DELETE (giữ dữ liệu cũ phía máy chủ)", async () => {
    setup()
    mockDelete.mockResolvedValue({})
    renderPages()
    await screen.findByText("Page Ổn")
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole("button", { name: "Gỡ Fanpage" }))
    expect(mockDelete).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(6_000) })
    expect(mockDelete).toHaveBeenCalledWith("/facebook/pages/1")
  })

  it("Agent Kết nối: Làm ngay = kiểm lại, soạn hướng dẫn, chọn thêm Fanpage; không có công cụ gỡ", async () => {
    setup()
    renderPages()
    await screen.findByText("Page Mất")
    const def = useAgentStore.getState().def
    expect(def?.name).toBe("Kết nối")
    expect(def?.actions.map((a) => a.label)).toEqual(["Kiểm tra lại kết nối các Fanpage", "Soạn hướng dẫn nhờ quản trị Fanpage nối lại", "Chọn thêm Fanpage"])
    // Page đầu (mất quyền) kiểm lỗi, Page sau ổn ⇒ MỘT thông báo nêu đúng tên Page lỗi (không mất kết quả lần gọi trước).
    mockPost.mockImplementation(async (url: string) => {
      if (url === "/facebook/pages/2/check") throw new Error("x")
      return { data: { ...OK, token_status: "active" } }
    })
    toasts.error.mockReset(); toasts.success.mockReset()
    act(() => def?.actions[0].onClick?.())
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Không kiểm tra được: Page Mất"))
    expect(mockPost).toHaveBeenCalledWith("/facebook/pages/1/check")
    expect(toasts.success).not.toHaveBeenCalled()
  })

  it("Gỡ rồi bấm sang Facebook ngay ⇒ gửi lệnh gỡ và đợi xong rồi mới đổi trang", async () => {
    setup()
    const order: string[] = []
    mockDelete.mockImplementation(async () => { order.push("delete"); await Promise.resolve(); order.push("deleted"); return {} })
    mockPost.mockResolvedValue({ data: { url: "https://www.facebook.com/dialog" } })
    Object.defineProperty(window, "location", { value: { ...window.location, set href(_v: string) { order.push("go") }, pathname: "/connections", search: "" }, configurable: true })
    renderPages()
    await screen.findByText("Page Ổn")
    await waitFor(() => expect((screen.getByRole("button", { name: /Chọn thêm Fanpage/ }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole("button", { name: "Gỡ Fanpage" }))
    fireEvent.click(screen.getByRole("button", { name: /Chọn thêm Fanpage/ }))
    await waitFor(() => expect(order).toContain("go"))
    expect(mockDelete).toHaveBeenCalledWith("/facebook/pages/1")
    expect(order.indexOf("deleted")).toBeLessThan(order.indexOf("go"))
  })

  it("Page chưa nhận tin ⇒ có «Kiểm tra lại»; Page đã gỡ ở nhóm riêng, Page tắt không tính «Đang nối»", async () => {
    setup([OK, page({ id: 3, name: "Page Chờ", subscribed: false }), page({ id: 4, name: "Page Tắt", is_active: false }), page({ id: 5, name: "Page Gỡ", disconnected: true, is_active: false })])
    mockPost.mockResolvedValue({ data: { ...OK, id: 3 } })
    renderPages()
    await screen.findByText("Page Chờ")
    expect(screen.getByTestId("fb-acc-summary").textContent).toBe("Đang nối 2 Fanpage · 1 đang tắt")
    expect(screen.getByTestId("fb-group-removed").textContent).toMatch(/Page Gỡ/)
    expect(screen.getByTestId("fb-group-live").textContent).not.toMatch(/Page Gỡ/)
    fireEvent.click(within(screen.getByTestId("fb-row-3")).getByRole("button", { name: /Kiểm tra lại/ }))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/pages/3/check"))
  })

  it("Page đã gỡ có nút «Xoá» cạnh «Nối lại»; Page đang nối không có; bấm Xoá mở hộp xác nhận, Huỷ thì không gọi máy chủ", async () => {
    setup([OK, page({ id: 5, name: "Page Gỡ", disconnected: true, is_active: false })])
    renderPages()
    await screen.findByText("Page Gỡ")
    const row = screen.getByTestId("fb-row-5")
    expect(within(row).getByRole("button", { name: /Nối lại/ })).toBeTruthy()
    expect(within(screen.getByTestId("fb-row-1")).queryByRole("button", { name: /Xoá/ })).toBeNull()
    fireEvent.click(within(row).getByRole("button", { name: "Xoá Page Gỡ khỏi danh sách" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("Xoá «Page Gỡ» khỏi Trinity?")).toBeTruthy()
    const text = screen.getByTestId("fb-purge-confirm").textContent ?? ""
    expect(text).toMatch(/Sẽ xoá:.*luật trả lời bình luận, kịch bản tin nhắn, link mở chat/)
    expect(text).toMatch(/Vẫn giữ:.*khách hàng, hội thoại, tin nhắn, bình luận và báo cáo cũ/)
    expect(text).toMatch(/Không hoàn tác được/)
    fireEvent.click(within(dialog).getByRole("button", { name: "Huỷ" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mockPost).not.toHaveBeenCalled()
  })

  it("Xác nhận «Xoá Fanpage» ⇒ POST purge, làm mới danh sách, báo thành công và đóng hộp", async () => {
    let pages: unknown[] = [OK, page({ id: 5, name: "Page Gỡ", disconnected: true, is_active: false })]
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/status") return { data: STATUS }
      if (url === "/facebook/pages") return { data: { data: pages } }
      throw new Error(`unexpected GET ${url}`)
    })
    mockPost.mockImplementation(async (url: string) => {
      pages = [OK]
      return { data: { id: 5, page_id: "555", comment_rules: 1, flows: 0, chat_links: 0, broadcast_drafts: 0, broadcasts_cancelled: 0, url } }
    })
    renderPages()
    await screen.findByText("Page Gỡ")
    fireEvent.click(screen.getByTestId("fb-purge-5"))
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Xoá Fanpage" }))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/facebook/pages/5/purge"))
    await waitFor(() => expect(screen.queryByText("Page Gỡ")).toBeNull())
    expect(screen.queryByTestId("fb-group-removed")).toBeNull()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(toasts.success).toHaveBeenCalledWith("Đã xoá «Page Gỡ» khỏi danh sách — khách hàng và hội thoại cũ vẫn giữ")
  })

  it("Xoá thất bại ⇒ báo lỗi tiếng Việt, hộp xác nhận vẫn mở để thử lại, Page còn trong danh sách", async () => {
    setup([OK, page({ id: 5, name: "Page Gỡ", disconnected: true, is_active: false })])
    mockPost.mockRejectedValue(new Error("mạng"))
    toasts.error.mockReset()
    renderPages()
    await screen.findByText("Page Gỡ")
    fireEvent.click(screen.getByTestId("fb-purge-5"))
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Xoá Fanpage" }))
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Không xoá được «Page Gỡ», thử lại sau"))
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(screen.getByTestId("fb-row-5")).toBeTruthy()
  })

  it("chưa nối Page nào ⇒ trạng thái trống; người không có mục nâng cao thì không có link", async () => {
    setup([])
    renderPages(false)
    expect(await screen.findByRole("button", { name: /Nối Facebook và chọn Fanpage/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Chọn thêm Fanpage/ })).toBeNull()
    expect(screen.queryByTestId("fb-advanced-link")).toBeNull()
  })

  it("Cài đặt nhận khách ?page=<id> không còn ⇒ skeleton rồi về danh sách, không vẽ Page khác", async () => {
    setup()
    nav.replace.mockReset()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><FacebookPanel initialPageId={99} /></QueryClientProvider>)
    expect(await screen.findByTestId("fb-page-missing")).toBeTruthy()
    expect(nav.replace).toHaveBeenCalledWith("/connections")
    expect(screen.queryByTestId("fb-hero")).toBeNull()
  })
})
