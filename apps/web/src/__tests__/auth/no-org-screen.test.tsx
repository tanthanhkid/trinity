import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import type { NoOrgOverview } from "@/lib/auth-api"

const replace = vi.fn()
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace }) }))

const mockOverview = vi.fn()
const mockAccept = vi.fn()
const mockCreate = vi.fn()
const mockLogout = vi.fn()
vi.mock("@/lib/auth-api", () => ({
  getNoOrgOverview: () => mockOverview(),
  acceptPendingInvitation: (id: number) => mockAccept(id),
  createFirstOrg: (n: string) => mockCreate(n),
  logoutNoOrg: (c: () => void) => mockLogout(c),
}))

const mockEnter = vi.fn()
vi.mock("@/lib/org-api", () => ({
  enterOrgSession: (r: unknown) => mockEnter(r),
  createOrg: vi.fn(),
  enterNoOrgSession: vi.fn(),
  exitOrgKeepingSession: vi.fn(),
  leaveOrg: vi.fn(),
}))

const storeState = {
  _hasHydrated: true,
  accessToken: "t" as string | null,
  noOrg: true,
  user: { id: 9, email: "an@example.com", full_name: "An" },
  clearAuth: vi.fn(),
}
vi.mock("@/store/auth", () => ({ useAuthStore: (sel: (s: unknown) => unknown) => sel(storeState) }))
vi.mock("@/hooks/use-app-shell", () => ({ useAppDocumentTheme: () => {} }))
vi.mock("@/lib/app-font", () => ({ appFont: { variable: "" } }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@/app/login/_components/login-brand-panel", () => ({ LoginBrandPanel: () => null }))
vi.mock("@/components/app-shell/hover-link", () => ({ HoverLink: (p: { href: string; children: React.ReactNode }) => <a href={p.href}>{p.children}</a> }))

import { NoOrgScreen, companyAllowance } from "@/app/chua-co-cong-ty/_components/no-org-screen"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

function overview(over: Partial<NoOrgOverview> = {}): NoOrgOverview {
  return {
    user: { id: 9, email: "an@example.com", full_name: "An", avatar_url: null },
    plan: { plan: "free", label: "Miễn phí", company_limit: 1, owned_companies: 0 },
    can_create: true,
    companies_left: 1,
    locked_org: null,
    invitations: [],
    ...over,
  }
}

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <NoOrgScreen />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  storeState.accessToken = "t"
  storeState.noOrg = true
})

describe("màn «Chưa có công ty»", () => {
  it("hiện tài khoản, gói còn tạo được mấy công ty và nút Tạo công ty", async () => {
    mockOverview.mockResolvedValue(overview())
    renderScreen()
    expect(await screen.findByText("Bạn chưa thuộc công ty nào")).toBeTruthy()
    expect((await screen.findByTestId("no-org-allowance")).textContent).toBe("Gói Miễn phí: bạn tạo được thêm 1 công ty.")
    expect((screen.getByRole("button", { name: /tạo công ty/i }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByText(/Chưa có lời mời nào gửi tới an@example.com/)).toBeTruthy()
  })

  it("hết chỗ theo gói ⇒ tắt nút Tạo và nói rõ vì sao", async () => {
    mockOverview.mockResolvedValue(overview({ can_create: false, companies_left: 0, plan: { plan: "free", label: "Miễn phí", company_limit: 1, owned_companies: 1 } }))
    renderScreen()
    expect(await screen.findByText(/chỉ cho làm chủ 1 công ty/)).toBeTruthy()
    expect((screen.getByRole("button", { name: /tạo công ty/i }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("bị quản trị khoá ⇒ nói đúng câu «đang bị quản trị công ty X tạm khoá»", async () => {
    mockOverview.mockResolvedValue(overview({ locked_org: "Cửa hàng An" }))
    renderScreen()
    const alert = await screen.findByRole("alert")
    expect(alert.textContent).toContain("Bạn đang bị quản trị công ty Cửa hàng An tạm khoá")
  })

  it("nhận lời mời ⇒ vào công ty đó bằng phiên công ty", async () => {
    mockOverview.mockResolvedValue(
      overview({ invitations: [{ id: 5, org_id: 2, org_name: "Công ty B", role_name: "Thành viên", invited_by_name: "Bình", expires_at: "2030-01-01T00:00:00Z" }] }),
    )
    const session = { tokens: { accessToken: "a", refreshToken: "r" }, user: { id: 9 } }
    mockAccept.mockResolvedValue(session)
    renderScreen()
    expect(await screen.findByText("Công ty B")).toBeTruthy()
    expect(screen.getByText(/Bình mời bạn làm thành viên/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Nhận lời mời" }))
    await waitFor(() => expect(mockEnter).toHaveBeenCalledWith(session))
    expect(mockAccept).toHaveBeenCalledWith(5)
  })

  it("Tạo công ty mở hộp thoại và tạo bằng đường «chưa có công ty»", async () => {
    mockOverview.mockResolvedValue(overview())
    const session = { tokens: { accessToken: "a", refreshToken: "r" }, user: { id: 9 } }
    mockCreate.mockResolvedValue(session)
    renderScreen()
    fireEvent.click(await screen.findByRole("button", { name: /tạo công ty/i }))
    fireEvent.change(await screen.findByLabelText("Tên tổ chức"), { target: { value: "Cửa hàng mới" } })
    fireEvent.click(screen.getByRole("button", { name: "Tạo tổ chức" }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalledWith("Cửa hàng mới"))
    await waitFor(() => expect(mockEnter).toHaveBeenCalledWith(session))
  })

  it("chưa đăng nhập ⇒ về /login; đang có công ty ⇒ về /dashboard", async () => {
    mockOverview.mockResolvedValue(overview())
    storeState.accessToken = null
    const first = renderScreen()
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"))
    first.unmount()
    storeState.accessToken = "t"
    storeState.noOrg = false
    renderScreen()
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/dashboard"))
    expect(mockOverview).not.toHaveBeenCalled()
  })

  it("Đăng xuất gọi đăng xuất của phiên «chưa có công ty»", async () => {
    mockOverview.mockResolvedValue(overview())
    mockLogout.mockResolvedValue(undefined)
    Object.defineProperty(window, "location", { value: { assign: vi.fn(), pathname: "/chua-co-cong-ty" }, writable: true })
    renderScreen()
    fireEvent.click(await screen.findByRole("button", { name: /đăng xuất/i }))
    await waitFor(() => expect(mockLogout).toHaveBeenCalled())
  })
})

describe("companyAllowance", () => {
  it("gói không giới hạn đã chạm trần cứng", () => {
    expect(companyAllowance({ plan: { plan: "enterprise", label: "Doanh nghiệp", company_limit: null, owned_companies: 20 }, can_create: false, companies_left: 0 })).toMatch(/tối đa/)
  })
})
