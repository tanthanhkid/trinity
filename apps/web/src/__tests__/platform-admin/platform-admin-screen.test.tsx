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
      if (url.includes("/users/plan")) return json(200, { email: body.email, plan: body.plan ?? "free", enabled: body.enabled ?? true, effective_plan: body.plan ?? "free", previous: { plan: "free", enabled: true } })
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
