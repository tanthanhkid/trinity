/** Máy chủ tắt AI agent (`INTEGRATIONS_MCP_ENABLED`, `mcp_url` null): web ẩn mọi chỗ AI, URL của tính năng AI về Tổng quan. */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, renderHook, screen } from "@testing-library/react"

const h = vi.hoisted(() => ({
  mcpUrl: null as string | null,
  loading: false,
  pathname: "/dashboard",
  search: "",
  replace: vi.fn(),
}))
vi.mock("@/hooks/use-setup-status", () => ({
  useSetupStatus: () => ({ data: h.loading ? undefined : { mcp_url: h.mcpUrl }, isLoading: h.loading, status: "da_dung" }),
}))
vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useSearchParams: () => new URLSearchParams(h.search),
  useRouter: () => ({ replace: h.replace, push: vi.fn() }),
}))
vi.mock("@/components/ai-actions/ai-action-sheet", () => ({ AI_ACTION_PARAM: "ai_action", AiActionSheet: () => <div data-testid="ai-sheet" /> }))
vi.mock("@/lib/rbac", () => ({ usePermissions: () => ({ can: () => true, canAny: () => true }) }))
vi.mock("@/hooks/use-org-features", async () => {
  const { resolveOrgFeatures } = await import("@trinity/rbac")
  return { useOrgFeatures: () => ({ features: resolveOrgFeatures(undefined), isResolved: true, isLoading: false }) }
})

import { AiAgentGate, aiAgentFallback, isAiAgentLocation } from "@/components/ai-agent-gate"
import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { useAgentStore, useScreenAgent, type ScreenAgentDef } from "@/components/fb/screen-agent"
import { OnboardingChecklist } from "@/app/(dashboard)/bat-dau/_components/onboarding-checklist"

const AGENT: ScreenAgentDef = { name: "Khách hàng", role: "r", actions: [], asks: [], can: [], limits: [] }

beforeEach(() => {
  h.mcpUrl = null
  h.loading = false
  h.pathname = "/dashboard"
  h.search = ""
  h.replace.mockReset()
  useAgentStore.setState({ def: null, open: false })
})

describe("cờ AI agent phía web", () => {
  it("mcp_url null / chưa tải ⇒ tắt; có mcp_url ⇒ bật", () => {
    expect(renderHook(() => useAiAgentEnabled()).result.current).toBe(false)
    h.loading = true
    expect(renderHook(() => useAiAgentEnabled()).result.current).toBe(false)
    h.loading = false
    h.mcpUrl = "https://crm.example.vn/api/v1/mcp"
    expect(renderHook(() => useAiAgentEnabled()).result.current).toBe(true)
  })

  it("địa chỉ thuộc tính năng AI", () => {
    const at = (p: string, q = "") => isAiAgentLocation(p, new URLSearchParams(q))
    expect(at("/connections", "muc=ai")).toBe(true)
    expect(at("/dashboard", "ai_action=12")).toBe(true)
    expect(at("/connections", "muc=facebook")).toBe(false)
    expect(at("/ai-actions-x")).toBe(false)
    expect(at("/dashboard")).toBe(false)
    expect(aiAgentFallback("/connections", new URLSearchParams("muc=ai"))).toBe("/dashboard")
    expect(aiAgentFallback("/contacts", new URLSearchParams("ai_action=3"))).toBe("/contacts")
    expect(aiAgentFallback("/bat-dau", new URLSearchParams("ai_action=3&a=1"), "#ket-noi")).toBe("/bat-dau?a=1#ket-noi")
  })
})

describe("<AiAgentGate>", () => {
  it("tắt + gõ thẳng /connections?muc=ai ⇒ về Tổng quan, không gắn khay AI", () => {
    h.pathname = "/connections"
    h.search = "muc=ai"
    render(<AiAgentGate />)
    expect(h.replace).toHaveBeenCalledWith("/dashboard")
    expect(screen.queryByTestId("ai-sheet")).toBeNull()
  })

  it("tắt + ?ai_action= ⇒ về Tổng quan", () => {
    h.search = "ai_action=5"
    render(<AiAgentGate />)
    expect(h.replace).toHaveBeenCalledWith("/dashboard")
  })

  it("tắt + trang thường mang ?ai_action= ⇒ ở lại trang, chỉ bỏ tham số", () => {
    h.pathname = "/contacts"
    h.search = "ai_action=5&q=an"
    render(<AiAgentGate />)
    expect(h.replace).toHaveBeenCalledWith("/contacts?q=an")
  })

  it("còn đang đọc /setup/status ⇒ không chuyển (máy chủ có thể đang bật)", () => {
    h.loading = true
    h.pathname = "/connections"
    h.search = "muc=ai"
    render(<AiAgentGate />)
    expect(h.replace).not.toHaveBeenCalled()
  })

  it("bật ⇒ gắn khay, không chuyển", () => {
    h.mcpUrl = "https://crm.example.vn/api/v1/mcp"
    h.search = "ai_action=5"
    render(<AiAgentGate />)
    expect(screen.getByTestId("ai-sheet")).toBeTruthy()
    expect(h.replace).not.toHaveBeenCalled()
  })
})

describe("«Nhờ Agent…» và onboarding khi tắt", () => {
  it("useScreenAgent: tắt ⇒ màn không khai agent (không có nút ⌘J); bật ⇒ khai như cũ", () => {
    renderHook(() => useScreenAgent(AGENT))
    expect(useAgentStore.getState().def).toBeNull()
    h.mcpUrl = "https://crm.example.vn/api/v1/mcp"
    renderHook(() => useScreenAgent(AGENT))
    expect(useAgentStore.getState().def?.name).toBe("Khách hàng")
  })

  it("OnboardingChecklist ai=false: bỏ bước nối AI / nhờ AI dựng, không nút chép câu mẫu, không chữ AI", () => {
    const { container } = render(<OnboardingChecklist progress={undefined} ai={false} />)
    expect(screen.queryByTestId("step-ai")).toBeNull()
    expect(screen.queryByTestId("step-build")).toBeNull()
    expect(screen.getByTestId("step-data")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Chép câu mẫu/ })).toBeNull()
    expect(container.textContent ?? "").not.toMatch(/\bAI\b|Claude/)
  })
})

describe("tên/mô tả phân hệ khi tắt", () => {
  it("không còn nhắc trợ lý AI; bật thì giữ bản gốc", async () => {
    const { orgFeatureText } = await import("@/lib/org-feature-text")
    const { ORG_FEATURE_KEYS, ORG_FEATURES } = await import("@trinity/rbac")
    for (const k of ORG_FEATURE_KEYS) {
      const t = orgFeatureText(k, false)
      expect(`${t.label} ${t.description}`, k).not.toMatch(/\bAI\b/)
      expect(orgFeatureText(k, true)).toEqual({ label: ORG_FEATURES[k].label, description: ORG_FEATURES[k].description })
    }
  })
})
