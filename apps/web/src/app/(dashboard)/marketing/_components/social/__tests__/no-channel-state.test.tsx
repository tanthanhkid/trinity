import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { NoChannelState, pagesWithoutPosting } from "../no-channel-state"

const st = vi.hoisted(() => ({ q: {} as Record<string, unknown> }))
vi.mock("@/app/(dashboard)/settings/_components/integrations/use-facebook", () => ({ useFacebookPages: () => st.q }))

const pg = (o: Record<string, unknown> = {}) => ({ id: 1, name: "Trang A", disconnected: false, is_active: true, posting: null, ...o })

describe("NoChannelState", () => {
  it("chưa nối Page nào: báo chưa liên kết", () => {
    st.q = { data: [], isError: false }
    render(<NoChannelState onGoChannels={vi.fn()} />)
    expect(screen.getByText("Chưa có kênh nào được liên kết")).toBeTruthy()
  })
  it("đã nối Page nhưng chưa có phần đăng bài: nói đúng chuyện, không báo chưa liên kết", () => {
    st.q = { data: [pg()], isError: false }
    render(<NoChannelState onGoChannels={vi.fn()} />)
    expect(screen.getByText("Page đã nối nhưng chưa đăng bài được")).toBeTruthy()
    expect(screen.queryByText("Chưa có kênh nào được liên kết")).toBeNull()
  })
  it("lỗi tải Page: ErrorState, không báo chưa liên kết", () => {
    st.q = { data: undefined, isError: true, error: new Error("x"), refetch: vi.fn(), isFetching: false }
    render(<NoChannelState onGoChannels={vi.fn()} />)
    expect(screen.getByText("Không kiểm tra được Page Facebook")).toBeTruthy()
  })
  it("pagesWithoutPosting bỏ Page đã ngắt, tắt hoặc đã có đăng bài", () => {
    const rows = [pg({ id: 1 }), pg({ id: 2, posting: "on" }), pg({ id: 3, disconnected: true }), pg({ id: 4, is_active: false })]
    expect(pagesWithoutPosting(rows as never).map((p) => p.id)).toEqual([1])
  })
})

describe("NoChannelState đang tải", () => {
  it("chưa có dữ liệu Page ⇒ không kết luận chưa liên kết", () => {
    st.q = { data: undefined, isError: false, isLoading: true }
    render(<NoChannelState onGoChannels={vi.fn()} />)
    expect(screen.queryByText("Chưa có kênh nào được liên kết")).toBeNull()
  })
})
