import { describe, it, expect, vi, beforeEach } from "vitest"
import type { ReactNode } from "react"
import { renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

/** Bản tự host tắt Kết nối AI: route `/integrations/ai-actions/*` không gắn (404) ⇒ web không được gọi (badge mỗi phút). */
const h = vi.hoisted(() => ({ get: vi.fn(), mcpUrl: null as string | null, statusError: false }))
vi.mock("@/lib/api-client", () => ({ default: { get: h.get } }))
vi.mock("@/lib/bootstrap", () => ({ fromBootstrap: (_k: string, fetcher: () => Promise<unknown>) => fetcher() }))
vi.mock("@/hooks/use-setup-status", () => ({ useSetupStatus: () => (h.statusError ? { data: undefined, isError: true } : { data: { mcp_url: h.mcpUrl }, isError: false }) }))

import { useAiActionsPendingCount } from "@/hooks/ai-actions/use-ai-actions"
import { usePendingAiActions, useRecentAiActions } from "@/app/(dashboard)/dashboard/_components/use-home-data"

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
)

describe("Hoạt động AI khi máy chủ tắt Kết nối AI", () => {
  beforeEach(() => {
    h.statusError = false
    h.get.mockReset()
    h.get.mockResolvedValue({ data: { pending: 3, data: [], next_cursor: null } })
  })

  it("tắt (mcp_url null) ⇒ không gọi pending-count, danh sách AI ở Tổng quan/Khách hàng", async () => {
    h.mcpUrl = null
    const a = renderHook(() => useAiActionsPendingCount(), { wrapper })
    renderHook(() => useRecentAiActions(), { wrapper })
    renderHook(() => usePendingAiActions(), { wrapper })
    await new Promise((r) => setTimeout(r, 20))
    expect(h.get).not.toHaveBeenCalled()
    expect(a.result.current.data).toBeUndefined()
    expect(a.result.current.isLoading).toBe(false)
  })

  it("bật ⇒ gọi như cũ", async () => {
    h.mcpUrl = "https://crm.example.vn/mcp"
    const a = renderHook(() => useAiActionsPendingCount(), { wrapper })
    await waitFor(() => expect(a.result.current.data).toBe(3))
    expect(h.get).toHaveBeenCalledWith("/integrations/ai-actions/pending-count")
  })

  it("/setup/status lỗi ⇒ chưa biết máy chủ bật ⇒ coi như tắt (ẩn mọi chỗ AI, không gọi)", async () => {
    h.statusError = true
    const a = renderHook(() => useAiActionsPendingCount(), { wrapper })
    await new Promise((r) => setTimeout(r, 20))
    expect(h.get).not.toHaveBeenCalled()
    expect(a.result.current.data).toBeUndefined()
  })
})
