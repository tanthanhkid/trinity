import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"

let storeState: Record<string, unknown> = {}
vi.mock("@/store/auth", () => ({ useAuthStore: (sel: (s: unknown) => unknown) => sel(storeState) }))
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ isLoading: false }) }))
const idle = { data: undefined, isError: false, isLoading: true }
vi.mock("@/app/(dashboard)/settings/_components/integrations/use-facebook", () => ({ useFacebookStatus: () => idle, useFacebookPages: () => idle }))
vi.mock("@/app/(dashboard)/settings/_components/integrations/zalo-oa/use-zalo-oa", () => ({
  useZaloOaStatus: () => ({ data: { configured: true, connected: false, status: "disconnected" }, isError: false }),
}))
vi.mock("@/app/(dashboard)/settings/_components/integrations/use-ai-connections", () => ({ useAiConnections: () => ({ data: [], isError: false }) }))
vi.mock("@/app/(dashboard)/settings/_components/integrations/use-webhooks", () => ({
  useInboundSources: () => ({ data: [], isError: false }),
  useWebhookEndpoints: () => ({ data: [], isError: false }),
}))

import { IntegrationsOverview } from "@/app/(dashboard)/settings/_components/integrations/integrations-overview"

function setRole(role: "owner" | "admin" | "member") {
  storeState = { role, isAdmin: role !== "member", isOwner: role === "owner" }
}
const visible = new Set(["facebook", "zalo-oa", "ai"] as const)
const view = () => render(<IntegrationsOverview visible={visible as never} status={{ webhooks_enabled: true, mcp_enabled: true } as never} open={() => {}} auditVisible={false} />)

beforeEach(() => setRole("member"))

describe("Kết nối: nút kết nối cấp tổ chức", () => {
  it("Thành viên không thấy «Kết nối» của Fanpage/Zalo OA (chỉ «Mở»); trợ lý AI của chính mình vẫn kết nối được", () => {
    view()
    expect(within("conn-zalo-oa")).toHaveTextContent("Mở")
    expect(within("conn-zalo-oa")).not.toHaveTextContent("Kết nối Zalo")
    expect(within("conn-facebook")).toHaveTextContent("Mở")
    expect(within("conn-ai")).toHaveTextContent("Kết nối")
  })
  it("Quản trị viên vẫn thấy «Kết nối»", () => {
    setRole("admin")
    view()
    expect(within("conn-zalo-oa")).toHaveTextContent("Kết nối")
  })
})

function within(testId: string) {
  return screen.getByTestId(testId)
}
