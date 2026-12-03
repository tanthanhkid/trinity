import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"

let canAdmin = true
vi.mock("@/lib/rbac", () => ({ usePermissions: () => ({ can: () => canAdmin, grants: {} }) }))
vi.mock("@/hooks/use-setup-status", () => ({
  useSetupStatus: () => ({ status: "chua_dung", isLoading: false, data: { status: "chua_dung", mcp_url: null, can_build: true, ai_connected: false, ai_connected_anyone: false } }),
  useCompleteSetup: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock("@/hooks/ai-actions/use-ai-actions", () => ({ useAiActionsPendingCount: () => ({ data: 0 }) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }))
vi.mock("@/components/onboarding-wizard/agent-connect", () => ({ AgentConnect: () => null }))
vi.mock("@/hooks/use-onboarding", () => ({ useOnboarding: () => ({ data: undefined }), useMarkOnboardingSeen: () => ({ mutate: vi.fn(), isIdle: true }) }))
vi.mock("@/app/(dashboard)/bat-dau/_components/onboarding-intro", () => ({ OnboardingIntro: () => null }))
vi.mock("@/app/(dashboard)/bat-dau/_components/onboarding-checklist", () => ({ OnboardingChecklist: () => null }))

import { BatDauScreen } from "@/app/(dashboard)/bat-dau/_components/bat-dau-screen"

describe("Bắt đầu khi máy chủ tắt AI agent (INTEGRATIONS_MCP_ENABLED)", () => {
  beforeEach(() => { canAdmin = true })
  it("không còn khối Kết nối AI, câu mẫu cho trợ lý AI, link Hoạt động AI — kể cả quản trị viên", () => {
    const { container } = render(<BatDauScreen />)
    expect(container.querySelector("#ket-noi-ai")).toBeNull()
    expect(screen.queryByTestId("mcp-off-admin")).toBeNull()
    expect(screen.queryByTestId("mcp-off-user")).toBeNull()
    const text = container.textContent ?? ""
    expect(text).not.toMatch(/\bAI\b|Claude|INTEGRATIONS_/)
    expect(text).toContain("Hệ thống đang trống")
  })
  it("người dùng thường: cũng không thấy gì về AI", () => {
    canAdmin = false
    const { container } = render(<BatDauScreen />)
    expect(container.textContent ?? "").not.toMatch(/\bAI\b/)
  })
})
