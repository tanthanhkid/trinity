import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { PlatformAdminScreen } from "@/app/platform-admin/_components/platform-admin-screen"

type Call = { method: string; url: string; body: unknown }

const USERS = {
  data: [
    {
      user_id: 1,
      email: "an@example.test",
      plan: "free",
      enabled: true,
      effective_plan: "free",
      created_at: "2026-11-01T00:00:00Z",
      company_count: 1,
      contacts_total: 7,
      companies: [{ id: 5, name: "Cty An", contacts: 7 }],
    },
    {
      user_id: 2,
      email: "binh@example.test",
      plan: "pro",
      enabled: false,
      effective_plan: "free",
      created_at: "2026-11-02T00:00:00Z",
      company_count: 0,
      contacts_total: 0,
      companies: [],
    },
  ],
  total: 60,
  page: 1,
  per_page: 25,
}

const ORGS = {
  data: [
    {
      org_id: 5,
      name: "Cty An",
      status: "active",
      created_at: "2026-11-01T00:00:00Z",
      owner_email: "an@example.test",
      plan: "free",
      plan_label: "Free",
      source: "owner",
      override: null,
      owner_plan: "free",
      plan_expires_at: null,
      expired: false,
      users: 2,
      max_users: 3,
      contacts: 7,
      max_contacts: 50,
    },
    {
      org_id: 6,
      name: "Cty Bình",
      status: "active",
      created_at: "2026-11-02T00:00:00Z",
      owner_email: "binh@example.test",
      plan: "pro",
      plan_label: "Pro",
      source: "override",
      override: "pro",
      owner_plan: "free",
      plan_expires_at: null,
      expired: false,
      users: 4,
      max_users: 30,
      contacts: 10,
      max_contacts: 5000,
    },
  ],
  total: 2,
  page: 1,
  per_page: 25,
}

let calls: Call[]
let loggedIn: boolean
let passwordOn = false

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

beforeEach(() => {
  calls = []
  loggedIn = false
  passwordOn = false
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET"
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, url, body })
      if (url.endsWith("/me")) return loggedIn ? json(200, { email: "quan-tri@example.test" }) : json(401, { message: "Cần đăng nhập quản trị nền tảng" })
      if (url.endsWith("/methods")) return passwordOn ? json(200, { otp: true, password: true }) : json(404, {})
      if (url.endsWith("/password/login")) {
        if (body.password !== "mat-khau-thu") return json(401, { message: "Email hoặc mật khẩu không đúng." })
        loggedIn = true
        return json(200, { email: body.email })
      }
      if (url.endsWith("/otp/request")) return json(200, { message: "Nếu email này thuộc danh sách quản trị, mã đăng nhập đã được gửi tới hộp thư." })
      if (url.endsWith("/otp/verify")) {
        if (body.code !== "12345678") return json(401, { message: "Mã không đúng hoặc đã hết hạn. Hãy gửi mã mới." })
        loggedIn = true
        return json(200, { email: body.email })
      }
      if (url.includes("/orgs/plan")) return json(200, { org_id: body.org_id, override: body.plan, plan: body.plan ?? "free", plan_label: "x", source: body.plan ? "override" : "owner" })
      if (url.includes("/orgs")) return json(200, ORGS)
      if (url.includes("/users/plan")) return json(200, { email: body.email, plan: body.plan ?? "free", enabled: body.enabled ?? true, effective_plan: body.plan ?? "free", plan_expires_at: body.expires_at ?? null, expired: false, previous: { plan: "free", enabled: true } })
      if (url.includes("/users")) return json(200, USERS)
      if (url.endsWith("/logout")) {
        loggedIn = false
        return json(200, { ok: true })
      }
      return json(404, {})
    }),
  )
})

afterEach(() => vi.unstubAllGlobals())

describe("/platform-admin", () => {
  it("chưa có phiên: hiện đăng nhập, sai mã báo lỗi, đúng mã vào danh sách", async () => {
    render(<PlatformAdminScreen />)
    fireEvent.change(await screen.findByLabelText("Email quản trị"), { target: { value: "quan-tri@example.test" } })
    fireEvent.click(screen.getByRole("button", { name: "Gửi mã" }))
    expect(await screen.findByText(/đã được gửi tới hộp thư/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText("Mã 8 số"), { target: { value: "00000000" } })
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("Mã không đúng")
        fireEvent.change(screen.getByLabelText("Mã 8 số"), { target: { value: "12345678" } })
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }))
    expect(await screen.findByText("an@example.test")).toBeInTheDocument()
    expect(calls.every((c) => c.url.startsWith("/api/v1/platform-admin/"))).toBe(true)
  })

  it("có phiên: liệt kê, đổi gói, bật tắt, tìm, phân trang, đăng xuất", async () => {
    loggedIn = true
    render(<PlatformAdminScreen />)
    expect(await screen.findByText("an@example.test")).toBeInTheDocument()
    expect(screen.getByText("Cty An: 7")).toBeInTheDocument()
    expect(screen.getByText("về Free")).toBeInTheDocument() // Pro đang tắt
    expect(screen.getByText("60 người dùng")).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText("Gói của an@example.test"), { target: { value: "pro" } })
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && JSON.stringify(c.body) === JSON.stringify({ email: "an@example.test", plan: "pro" }))).toBe(true))

    fireEvent.click(screen.getByLabelText("Bật gói của binh@example.test"))
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && JSON.stringify(c.body) === JSON.stringify({ email: "binh@example.test", enabled: true }))).toBe(true))

    fireEvent.change(screen.getByLabelText("Tìm theo email"), { target: { value: "an@" } })
    fireEvent.click(screen.getByRole("button", { name: "Tìm" }))
    await waitFor(() => expect(calls.some((c) => c.url.includes("q=an%40"))).toBe(true))

    fireEvent.click(screen.getByRole("button", { name: "Sau" }))
    await waitFor(() => expect(calls.some((c) => c.url.includes("page=2"))).toBe(true))

    fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }))
    expect(await screen.findByLabelText("Email quản trị")).toBeInTheDocument()
    expect(within(document.body).queryByText("an@example.test")).toBeNull()
  })

  it("đặt và xoá hạn gói của người dùng", async () => {
    loggedIn = true
    render(<PlatformAdminScreen />)
    await screen.findByText("an@example.test")
    fireEvent.change(screen.getByLabelText("Hạn gói của an@example.test"), { target: { value: "2027-03-31" } })
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && (x.body as { expires_at?: string }).expires_at)
      expect(c?.body).toMatchObject({ email: "an@example.test" })
      expect(new Date((c!.body as { expires_at: string }).expires_at).getFullYear()).toBe(2027)
    })
    // Nút xoá hạn hiện khi đã có hạn.
    fireEvent.click(await screen.findByRole("button", { name: "Xoá hạn gói của an@example.test" }).catch(() => screen.getByLabelText("Xoá hạn gói của an@example.test")))
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && JSON.stringify(c.body) === JSON.stringify({ email: "an@example.test", expires_at: null }))).toBe(true))
  })

  it("tab Công ty: gói thực tế, người dùng x/y, đặt và xoá ghi đè", async () => {
    loggedIn = true
    render(<PlatformAdminScreen />)
    await screen.findByText("an@example.test")
    fireEvent.click(screen.getByRole("tab", { name: "Công ty" }))
    expect(await screen.findByText("Cty Bình")).toBeInTheDocument()
    const rows = screen.getAllByTestId("org-row")
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText("2 / 3")).toBeInTheDocument()
    expect(within(rows[0]).getByText("theo gói của chủ")).toBeInTheDocument()
    expect(within(rows[1]).getByText("ghi đè theo công ty")).toBeInTheDocument()
    expect(within(rows[1]).getByText("4 / 30")).toBeInTheDocument()
    expect(screen.getByText("2 công ty")).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText("Ghi đè gói của Cty An"), { target: { value: "enterprise" } })
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && JSON.stringify(c.body) === JSON.stringify({ org_id: 5, plan: "enterprise" }))).toBe(true))
    fireEvent.click(screen.getByLabelText("Xoá ghi đè gói của Cty Bình"))
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && JSON.stringify(c.body) === JSON.stringify({ org_id: 6, plan: null }))).toBe(true))
    // Chỉ công ty đã có ghi đè mới có nút xoá.
    expect(screen.queryByLabelText("Xoá ghi đè gói của Cty An")).toBeNull()

    fireEvent.change(screen.getByLabelText("Tìm theo tên công ty"), { target: { value: "bình" } })
    fireEvent.click(screen.getByRole("button", { name: "Tìm" }))
    await waitFor(() => expect(calls.some((c) => c.url.includes("/orgs?") && c.url.includes("q="))).toBe(true))
  })

  it("máy chủ bật mật khẩu: form email + mật khẩu hiện sẵn, sai báo lỗi chung, đúng vào danh sách, vẫn chuyển được sang mã email", async () => {
    passwordOn = true
    render(<PlatformAdminScreen />)
    fireEvent.change(await screen.findByLabelText("Mật khẩu"), { target: { value: "sai" } })
    fireEvent.change(screen.getByLabelText("Email quản trị"), { target: { value: "quan-tri@example.test" } })
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("Email hoặc mật khẩu không đúng")
    fireEvent.click(screen.getByRole("button", { name: "Dùng mã gửi qua email" }))
    expect(await screen.findByRole("button", { name: "Gửi mã" })).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Dùng mật khẩu" }))
    fireEvent.change(await screen.findByLabelText("Mật khẩu"), { target: { value: "mat-khau-thu" } })
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }))
    expect(await screen.findByText("an@example.test")).toBeInTheDocument()
  })

  it("máy chủ tắt mật khẩu: không có ô mật khẩu", async () => {
    render(<PlatformAdminScreen />)
    await screen.findByLabelText("Email quản trị")
    expect(screen.queryByLabelText("Mật khẩu")).toBeNull()
    expect(screen.queryByRole("button", { name: "Dùng mật khẩu" })).toBeNull()
  })

  it("không có chữ kỹ thuật trên màn đăng nhập", async () => {
    const { container } = render(<PlatformAdminScreen />)
    await screen.findByLabelText("Email quản trị")
    expect(container.textContent).not.toMatch(/\b(MCP|API|OAuth|token|plugin|server)\b/i)
  })
})
