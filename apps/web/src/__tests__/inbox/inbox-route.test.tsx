import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { Grants, OrgFeatures } from "@trinity/rbac"
import { resolveOrgFeatures } from "@trinity/rbac"
import { useAuthStore } from "@/store/auth"

/**
 * Hộp thư `/inbox`: mục sidebar "Hộp thư" theo quyền + công tắc; giao diện chỉ Facebook (một danh sách Messenger + bình luận
 * của Fanpage đang chọn), Zalo OA chỉ còn mở bằng link cũ `?kenh=zalo`; link cũ (`hoi_thoai`, `tt`, `loai`, `chua_tra_loi`) vẫn đúng.
 */
const mockGet = vi.fn()
const mockPost = vi.fn()
vi.mock("@/lib/api-client", () => ({ default: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a) } }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ isLoading: false }) }))
const nav = vi.hoisted(() => ({ search: new URLSearchParams(), replace: vi.fn(), push: vi.fn(), back: vi.fn() }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.search,
  useRouter: () => ({ push: nav.push, replace: nav.replace, back: nav.back }),
  usePathname: () => "/inbox",
}))

// Fanpage đang chọn ở thanh bên (lưu theo trình duyệt): giả lập giá trị đã lưu, còn lại dùng hook thật.
const fanpage = vi.hoisted(() => ({ stored: null as string | null }))
vi.mock("@/hooks/use-current-fanpage", async (orig) => {
  const real = await orig<typeof import("@/hooks/use-current-fanpage")>()
  return {
    ...real,
    useCurrentFanpage: () => {
      const r = real.useCurrentFanpage()
      return fanpage.stored ? { ...r, current: real.pickCurrentFanpage(r.pages, fanpage.stored) } : r
    },
  }
})

import { EXTRA_MENU_ITEMS, withExtraMenuItems } from "@/components/app-shell/menu-extra"
import { menuItems } from "@/components/nav-config"
import { isItemVisible } from "@/components/nav-visibility"
import { featureForPath } from "@/lib/org-feature-routes"
import { resolveBreadcrumb } from "@/lib/nav-breadcrumb"
import { inboxChannels, pickInboxView, zaloThreadFromUrl } from "@/app/(dashboard)/inbox/_components/inbox-access"
import { InboxScreen, conversationIdFromUrl } from "@/app/(dashboard)/inbox/_components/inbox-screen"
import { awaitingReply } from "@/components/inbox/inbox-ui"

const ALL_ON: OrgFeatures = resolveOrgFeatures(undefined)
const off = (k: keyof OrgFeatures): OrgFeatures => ({ ...ALL_ON, [k]: false })
const inbox = EXTRA_MENU_ITEMS.find((i) => i.key === "inbox")!

describe("Mục sidebar 'Hộp thư'", () => {
  it("đứng ngay dưới 'Tổng quan', trỏ /inbox, breadcrumb 'Hộp thư'", () => {
    const merged = withExtraMenuItems(menuItems)
    const i = merged.findIndex((m) => m.key === "dashboard")
    expect(merged[i + 1]?.key).toBe("inbox")
    expect(inbox.href).toBe("/inbox")
    expect(resolveBreadcrumb("/inbox").title).toBe("Hộp thư")
  })

  it("hiện khi có quyền của ít nhất một kênh; ẩn khi không quyền hoặc tắt 'Hộp thư'", () => {
    expect(isItemVisible(inbox, {}, ALL_ON)).toBe(false)
    expect(isItemVisible(inbox, { "contacts.view": "all" }, ALL_ON)).toBe(false)
    expect(isItemVisible(inbox, { "contacts.update": "own" }, ALL_ON)).toBe(true)
    expect(isItemVisible(inbox, { "social.post": true }, ALL_ON)).toBe(false) // đánh giá Google đã gỡ (G04): đăng bài không mở Hộp thư
    expect(isItemVisible(inbox, { "integrations.webhooks": true }, ALL_ON)).toBe(true)
    expect(isItemVisible(inbox, { "contacts.update": "all" }, off("inbox"))).toBe(false)
    expect(isItemVisible(inbox, { "contacts.update": "all" }, off("integrations"))).toBe(true)
    expect(featureForPath("/inbox")).toBe("inbox")
  })
})

describe("inboxChannels / tab", () => {
  const both: Grants = { "contacts.update": "own", "integrations.webhooks": true }
  it("theo quyền từng kênh + công tắc", () => {
    expect(inboxChannels(both, ALL_ON)).toEqual(["zalo", "facebook"])
    // Ba vai trò: mọi thành viên (có `contacts.update`) trả lời cả Zalo lẫn Messenger.
    expect(inboxChannels({ "contacts.update": "own" }, ALL_ON)).toEqual(["zalo", "facebook"])
    expect(inboxChannels({ "integrations.webhooks": true }, ALL_ON)).toEqual([])
    expect(inboxChannels(both, off("facebook_page"))).toEqual(["zalo"])
    expect(inboxChannels(both, off("zalo_oa"))).toEqual(["facebook"])
    expect(inboxChannels(both, off("inbox"))).toEqual([])
    expect(inboxChannels(both, off("integrations"))).toEqual(["zalo", "facebook"])
    expect(inboxChannels({}, ALL_ON)).toEqual([])
  })
  it("màn hiện: Facebook mặc định; Zalo OA chỉ bằng link cũ hoặc khi tổ chức chỉ có Zalo", () => {
    expect(pickInboxView(null, null, ["zalo", "facebook"])).toBe("facebook")
    for (const k of ["tuong-tac", "tat-ca", "facebook", "xyz", "google"]) expect(pickInboxView(k, null, ["zalo", "facebook"])).toBe("facebook")
    expect(pickInboxView("zalo", null, ["zalo", "facebook"])).toBe("zalo")
    expect(pickInboxView("tat-ca", "zalo-3", ["zalo", "facebook"])).toBe("zalo")
    expect(pickInboxView("zalo", null, ["facebook"])).toBe("facebook")
    expect(pickInboxView(null, null, ["zalo"])).toBe("zalo")
    expect(pickInboxView(null, null, [])).toBeNull()
    expect(pickInboxView(null, null, ["zalo", "facebook"], "zalo-thread:4")).toBe("zalo")
  })
  it("hội thoại Zalo từ link cũ: zalo-<id>, tt=zalo-thread:<id>, số trần chỉ khi kenh vắng / zalo", () => {
    expect(zaloThreadFromUrl("tat-ca", "zalo-3", null)).toBe(3)
    expect(zaloThreadFromUrl("tuong-tac", null, "zalo-thread:4")).toBe(4)
    expect(zaloThreadFromUrl("zalo", "7", null)).toBe(7)
    expect(zaloThreadFromUrl(null, "7", null)).toBe(7)
    expect(zaloThreadFromUrl("facebook", "7", null)).toBeNull()
    expect(zaloThreadFromUrl(null, "facebook-7", null)).toBeNull()
  })
  it("id hội thoại Messenger từ link cũ: ?hoi_thoai=9, ?hoi_thoai=facebook-9 (tab Tất cả), ?tt=fb-conv:9 (Tương tác)", () => {
    expect(conversationIdFromUrl("9", null)).toBe(9)
    expect(conversationIdFromUrl("facebook-9", null)).toBe(9)
    expect(conversationIdFromUrl(null, "fb-conv:9")).toBe(9)
    expect(conversationIdFromUrl("zalo-9", null)).toBeNull()
    expect(conversationIdFromUrl(null, "fb-comment:9")).toBeNull()
    expect(conversationIdFromUrl("0", null)).toBeNull()
    // ?kenh=zalo: số trần là hội thoại Zalo, không mở nhầm Messenger cùng số.
    expect(conversationIdFromUrl("7", null, "zalo")).toBeNull()
  })
})

const zt = (id: number, at: string, over: Record<string, unknown> = {}) => ({
  id, zalo_user_id: `U${id}`, display_name: `Zalo ${id}`, avatar_url: null, phone: null, contact_id: null,
  last_message_preview: `tin zalo ${id}`, last_message_at: at, last_inbound_at: at, unread_count: 0, ...over,
})
const fc = (id: number, at: string, over: Record<string, unknown> = {}) => ({
  id, page_id: "P", page_name: "Tiệm Hoa", psid: `PS000${id}`, customer_name: `Messenger ${id}`, last_inbound_at: at,
  last_message_at: at, last_message_preview: `tin fb ${id}`, unread_count: 0, can_reply: true, ...over,
})

describe("<InboxScreen>", () => {
  const INITIAL = useAuthStore.getState()
  const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><InboxScreen /></QueryClientProvider>)
  const grant = (g: Grants) => useAuthStore.setState({ permissions: g as never })
  beforeEach(() => {
    mockGet.mockReset(); mockPost.mockReset(); nav.replace.mockReset(); nav.push.mockReset(); nav.back.mockReset(); nav.search = new URLSearchParams()
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/settings/org-features") return { data: {} }
      if (url === "/zalo-oa/threads") return { data: { data: [zt(1, new Date().toISOString(), { unread_count: 2 })], meta: { next_cursor: null } } }
      if (url === "/facebook/conversations") return { data: { data: [fc(9, new Date(Date.now() - 60_000).toISOString())] } }
      if (url === "/interactions") return { data: { data: ROWS, next_before: null } }
      return { data: { data: [] } }
    })
  })
  afterEach(() => { useAuthStore.setState(INITIAL, true) })

  const ROWS = [
    { key: "fb-conv:9", channel: "facebook", type: "message", page_id: "P", channel_name: "Tiệm Hoa", at: new Date().toISOString(), customer_name: "Messenger 9", contact_id: null, text: "tin fb 9", post_url: null, rule_name: null, auto_result: null, hidden: false, status: "unanswered", ref: { conversation_id: 9 } },
    { key: "fb-comment:5", channel: "facebook", type: "comment", page_id: "P", channel_name: "Tiệm Hoa", at: new Date(Date.now() - 3600_000).toISOString(), customer_name: "Người bình luận", contact_id: null, text: "giá sao shop", post_url: null, rule_name: null, auto_result: null, hidden: false, status: "unanswered", ref: { comment_id: "5" } },
  ]
  const interactionsCalls = () => mockGet.mock.calls.filter(([u]) => u === "/interactions").map(([, o]) => o?.params)

  it("tiêu đề «Hộp thư»; một danh sách Messenger + bình luận, không tab kênh / Zalo; chỉ gọi /interactions kênh Facebook", async () => {
    grant({ "contacts.update": "own" })
    wrap()
    expect(screen.getByRole("heading", { name: "Hộp thư" })).toBeTruthy()
    expect(await screen.findByText("Messenger 9")).toBeTruthy()
    expect(screen.getByText("Bình luận: giá sao shop")).toBeTruthy()
    expect(screen.queryByRole("tablist")).toBeNull()
    // Zalo chỉ còn là link phụ cạnh tiêu đề, không có trong danh sách.
    expect(within(screen.getByTestId("fb-inbox-list")).queryByText(/Zalo/)).toBeNull()
    expect(screen.queryByText("Tương tác")).toBeNull()
    expect(mockGet.mock.calls.some(([u]) => String(u).startsWith("/zalo-oa"))).toBe(false)
    expect(mockGet.mock.calls.some(([u]) => u === "/interactions/stats")).toBe(false)
    // Thành viên không xem được danh sách Page ⇒ không lọc Page ở máy khách (máy chủ vẫn lọc theo quyền), không trống trơn.
    expect(interactionsCalls()[0]).toEqual({ channel: "facebook", limit: 60 })
  })

  it("chỉ hội thoại của Fanpage đang chọn ở thanh bên: gửi page_id", async () => {
    fanpage.stored = "P2"
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/facebook/pages") return { data: { data: [{ id: 1, page_id: "P1", name: "A", disconnected: false, is_active: true }, { id: 2, page_id: "P2", name: "B", disconnected: false, is_active: true }] } }
      if (url === "/interactions") return { data: { data: [], next_before: null } }
      return { data: { data: [] } }
    })
    grant({ "contacts.update": "own", "integrations.webhooks": true })
    wrap()
    await waitFor(() => expect(interactionsCalls().some((p) => p?.page_id === "P2")).toBe(true))
    expect(interactionsCalls().every((p) => p?.page_id === "P2")).toBe(true)
    fanpage.stored = null
  })

  it("chip lọc chỉ Tất cả / Tin nhắn / Bình luận + Chưa trả lời; ghi URL tại chỗ và gửi đúng tham số", async () => {
    grant({ "contacts.update": "own" })
    nav.search = new URLSearchParams("kenh=tuong-tac&loai=binh-luan&nguon=facebook&chua_tra_loi=1")
    wrap()
    await waitFor(() => expect(interactionsCalls().some((p) => p?.type === "comment" && p.status === "unanswered" && p.channel === "facebook")).toBe(true))
    const group = screen.getByRole("radiogroup", { name: "Loại" })
    expect(within(group).getAllByRole("radio").map((b) => b.textContent)).toEqual(["Tất cả", "Tin nhắn", "Bình luận"])
    fireEvent.click(within(group).getByRole("radio", { name: "Tin nhắn" }))
    expect(nav.replace).toHaveBeenCalledWith("/inbox?kenh=tuong-tac&loai=tin-nhan&nguon=facebook&chua_tra_loi=1", { scroll: false })
    fireEvent.click(screen.getByTestId("inbox-awaiting"))
    expect(nav.replace).toHaveBeenCalledWith("/inbox?kenh=tuong-tac&loai=binh-luan&nguon=facebook", { scroll: false })
  })

  it("bấm tin nhắn ghi ?hoi_thoai= (thêm lịch sử); bấm bình luận ghi ?tt= và mở chuỗi bình luận", async () => {
    grant({ "contacts.update": "own" })
    wrap()
    fireEvent.click(await screen.findByText("Messenger 9"))
    expect(nav.push).toHaveBeenCalledWith("/inbox?hoi_thoai=9", { scroll: false })
    nav.push.mockReset()
    fireEvent.click(screen.getByText("Bình luận: giá sao shop"))
    expect(nav.push).toHaveBeenCalledWith("/inbox?tt=fb-comment%3A5", { scroll: false })
  })

  it("mở bình luận từ link (?tt=fb-comment:5): chuỗi bình luận + ô trả lời; «Nhắn tiếp trong Messenger» đổi sang hội thoại tại chỗ", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/interactions") return { data: { data: ROWS, next_before: null } }
      if (url === "/interactions/comments/5/thread") return { data: { comments: [{ id: "5", message: "giá sao shop", at: ROWS[1].at, status: "done", hidden: false, can_private_reply: true, actions: {} }], conversation: { id: 9, customer_name: "X" }, messages: [{ id: "1", direction: "out", text: "Chào bạn", at: ROWS[1].at }] } }
      return { data: { data: [] } }
    })
    grant({ "contacts.update": "own" })
    nav.search = new URLSearchParams("tt=fb-comment:5")
    wrap()
    expect(await screen.findByText("Chào bạn")).toBeTruthy()
    expect(screen.getByTestId("comment-reply-open")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /Nhắn tiếp trong Messenger/ }))
    expect(nav.replace).toHaveBeenCalledWith("/inbox?hoi_thoai=9", { scroll: false })
  })

  it("mở thẳng từ link (?kenh=facebook&hoi_thoai=9): hội thoại hiện; «Quay lại» bỏ tham số tại chỗ (không lùi ra khỏi Hộp thư)", async () => {
    grant({ "contacts.update": "own" })
    // id khác hội thoại vừa bấm ở test trước (cờ «mục do Hộp thư thêm» là biến module).
    nav.search = new URLSearchParams("kenh=facebook&hoi_thoai=10")
    wrap()
    fireEvent.click(await screen.findByRole("button", { name: "Quay lại danh sách" }))
    expect(nav.back).not.toHaveBeenCalled()
    expect(nav.replace).toHaveBeenCalledWith("/inbox?kenh=facebook", { scroll: false })
  })

  it("không quyền kênh nào: báo chưa có quyền, không gọi API hộp thư", () => {
    grant({ "contacts.view": "all" })
    wrap()
    expect(screen.getByText(/chưa có quyền xem hộp thư/)).toBeTruthy()
    expect(mockGet.mock.calls.some(([u]) => String(u).startsWith("/zalo-oa") || String(u).startsWith("/facebook") || u === "/interactions")).toBe(false)
  })

  it("link cũ ?kenh=zalo vẫn mở hộp thư Zalo OA (không tab)", async () => {
    grant({ "contacts.update": "own" })
    nav.search = new URLSearchParams("kenh=zalo")
    wrap()
    expect(await screen.findByText("Zalo 1")).toBeTruthy()
    expect(screen.queryByRole("tablist")).toBeNull()
  })

  it("link cũ ?tt=zalo-thread:1 (Tương tác): sang ?kenh=zalo&hoi_thoai=1", async () => {
    grant({ "contacts.update": "own" })
    nav.search = new URLSearchParams("kenh=tuong-tac&tt=zalo-thread:1")
    wrap()
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/inbox?kenh=zalo&hoi_thoai=1", { scroll: false }))
  })

  it("link phụ kín đáo cạnh tiêu đề: «Hộp thư Zalo» khi bật Zalo, «Kết nối Fanpage» cho quản trị", async () => {
    grant({ "contacts.update": "own", "integrations.webhooks": true })
    wrap()
    expect(screen.getByRole("link", { name: "Hộp thư Zalo" }).getAttribute("href")).toBe("/inbox?kenh=zalo")
    expect(screen.getByRole("link", { name: "Kết nối Fanpage" }).getAttribute("href")).toBe("/connections?muc=facebook")
  })

  it("số chưa đọc + nhắc sắp hết 24 giờ lấy ngay từ dòng danh sách", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/interactions") return { data: { data: [{ ...ROWS[0], unread_count: 3, last_inbound_at: new Date(Date.now() - 23 * 3600_000).toISOString() }], next_before: null } }
      return { data: { data: [] } }
    })
    grant({ "contacts.update": "own" })
    wrap()
    expect(await screen.findByLabelText("3 tin chưa đọc")).toBeTruthy()
    expect(screen.getByText(/trong 24 giờ$/)).toBeTruthy()
  })

  it("mở bình luận bằng link khi dòng chưa tải: tên lấy từ phản hồi chuỗi bình luận, hồ sơ chưa biết thì «Đang tải», không khẳng định chưa ghép", async () => {
    let resolve: (v: unknown) => void = () => {}
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/interactions") return { data: { data: [], next_before: null } }
      if (url === "/interactions/comments/77/thread") return new Promise((r) => { resolve = r })
      return { data: { data: [] } }
    })
    grant({ "contacts.update": "own" })
    nav.search = new URLSearchParams("tt=fb-comment:77")
    wrap()
    await waitFor(() => expect(screen.getAllByText("Đang tải...").length).toBeGreaterThan(0))
    expect(screen.queryByText(/chưa được ghép/)).toBeNull()
    resolve({ data: { author: { name: "Chị Hoa", contact_id: null, post_url: "https://www.facebook.com/p_1" }, comments: [], conversation: null, messages: [] } })
    expect((await screen.findAllByText("Chị Hoa")).length).toBeGreaterThan(0)
    expect(screen.getByText(/chưa được ghép/)).toBeTruthy()
  })

  it("link cũ ?hoi_thoai=zalo-1 (tab Tất cả): chuyển sang ?kenh=zalo&hoi_thoai=1 để chọn / đóng không nhảy sang Messenger", async () => {
    grant({ "contacts.update": "own" })
    nav.search = new URLSearchParams("kenh=tat-ca&hoi_thoai=zalo-1")
    wrap()
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/inbox?kenh=zalo&hoi_thoai=1", { scroll: false }))
  })

  it("ô tìm: gõ không gọi máy chủ từng phím — chỉ chữ đã ghi lên URL (sau 300ms) mới vào tham số q", async () => {
    grant({ "contacts.update": "own" })
    wrap()
    await screen.findByText("Messenger 9")
    fireEvent.change(screen.getByLabelText("Tìm hội thoại"), { target: { value: "lan" } })
    await new Promise((r) => setTimeout(r, 50))
    expect(interactionsCalls().some((p) => p?.q)).toBe(false)
  })

  it("Zalo OA tắt (403) ở link cũ: báo kênh chưa bật thay vì 'Không tải được danh sách hội thoại'", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/settings/org-features") return { data: {} }
      throw Object.assign(new Error("Forbidden"), { response: { status: 403 } })
    })
    grant({ "contacts.update": "own" })
    nav.search = new URLSearchParams("kenh=zalo")
    wrap()
    expect(await screen.findByText(/Kênh Zalo OA chưa bật/)).toBeTruthy()
    expect(screen.queryByText(/Không tải được/)).toBeNull()
  })

  it("Fanpage tắt (403): báo kênh chưa bật, không chữ đỏ, không báo «Chưa nối Fanpage»", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/settings/org-features") return { data: {} }
      if (url === "/interactions") return { data: { data: [], next_before: null } }
      throw Object.assign(new Error("Forbidden"), { response: { status: 403 } })
    })
    grant({ "contacts.update": "own", "integrations.webhooks": true })
    wrap()
    expect(await screen.findByText(/Kênh Fanpage Facebook chưa bật/)).toBeTruthy()
    expect(screen.queryByText(/Không tải được/)).toBeNull()
  })

  it("lỗi thật (500) vẫn báo đỏ", async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === "/settings/org-features") return { data: {} }
      throw Object.assign(new Error("boom"), { response: { status: 500 } })
    })
    grant({ "contacts.update": "own" })
    wrap()
    expect(await screen.findByText("Không tải được hộp thư.")).toBeTruthy()
  })
})

describe("awaitingReply (lọc Chưa trả lời)", () => {
  it("tin cuối là của khách ⇒ chờ trả lời; đã có tin ra sau đó ⇒ không", async () => {
    const t = "2026-10-14T09:00:00.000Z"
    expect(awaitingReply({ last_inbound_at: t, last_message_at: t })).toBe(true)
    expect(awaitingReply({ last_inbound_at: t, last_message_at: "2026-10-14T09:00:05.000Z" })).toBe(false)
    expect(awaitingReply({ last_inbound_at: null, last_message_at: t })).toBe(false)
  })
})
