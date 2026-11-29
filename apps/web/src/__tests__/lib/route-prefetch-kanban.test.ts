import { QueryClient } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"

const get = vi.fn()
vi.mock("@/lib/api-client", () => ({ default: { get: (...a: unknown[]) => get(...a) } }))

describe("prefetchRouteData /kanban", () => {
  beforeEach(() => {
    get.mockReset()
    vi.resetModules()
  })

  it("nạp trước một lượt /kanban/overview và ghi cache danh sách board", async () => {
    get.mockResolvedValue({ data: { boards: [{ id: 1, name: "B" }], board: { id: 1 }, cards: {}, users: [] } })
    const { prefetchRouteData } = await import("@/lib/route-prefetch")
    const qc = new QueryClient()
    prefetchRouteData(qc, "/kanban")
    await vi.waitFor(() => expect(qc.getQueryData(["kanban-boards"])).toEqual([{ id: 1, name: "B" }]))
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith("/kanban/overview")
    // rê chuột lại trong cửa sổ ngắn không gọi thêm
    prefetchRouteData(qc, "/kanban")
    expect(get).toHaveBeenCalledTimes(1)
  })
})
