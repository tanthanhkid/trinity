import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useAuthStore } from "@/store/auth"

/** Trung tâm Marketing (thiết kế «Phương án B»): link cũ chuyển đúng chỗ, mục theo tính năng, việc cần làm từ số thật, ZNS cho Thành viên. */
const mockGet = vi.fn()
const mockPost = vi.fn()
vi.mock("@/lib/api-client", () => ({ default: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a), delete: vi.fn(), patch: vi.fn() }, getApiErrorMessage: (_e: unknown, f: string) => f }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn() } }))
const nav = vi.hoisted(() => ({ path: "/marketing", push: vi.fn(), replace: vi.fn() }))
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: nav.push, replace: nav.replace }), usePathname: () => nav.path }))

import { activeItem, legacyFacebookHref, legacySocialHref, legacyZaloHref, visibleItems, MK } from "@/app/(dashboard)/marketing/_components/marketing-nav"
import { runningCampaigns, todoItems, MarketingHub } from "@/app/(dashboard)/marketing/_components/marketing-hub"
import { channelsLine, type MarketingSummary } from "@/app/(dashboard)/marketing/_components/use-marketing"
import { MarketingShell } from "@/app/(dashboard)/marketing/_components/marketing-shell"
import { ZnsPage, CustomersBySourcePage } from "@/app/(dashboard)/marketing/_components/tool-pages"
import type { Broadcast } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

const INITIAL = useAuthStore.getState()
const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)
const q = (s: string) => new URLSearchParams(s)

const SUMMARY: MarketingSummary = {
  period: "week", from: "2026-11-22T17:00:00.000Z", to: "2026-11-29T17:00:00.000Z",
  posts_scheduled: 12, posts_failed: 1, drafts: 2, broadcasts_running: 1, new_contacts: 50, new_contacts_from_pages: 38,
  by_source: [{ channel: "facebook", page_id: 3, name: "AiiLab", count: 30 }, { channel: "other", page_id: null, name: null, count: 12 }, { channel: "zalo_oa", page_id: null, name: null, count: 8 }],
  automations: { comment_rules: 1, comment_rules_test: 1, flows: 1, chat_links: 1, chat_link_clicks: 128 },
  pages_without_rules: 1,
}

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); nav.push.mockReset(); nav.replace.mockReset(); nav.path = "/marketing" })
afterEach(() => { useAuthStore.setState(INITIAL, true) })

describe("link cũ ⇒ Marketing", () => {
  it("Đăng đa kênh /social?tab=…", () => {
    expect(legacySocialHref(q(""))).toBe("/marketing")
    expect(legacySocialHref(q("tab=compose"))).toBe(MK.compose)
    expect(legacySocialHref(q("tab=calendar"))).toBe(MK.calendar)
    expect(legacySocialHref(q("tab=stats"))).toBe(MK.stats)
    expect(legacySocialHref(q("tab=drafts&draft=4"))).toBe(`${MK.drafts}?draft=4`)
    expect(legacySocialHref(q("post=9"))).toBe(`${MK.posts}?post=9`)
    expect(legacySocialHref(q("tab=library&media=7"))).toBe(`${MK.library}?media=7`)
    // Kết quả OAuth của kênh đăng bài đi theo sang mục Kênh.
    expect(legacySocialHref(q("tab=channels&social=connected&count=2"))).toBe(`${MK.channels}?social=connected&count=2`)
  })
  it("Kết nối › Fanpage ?tab= / ?xem= và Zalo ?tab=zns", () => {
    expect(legacyFacebookHref(q("muc=facebook&tab=binh-luan"))).toBe(MK.comments)
    expect(legacyFacebookHref(q("muc=facebook&xem=link-chat&link=3"))).toBe(`${MK.links}?link=3`)
    expect(legacyFacebookHref(q("muc=facebook&tab=kich-ban&kich-ban=2"))).toBe(`${MK.flows}?kich-ban=2`)
    expect(legacyFacebookHref(q("muc=facebook&tab=gui-hang-loat&luot=5"))).toBe(`${MK.messenger}?luot=5`)
    expect(legacyFacebookHref(q("muc=facebook&tab=broadcasts"))).toBe(MK.messenger)
    expect(legacyFacebookHref(q("muc=facebook"))).toBeNull()
    expect(legacyZaloHref(q("muc=zalo-oa&tab=zns"))).toBe(MK.zns)
    expect(legacyZaloHref(q("muc=zalo-oa"))).toBeNull()
  })
})

describe("mục và nhóm", () => {
  it("mục con cùng nhóm tô sáng đúng mục cha; tính năng tắt ⇒ ẩn mục", () => {
    expect(activeItem("/marketing/noi-dung/bai-dang/")?.href).toBe(MK.calendar)
    expect(activeItem("/marketing/chien-dich/zns")?.label).toBe("Gửi ZNS")
    expect(activeItem("/marketing")).toBeUndefined()
    const hrefs = visibleItems({ zalo_oa: false, facebook_page: false }).map((i) => i.href)
    expect(hrefs).not.toContain(MK.zns)
    expect(hrefs).not.toContain(MK.comments)
    expect(hrefs).toContain(MK.calendar)
  })
  it("dòng kênh đã nối", () => {
    expect(channelsLine({ pages: [1, 2, 3], zaloConnected: true, posting: [1] })).toBe("3 Page Facebook · Zalo OA · 1 kênh đăng bài")
    expect(channelsLine({ pages: [], zaloConnected: false, posting: [] })).toBe("")
  })
})

describe("việc cần làm, chiến dịch", () => {
  it("suy từ số liệu thật; không có gì ⇒ rỗng", () => {
    const t = todoItems(SUMMARY, { zaloNeedsReauth: true, reauth: ["AiiCafe"] }).map((x) => x.text)
    expect(t).toEqual([
      "1 bài đăng lỗi tuần này",
      "Kênh AiiCafe cần liên kết lại để đăng bài",
      "Zalo OA cần kết nối lại",
      "1 Page chưa có quy tắc trả lời bình luận",
      "1 quy tắc bình luận đang chạy thử",
      "2 bản nháp chờ đăng",
    ])
    const clean = { ...SUMMARY, posts_failed: 0, drafts: 0, pages_without_rules: 0, automations: { ...SUMMARY.automations, comment_rules_test: 0 } }
    expect(todoItems(clean, { zaloNeedsReauth: false, reauth: [] })).toEqual([])
    expect(todoItems(undefined, { zaloNeedsReauth: false, reauth: [] })).toEqual([])
  })
  it("chiến dịch: đang gửi, đã hẹn, xong trong kỳ", () => {
    const b = (id: number, status: Broadcast["status"], finished_at: string | null = null) => ({ id, status, finished_at }) as Broadcast
    const list = [b(1, "sending"), b(2, "scheduled"), b(3, "done", "2026-11-25T00:00:00.000Z"), b(4, "done", "2026-11-01T00:00:00.000Z"), b(5, "draft"), b(6, "cancelled")]
    expect(runningCampaigns(list, SUMMARY.from).map((x) => x.id)).toEqual([1, 2, 3])
  })
})

/** API giả cho trang chủ: Page, Zalo, kênh đăng bài, số liệu, danh sách công cụ. */
function api(over: Record<string, unknown> = {}) {
  mockGet.mockImplementation(async (url: string) => {
    if (url in over) return { data: over[url] }
    switch (url) {
      case "/reports/marketing-summary": return { data: SUMMARY }
      case "/facebook/pages": return { data: { data: [{ id: 3, page_id: "111", name: "AiiLab", is_active: true, disconnected: false }] } }
      case "/zalo-oa/status": return { data: { connected: true, status: "active" } }
      case "/social/accounts": return { data: { data: [{ id: 1, network: "facebook", name: "AiiLab", status: "active" }] } }
      case "/facebook/broadcasts": return { data: { data: [{ id: 8, name: "Ưu đãi học thử", status: "sending", total: 420, sent: 260, failed: 0, skipped: 0, finished_at: null }] } }
      case "/facebook/comment-rules": return { data: { data: [{ id: 1, name: "Hỏi giá", mode: "live", is_active: true }] } }
      case "/facebook/flows": return { data: { data: [] } }
      case "/facebook/chat-links": return { data: { data: [{ id: 2, name: "QR quầy", is_active: true, clicks: 128 }] } }
      case "/social/posts": return { data: { data: [], next_cursor: null } }
      default: return { data: { data: [] } }
    }
  })
}

describe("<MarketingHub>", () => {
  it("khối nhấn, việc cần làm, chiến dịch, tự động lấy từ API thật", async () => {
    api()
    wrap(<MarketingHub />)
    expect(await screen.findByText("1 Page Facebook · Zalo OA · 1 kênh đăng bài")).toBeTruthy()
    const hero = within(screen.getByTestId("marketing-hero"))
    await waitFor(() => expect(hero.getByText("12")).toBeTruthy())
    expect(hero.getByText("38")).toBeTruthy()
    expect(hero.getByText("khách mới từ Page")).toBeTruthy()
    expect(await screen.findByText("Ưu đãi học thử · 420 người")).toBeTruthy()
    expect(screen.getByText("62%")).toBeTruthy()
    expect(await screen.findByText("Bình luận: Hỏi giá")).toBeTruthy()
    expect(screen.getByText("128 lượt")).toBeTruthy()
    expect(screen.getByText("2 bản nháp chờ đăng").closest("a")?.getAttribute("href")).toBe(MK.drafts)
  })

  it("chưa nối kênh: Quản trị thấy nút Kết nối, Thành viên thấy lời nhờ Quản trị", async () => {
    const none = { "/facebook/pages": { data: [] }, "/zalo-oa/status": { connected: false, status: "disconnected" }, "/social/accounts": { data: [] } }
    api(none)
    useAuthStore.setState({ isAdmin: true })
    const { unmount } = wrap(<MarketingHub />)
    expect(await screen.findByText("Chưa nối kênh nào")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Đến Kết nối" }).getAttribute("href")).toBe("/connections")
    unmount()
    useAuthStore.setState({ isAdmin: false })
    wrap(<MarketingHub />)
    expect(await screen.findByText(/Nhờ Quản trị viên nối Fanpage/)).toBeTruthy()
    expect(screen.queryByRole("link", { name: "Đến Kết nối" })).toBeNull()
  })
})

describe("<MarketingShell>", () => {
  it("màn gộp mới: tiêu đề mục menu + tab trang, tab đang mở theo route (link-chat thuộc Kịch bản)", () => {
    api()
    nav.path = "/marketing/tu-dong/link-chat"
    useAuthStore.setState({ permissions: { "integrations.webhooks": true } as never })
    wrap(<MarketingShell><p>nội dung</p></MarketingShell>)
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tự động")
    const tabs = screen.getByRole("navigation", { name: "Mục con" })
    expect(tabs.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe(MK.flows)
    expect(screen.queryByRole("navigation", { name: "Nhóm tính năng marketing" })).toBeNull()
  })
  it("tab theo quyền: không có quyền xem khách thì không có tab «Danh sách khách»", () => {
    api()
    nav.path = "/marketing/chien-dich/messenger"
    useAuthStore.setState({ permissions: { "integrations.webhooks": true } as never })
    wrap(<MarketingShell><p>nội dung</p></MarketingShell>)
    expect(screen.queryByRole("link", { name: "Danh sách khách" })).toBeNull()
    expect(screen.getByRole("link", { name: "Phân khúc & gửi tin" })).toBeTruthy()
  })
  it("route cũ ngoài màn gộp (ZNS) vẫn có khung cũ", () => {
    api()
    nav.path = "/marketing/chien-dich/zns"
    wrap(<MarketingShell><p>nội dung</p></MarketingShell>)
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Gửi ZNS")
  })
})

describe("Chiến dịch › Gửi ZNS", () => {
  it("Thành viên gửi được khi Zalo OA đã nối", async () => {
    api()
    useAuthStore.setState({ isAdmin: false })
    mockPost.mockResolvedValue({ data: { message_id: "z1" } })
    wrap(<ZnsPage />)
    fireEvent.change(await screen.findByLabelText("Số điện thoại"), { target: { value: "0912345678" } })
    fireEvent.change(screen.getByLabelText("Mã mẫu ZNS"), { target: { value: "123456" } })
    fireEvent.click(screen.getByRole("button", { name: "Gửi ZNS" }))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith("/zalo-oa/zns", { phone: "0912345678", template_id: "123456", template_data: { customer_name: "Khách" } }))
  })

  it("chưa nối Zalo OA ⇒ báo nối kênh trước", async () => {
    api({ "/zalo-oa/status": { connected: false, status: "disconnected" } })
    useAuthStore.setState({ isAdmin: false })
    wrap(<ZnsPage />)
    expect(await screen.findByText("Chưa nối Zalo OA")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Gửi ZNS" })).toBeNull()
  })
})

describe("Hiệu quả › Khách theo kênh & Page", () => {
  it("liệt kê Page theo tên, kênh khác theo nhãn", async () => {
    api()
    wrap(<CustomersBySourcePage />)
    expect(await screen.findByText("Facebook · AiiLab")).toBeTruthy()
    expect(screen.getByText("Zalo OA")).toBeTruthy()
    expect(screen.getByText("Nhập tay, webhook và nguồn khác")).toBeTruthy()
    expect(mockGet).toHaveBeenCalledWith("/reports/marketing-summary", { params: { period: "week" } })
    fireEvent.click(screen.getByRole("button", { name: "Tháng này" }))
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith("/reports/marketing-summary", { params: { period: "month" } }))
  })
})
