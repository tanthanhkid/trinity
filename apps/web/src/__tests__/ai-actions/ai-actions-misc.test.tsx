import { describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { aiActionResultLink } from "@/lib/ai-actions"
import { resolveNotificationHref } from "@/lib/notification-href"
import { DEFAULT_EVENT_CONFIG, EVENT_CONFIG } from "@/lib/notification-display"
import { EXTRA_MENU_ITEMS, withExtraMenuItems } from "@/components/app-shell/menu-extra"
import { menuItems } from "@/components/nav-config"
import { aiActionHref, parseAiActionId } from "@/components/ai-actions/ai-action-sheet"

const mockGet = vi.fn()
vi.mock("@/lib/api-client", () => ({ default: { get: (...a: unknown[]) => mockGet(...a) } }))
// Máy chủ bật Kết nối AI (badge/đề xuất chỉ gọi khi `/setup/status` có `mcp_url`).
vi.mock("@/hooks/use-setup-status", () => ({ useSetupStatus: () => ({ data: { mcp_url: "https://crm.example.vn/mcp" } }) }))
import { AiActionsNavBadge } from "@/components/app-shell/ai-actions-nav-badge"

describe("thông báo ai_action.created (whitelist FE)", () => {
  it("có icon/màu riêng (không rơi về mặc định) và mở khay đề xuất `?ai_action=`", () => {
    expect(EVENT_CONFIG["ai_action.created"]).toBeDefined()
    expect(EVENT_CONFIG["ai_action.created"]).not.toBe(DEFAULT_EVENT_CONFIG)
    expect(resolveNotificationHref({ event_type: "ai_action.created", action_url: "/dashboard?ai_action=5" })).toBe("/dashboard?ai_action=5")
    expect(resolveNotificationHref({ event_type: "ai_action.created", action_url: null })).toBe("/dashboard?ai_action=cho-duyet")
    // action_url lạ (open redirect) bị bỏ, vẫn dẫn về danh sách đề xuất theo event_type
    expect(resolveNotificationHref({ event_type: "ai_action.created", action_url: "//evil.com" })).toBe("/dashboard?ai_action=cho-duyet")
  })
  it("thông báo cũ trỏ trang /ai-actions đã bỏ ⇒ đổi sang khay ở Tổng quan", () => {
    expect(resolveNotificationHref({ event_type: "ai_action.created", action_url: "/ai-actions?id=5" })).toBe("/dashboard?ai_action=5")
    expect(resolveNotificationHref({ event_type: "ai_action.created", action_url: "/ai-actions" })).toBe("/dashboard?ai_action=tat-ca")
    expect(resolveNotificationHref({ event_type: "ai_action.created", action_url: "/ai-actions?id=x" })).toBe("/dashboard?ai_action=tat-ca")
  })
})

describe("không còn mục menu / trang 'Hoạt động AI'", () => {
  it("menu không có mục ai_actions, không mục nào trỏ /ai-actions", () => {
    const merged = withExtraMenuItems(menuItems)
    expect(merged.some((i) => i.key === "ai_actions")).toBe(false)
    expect(merged.some((i) => i.href === "/ai-actions")).toBe(false)
    expect(EXTRA_MENU_ITEMS.some((i) => i.key === "ai_actions")).toBe(false)
  })
  it("link mở khay giữ trang đang đứng (và tham số sẵn có)", () => {
    expect(aiActionHref(7)).toBe("/dashboard?ai_action=7")
    expect(aiActionHref("cho-duyet", "/bat-dau")).toBe("/bat-dau?ai_action=cho-duyet")
    expect(aiActionHref("tat-ca", "/connections?muc=ai")).toBe("/connections?muc=ai&ai_action=tat-ca")
    expect(parseAiActionId("12")).toBe(12)
    expect(parseAiActionId("0")).toBeNull()
    expect(parseAiActionId("1e3")).toBeNull()
    expect(parseAiActionId("tat-ca")).toBeNull()
  })
})

describe("liên kết kết quả đề xuất", () => {
  it("chỉ khi đã duyệt, id số dương, đường dẫn nội bộ cố định", () => {
    expect(aiActionResultLink({ status: "approved", result: { contact_id: 5 } })).toEqual({ href: "/contacts/5", label: "Mở khách hàng" })
    expect(aiActionResultLink({ status: "executed", result: { contact_id: 6 } })).toEqual({ href: "/contacts/6", label: "Mở khách hàng" })
    expect(aiActionResultLink({ status: "approved", result: { card_id: 9 } })?.href).toBe("/kanban")
    expect(aiActionResultLink({ status: "pending", result: { contact_id: 5 } })).toBeNull()
    expect(aiActionResultLink({ status: "approved", result: { contact_id: "javascript:alert(1)" } })).toBeNull()
    expect(aiActionResultLink({ status: "approved", result: null })).toBeNull()
  })
})

describe("<AiActionsNavBadge>", () => {
  const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AiActionsNavBadge /></QueryClientProvider>)
  it("hiện số chờ duyệt; 0 / lỗi (tính năng tắt) ⇒ không hiện gì", async () => {
    mockGet.mockResolvedValueOnce({ data: { pending: 3 } })
    const a = wrap()
    expect((await screen.findByRole("status")).textContent).toBe("3")
    a.unmount()
    mockGet.mockResolvedValueOnce({ data: { pending: 0 } })
    const b = wrap()
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole("status")).toBeNull()
    b.unmount()
    mockGet.mockRejectedValueOnce({ response: { status: 404 } })
    wrap()
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(3))
    expect(screen.queryByRole("status")).toBeNull()
  })
})

describe("thông báo cũ của chương trình con đã gỡ", () => {
  it("không dẫn tới trang đã gỡ (404) mà về danh sách việc AI làm; vẫn có kiểu hiển thị riêng", () => {
    expect(resolveNotificationHref({ event_type: "extension.pending", action_url: "/extensions?id=3" })).toBe("/dashboard?ai_action=tat-ca")
    expect(resolveNotificationHref({ event_type: "extension.auto_disabled", action_url: null })).toBe("/dashboard?ai_action=tat-ca")
    expect(resolveNotificationHref({ event_type: "khac", action_url: "/extensions/3" })).toBe("/dashboard?ai_action=tat-ca")
    expect(resolveNotificationHref({ event_type: "khac", action_url: "/extensions-moi" })).toBe("/extensions-moi")
    expect(EVENT_CONFIG["extension.pending"]).toBeDefined()
    expect(EVENT_CONFIG["extension.auto_disabled"]).toBeDefined()
  })
})
