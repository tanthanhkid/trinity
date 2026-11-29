import { QueryClient } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const get = vi.fn()
vi.mock("@/lib/api-client", () => ({ default: { get: (...a: unknown[]) => get(...a) } }))

const OVERVIEW = { data: { boards: [{ id: 1, name: "B" }], board: { id: 1 }, cards: {}, users: [] } }
const overviewCalls = () => get.mock.calls.filter((c) => c[0] === "/kanban/overview").length

describe("prefetchRouteData /kanban", () => {
  beforeEach(() => {
    get.mockReset()
    get.mockResolvedValue(OVERVIEW)
    vi.resetModules()
    vi.useFakeTimers({ toFake: ["Date"] })
  })
  afterEach(() => vi.useRealTimers())

  it("rê chuột nạp trước một lượt /kanban/overview vào đúng khoá cache của trang", async () => {
    const { prefetchRouteData } = await import("@/lib/route-prefetch")
    const { KANBAN_BOARDS_KEY } = await import("@/lib/kanban-overview")
    const qc = new QueryClient()
    prefetchRouteData(qc, "/kanban")
    await vi.waitFor(() => expect(qc.getQueryData([KANBAN_BOARDS_KEY])).toEqual([{ id: 1, name: "B" }]))
    expect(overviewCalls()).toBe(1)
  })

  it("rê chuột rồi cache cũ rồi vào trang: trang vẫn đi /kanban/overview đúng một request", async () => {
    const { prefetchRouteData } = await import("@/lib/route-prefetch")
    const { KANBAN_BOARDS_KEY, kanbanBoardsQueryOptions } = await import("@/lib/kanban-overview")
    const qc = new QueryClient()
    prefetchRouteData(qc, "/kanban")
    await vi.waitFor(() => expect(overviewCalls()).toBe(1))
    await vi.waitFor(() => expect(qc.getQueryData([KANBAN_BOARDS_KEY])).toBeDefined())
    await qc.invalidateQueries({ queryKey: [KANBAN_BOARDS_KEY] }) // coi như quá staleTime
    // trang dùng cùng query options (overview, không prefetch)
    await qc.fetchQuery({ ...kanbanBoardsQueryOptions(qc, { overview: true }), staleTime: 0 })
    expect(overviewCalls()).toBe(2)
    expect(get.mock.calls.some((c) => c[0] === "/kanban/boards")).toBe(false)
  })

  it("throttle warm: trong 15s không gọi lại, sau đó còn tuỳ staleTime của query", async () => {
    const { prefetchRouteData } = await import("@/lib/route-prefetch")
    const { KANBAN_BOARDS_KEY } = await import("@/lib/kanban-overview")
    const qc = new QueryClient()
    prefetchRouteData(qc, "/kanban")
    await vi.waitFor(() => expect(qc.getQueryData([KANBAN_BOARDS_KEY])).toBeDefined())
    expect(overviewCalls()).toBe(1)
    vi.setSystemTime(Date.now() + 5_000)
    prefetchRouteData(qc, "/kanban/") // bị chặn bởi warmed (15s)
    vi.setSystemTime(Date.now() + 12_000) // 17s: qua throttle nhưng cache còn tươi (<30s)
    prefetchRouteData(qc, "/kanban")
    await Promise.resolve()
    expect(overviewCalls()).toBe(1)
    vi.setSystemTime(Date.now() + 20_000) // 37s: cache cũ ⇒ nạp lại
    prefetchRouteData(qc, "/kanban")
    await vi.waitFor(() => expect(overviewCalls()).toBe(2))
  })
})
