import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { AxiosError, type AxiosResponse } from "axios"
import { SettingsServicePlan } from "@/app/(dashboard)/settings/_components/org/settings-service-plan"
import { describeError } from "@/lib/error-messages"
import { planLimitKind, usagePercent, usageText, type ServicePlan } from "@/lib/service-plan"

const free: ServicePlan = {
  plan: "free",
  enabled: true,
  effective_plan: "free",
  label: "Free",
  limits: { companies: 1, contacts_per_company: 50 },
  usage: { contacts: 37 },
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
    render(<SettingsServicePlan plan={{ ...free, usage: { contacts: 50 } }} />)
    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent("Công ty đã đủ 50 khách hàng của gói Free")
    expect(alert).toHaveTextContent("nâng gói")
  })

  it("Enterprise: không giới hạn, không nhắc nâng gói", () => {
    const plan: ServicePlan = {
      plan: "enterprise",
      enabled: true,
      effective_plan: "enterprise",
      label: "Enterprise",
      limits: { companies: null, contacts_per_company: null },
      usage: { contacts: 12345 },
    }
    render(<SettingsServicePlan plan={plan} />)
    expect(screen.getByText("12.345 / không giới hạn")).toBeInTheDocument()
    expect(screen.queryByRole("progressbar")).toBeNull()
    expect(screen.queryByText(/nâng gói/)).toBeNull()
  })

  it("gói Pro bị tắt: nói rõ đang áp hạn mức Free", () => {
    render(<SettingsServicePlan plan={{ ...free, plan: "pro", enabled: false }} />)
    expect(screen.getByRole("status")).toHaveTextContent("đang tạm tắt")
  })

  it("không dùng thuật ngữ kỹ thuật với người dùng", () => {
    const { container } = render(<SettingsServicePlan plan={free} />)
    expect(container.textContent).not.toMatch(/\b(MCP|API|OAuth|token|plugin|server)\b/i)
  })
})

describe("gói dịch vụ: máy chủ không đếm khách (usage.contacts = null)", () => {
  it("hiện 'không giới hạn', không NaN và không báo đầy", () => {
    render(<SettingsServicePlan plan={{ ...free, usage: { contacts: null } }} />)
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.queryByText(/NaN/)).toBeNull()
    expect(screen.getAllByText("không giới hạn").length).toBeGreaterThan(0)
  })

  it("máy chủ đếm dừng ở trần + 1: hiển thị không vượt trần (50 / 50)", () => {
    render(<SettingsServicePlan plan={{ ...free, usage: { contacts: 51 } }} />)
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

  it("tính phần trăm và chữ mức dùng", () => {
    expect(usagePercent(25, 50)).toBe(50)
    expect(usagePercent(80, 50)).toBe(100)
    expect(usagePercent(5, null)).toBe(0)
    expect(usagePercent(1, 0)).toBe(100)
    expect(usageText(5000, null)).toBe("5.000 / không giới hạn")
  })
})
