import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"

const mockPreview = vi.fn()
const mockAccept = vi.fn()
const mockEnter = vi.fn()
const mockMethods = vi.fn()
const mockSendCode = vi.fn()
const mockLogout = vi.fn()

vi.mock("@/lib/org-api", () => ({
  getInvitePreview: (t: string) => mockPreview(t),
  acceptInvite: (t: string, b: unknown) => mockAccept(t, b),
  enterOrgSession: (r: unknown) => mockEnter(r),
  maskEmail: (e: string) => `${e[0]}***@${e.split("@")[1]}`,
}))
vi.mock("@/lib/auth-api", () => ({
  getLoginMethods: () => mockMethods(),
  sendInvitationCode: (t: string) => mockSendCode(t),
  googleStartUrl: (n: string) => `/api/v1/auth/google/start?next=${encodeURIComponent(n)}`,
  logout: (c: () => void) => mockLogout(c),
}))
let storeState: Record<string, unknown> = {}
vi.mock("@/store/auth", () => ({ useAuthStore: (sel: (s: unknown) => unknown) => sel(storeState) }))
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ clear: vi.fn() }) }))
vi.mock("@/components/app-shell/hover-link", () => ({ HoverLink: (p: { href: string; children: React.ReactNode }) => <a href={p.href}>{p.children}</a> }))
vi.mock("@/lib/turnstile", () => ({
  useTurnstile: () => ({}),
  callWithTurnstile: (_t: unknown, _a: string, fn: (t?: string) => unknown) => fn(undefined),
  TurnstileError: class extends Error {},
  isTurnstileRejection: () => false,
  TURNSTILE_FAILED_MESSAGE: "chặn",
}))
vi.mock("@/components/auth/turnstile-slot", () => ({ TurnstileSlot: () => null }))

import { InviteScreen, viewerState } from "../../app/invite/[token]/_components/invite-screen"

const invite = {
  org: { id: 7, name: "Cửa hàng An" },
  inviter_name: "Trần Thanh",
  email_masked: "n***@x.vn",
  role: "member",
  role_name: "Thành viên",
  expires_at: "2026-12-06T00:00:00Z",
  has_account: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  storeState = { _hasHydrated: true, user: null, accessToken: null, clearAuth: vi.fn() }
  mockMethods.mockResolvedValue({ email_login_enabled: true, google_enabled: true, password_login_enabled: false })
  mockPreview.mockResolvedValue(invite)
})

describe("viewerState", () => {
  it("chưa đăng nhập, đúng email, khác email", () => {
    expect(viewerState(null, "n***@x.vn")).toBe("anonymous")
    expect(viewerState("nv@x.vn", "n***@x.vn")).toBe("match")
    expect(viewerState("NV@X.vn", "n***@x.vn")).toBe("match")
    expect(viewerState("khac@x.vn", "n***@x.vn")).toBe("mismatch")
  })
})

describe("trang nhận lời mời", () => {
  it("hiện tên tổ chức, người mời, vai trò", async () => {
    render(<InviteScreen token="tok" />)
    expect(await screen.findByText(/Tham gia Cửa hàng An/)).toBeInTheDocument()
    expect(mockPreview).toHaveBeenCalledWith("tok")
    expect(screen.getByText("Trần Thanh")).toBeInTheDocument()
    expect(screen.getByText("Thành viên")).toBeInTheDocument()
  })

  it("link hết hạn: báo không dùng được", async () => {
    mockPreview.mockRejectedValue({ response: { status: 410, data: { message: "Lời mời đã hết hạn" } }, isAxiosError: true })
    render(<InviteScreen token="tok" />)
    expect(await screen.findByText("Lời mời không dùng được")).toBeInTheDocument()
  })

  it("đang đăng nhập đúng email: bấm Tham gia → nhận lời mời → vào tổ chức", async () => {
    storeState = { ...storeState, user: { email: "nv@x.vn" }, accessToken: "a" }
    mockAccept.mockResolvedValue({ tokens: { accessToken: "a", refreshToken: "r" } })
    render(<InviteScreen token="tok" />)
    fireEvent.click(await screen.findByRole("button", { name: "Tham gia" }))
    await waitFor(() => expect(mockAccept.mock.calls[0][0]).toBe("tok"))
    await waitFor(() => expect(mockEnter).toHaveBeenCalled())
  })

  it("đăng nhập sai email: báo rõ, có nút đăng xuất, không có nút Tham gia", async () => {
    storeState = { ...storeState, user: { email: "khac@x.vn" }, accessToken: "a" }
    render(<InviteScreen token="tok" />)
    expect(await screen.findByTestId("invite-mismatch")).toHaveTextContent("khac@x.vn")
    expect(screen.getByRole("button", { name: /Đăng xuất và dùng email được mời/ })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Tham gia" })).toBeNull()
    expect(mockAccept).not.toHaveBeenCalled()
  })

  it("chưa đăng nhập: có Google và mã email; gửi mã rồi nhận bằng mã", async () => {
    mockSendCode.mockResolvedValue({ email: "n***@x.vn", expires_in: 600, resend_after: 30 })
    mockAccept.mockResolvedValue({ tokens: { accessToken: "a", refreshToken: "r" } })
    render(<InviteScreen token="tok" />)
    const google = await screen.findByRole("link", { name: /Google/ })
    expect(google.getAttribute("href")).toContain("next=%2Finvite%2Ftok")
    fireEvent.change(screen.getByLabelText("Họ tên của bạn"), { target: { value: "Nguyễn Văn An" } })
    fireEvent.click(screen.getByRole("button", { name: "Gửi mã xác nhận" }))
    await waitFor(() => expect(mockSendCode).toHaveBeenCalledWith("tok"))
    expect(await screen.findByText(/Đã gửi mã tới/)).toBeInTheDocument()
  })

  it("email đã có tài khoản: không hỏi họ tên", async () => {
    mockPreview.mockResolvedValue({ ...invite, has_account: true })
    render(<InviteScreen token="tok" />)
    await screen.findByText(/Tham gia Cửa hàng An/)
    await screen.findByRole("button", { name: "Gửi mã xác nhận" })
    expect(screen.queryByLabelText("Họ tên của bạn")).toBeNull()
  })
})
