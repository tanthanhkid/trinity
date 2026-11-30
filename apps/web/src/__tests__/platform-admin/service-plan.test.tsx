import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { AxiosError, type AxiosResponse } from "axios"
import { SettingsServicePlan } from "@/app/(dashboard)/settings/_components/org/settings-service-plan"
import { describeError } from "@/lib/error-messages"
import { daysUntil, planLimitKind, usagePercent, usageText, type ServicePlan } from "@/lib/service-plan"

const free: ServicePlan = {
  plan: "free",
  label: "Free",
  source: "owner",
  owner_email: "chu@example.com",
  expires_at: null,
  expired: false,
  limits: { companies: 1, contacts_per_company: 50, users_per_company: 3 },
  usage: { contacts: 37, users: 2 },
  missing_features: [
    { key: "ai_briefing", label: "Bản tin sáng/chiều" },
    { key: "lead_scoring", label: "Chấm điểm khách tiềm năng" },
  ],
}

function http403(error: string, message: string) {
  const err = new AxiosError("Forbidden", "ERR_BAD_REQUEST", undefined, undefined, {
    status: 403,
    data: { statusCode: 403, error, message },
  } as AxiosResponse)
  return err
}

describe("gói dịch vụ: hiển thị trong Cài đặt", () => {
  it("bản tự cài (limits_enabled=false): ẩn thẻ gói, không hiện x / 50", () => {
    const { container } = render(<SettingsServicePlan plan={{ ...free, limits_enabled: false }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it("máy chủ cũ không trả limits_enabled: coi như bật, vẫn hiện thẻ gói", () => {
    render(<SettingsServicePlan plan={free} />)
    expect(screen.getByTestId("service-plan")).toBeInTheDocument()
  })

  it("Free: hiện 37 / 50, thanh tiến độ, số công ty tối đa", () => {
    render(<SettingsServicePlan plan={free} />)
    expect(screen.getByTestId("service-plan")).toHaveTextContent("Free")
    expect(screen.getByText("37 / 50")).toBeInTheDocument()
    expect(screen.getByRole("progressbar", { name: "Khách hàng của công ty" })).toHaveAttribute("aria-valuenow", "74")
    expect(screen.getByText(/tối đa 1/)).toBeInTheDocument()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("đủ trần: báo thân thiện, khách cũ vẫn dùng được", () => {
    render(<SettingsServicePlan plan={{ ...free, usage: { contacts: 50, users: 2 } }} />)
    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent("Công ty đã đủ 50 khách hàng của gói Free")
    expect(alert).toHaveTextContent("nâng gói")
  })

  it("Enterprise: không giới hạn, không nhắc nâng gói", () => {
    const plan: ServicePlan = {
      ...free,
      plan: "enterprise",
      label: "Enterprise",
      limits: { companies: null, contacts_per_company: null, users_per_company: null },
      usage: { contacts: 12345, users: 40 },
      missing_features: [],
    }
    render(<SettingsServicePlan plan={plan} />)
    expect(screen.getByText("12.345 / không giới hạn")).toBeInTheDocument()
    expect(screen.getByText("40 / không giới hạn")).toBeInTheDocument()
    expect(screen.queryByRole("progressbar")).toBeNull()
    expect(screen.queryByText(/nâng gói/)).toBeNull()
  })

  it("gói của chủ hết hạn: nói rõ đang áp hạn mức Free, dữ liệu giữ", () => {
    render(<SettingsServicePlan plan={{ ...free, expired: true, expires_at: "2026-01-01T00:00:00Z" }} />)
    expect(screen.getByRole("status")).toHaveTextContent("đã hết hạn")
    expect(screen.getByRole("status")).toHaveTextContent("Dữ liệu vẫn giữ")
  })

  it("một thẻ duy nhất: tên gói, chủ gói, người dùng x/y và tính năng chưa có", () => {
    render(<SettingsServicePlan plan={free} />)
    expect(screen.getAllByTestId("service-plan")).toHaveLength(1)
    expect(screen.getByTestId("plan-source")).toHaveTextContent("chu@example.com")
    expect(screen.getByText("2 / 3")).toBeInTheDocument()
    expect(screen.getByTestId("plan-missing")).toHaveTextContent("Bản tin sáng/chiều, Chấm điểm khách tiềm năng")
  })

  it("gói riêng của công ty (ghi đè): không nói theo chủ sở hữu", () => {
    render(<SettingsServicePlan plan={{ ...free, plan: "custom", label: "Tuỳ biến", source: "override", owner_email: null }} />)
    expect(screen.getByTestId("plan-source")).toHaveTextContent("Gói riêng theo thoả thuận")
    expect(screen.queryByText(/nâng gói/)).toBeNull()
  })

  it("hạn còn 3 ngày: cảnh báo; còn 30 ngày: chỉ hiện ngày hạn", () => {
    const now = new Date("2026-12-01T00:00:00Z")
    const { unmount } = render(<SettingsServicePlan plan={{ ...free, expires_at: "2026-12-04T00:00:00Z" }} now={now} />)
    expect(screen.getByText(/Gói sắp hết hạn, còn 3 ngày/)).toBeInTheDocument()
    unmount()
    render(<SettingsServicePlan plan={{ ...free, expires_at: "2026-12-31T00:00:00Z" }} now={now} />)
    expect(screen.queryByText(/sắp hết hạn/)).toBeNull()
    expect(screen.getByTestId("plan-expiry")).toBeInTheDocument()
  })

  it("đang vượt hạn mức người dùng (sau hạ gói): báo vượt, không nói gỡ ai", () => {
    render(<SettingsServicePlan plan={{ ...free, usage: { contacts: 10, users: 5 } }} />)
    expect(screen.getByRole("alert")).toHaveTextContent("đang vượt hạn mức người dùng: 5/3")
    expect(screen.getByRole("alert")).toHaveTextContent("Không ai bị gỡ")
  })

  it("không dùng thuật ngữ kỹ thuật với người dùng", () => {
    const { container } = render(<SettingsServicePlan plan={free} />)
    expect(container.textContent).not.toMatch(/\b(MCP|API|OAuth|token|plugin|server)\b/i)
  })
})

describe("gói dịch vụ: máy chủ không đếm khách (usage.contacts = null)", () => {
  it("hiện 'không giới hạn', không NaN và không báo đầy", () => {
    render(<SettingsServicePlan plan={{ ...free, usage: { contacts: null, users: null } }} />)
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.queryByText(/NaN/)).toBeNull()
    expect(screen.getAllByText("không giới hạn").length).toBeGreaterThan(0)
  })

  it("máy chủ đếm dừng ở trần + 1: hiển thị không vượt trần (50 / 50)", () => {
    render(<SettingsServicePlan plan={{ ...free, usage: { contacts: 51, users: 2 } }} />)
    expect(screen.getByText("50 / 50")).toBeTruthy()
    expect(screen.getByRole("alert")).toBeTruthy()
  })
})

describe("gói dịch vụ: lỗi chạm trần", () => {
  it("nhận diện mã plan_limit_* của máy chủ", () => {
    expect(planLimitKind(http403("plan_limit_contacts", "x"))).toBe("contacts")
    expect(planLimitKind(http403("plan_limit_companies", "x"))).toBe("companies")
    expect(planLimitKind(http403("Forbidden", "x"))).toBeNull()
    expect(planLimitKind(new Error("x"))).toBeNull()
  })

  it("thông báo cho người dùng là câu tiếng Việt của máy chủ", () => {
    const msg = "Gói Free chỉ được 1 công ty, nâng gói để tạo thêm."
    expect(describeError(http403("plan_limit_companies", msg), "Không tạo được công ty")).toBe(msg)
  })

  it("đếm ngày tới hạn", () => {
    const now = new Date("2026-12-01T00:00:00Z")
    expect(daysUntil(null, now)).toBeNull()
    expect(daysUntil("2026-12-04T00:00:00Z", now)).toBe(3)
    expect(daysUntil("2026-11-30T00:00:00Z", now)).toBe(-1)
  })

  it("tính phần trăm và chữ mức dùng", () => {
    expect(usagePercent(25, 50)).toBe(50)
    expect(usagePercent(80, 50)).toBe(100)
    expect(usagePercent(5, null)).toBe(0)
    expect(usagePercent(1, 0)).toBe(100)
    expect(usageText(5000, null)).toBe("5.000 / không giới hạn")
  })
})
