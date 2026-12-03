import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import type { SocialAccount } from "@/hooks/use-social"
import { SocialQuickCompose } from "../social-quick-compose"

const m = vi.hoisted(() => ({ create: vi.fn(), saveDraft: vi.fn(), saveDraftAsync: vi.fn(), publishDraft: vi.fn() }))

vi.mock("@/hooks/use-social", async (orig) => ({
  ...(await orig<typeof import("@/hooks/use-social")>()),
  useSocialPreview: () => ({ data: undefined, isFetching: false, isError: false }),
  useSocialMediaPreview: () => ({ url: null }),
  useSocialSnippets: () => ({ data: [], isLoading: false, isSuccess: true }),
  useSnippetMutations: () => ({ save: { isPending: false, mutate: vi.fn() }, remove: { isPending: false, mutate: vi.fn() } }),
  useSocialMutations: () => ({
    create: { isPending: false, mutateAsync: m.create },
    saveDraft: { isPending: false, mutate: m.saveDraft, mutateAsync: m.saveDraftAsync },
    publishDraft: { isPending: false, mutateAsync: m.publishDraft },
  }),
}))

const page: SocialAccount = { id: 7, network: "facebook", external_id: "111", name: "Tiệm Hoa Sen", avatar_url: null, status: "active", last_error: null }

/** Mười ngày tới, 09:00 giờ máy (trong hạn hẹn 90 ngày). */
const AT = (() => {
  const d = new Date(Date.now() + 10 * 86_400_000)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00`
})()

function setup() {
  render(<SocialQuickCompose open onOpenChange={vi.fn()} account={page} accounts={[page]} at={AT} onOpenFull={vi.fn()} />)
  fireEvent.change(screen.getByLabelText("Nội dung"), { target: { value: "Bánh mới ra lò" } })
}

describe("ngăn Tạo bài: luôn đăng lên Fanpage đang chọn", () => {
  beforeEach(() => {
    for (const f of Object.values(m)) f.mockReset()
    m.create.mockResolvedValue({ id: 1, scheduled_at: null })
    m.publishDraft.mockResolvedValue({ id: 1, scheduled_at: null })
    m.saveDraftAsync.mockResolvedValue({ id: 5, updated_at: "u" })
    m.saveDraft.mockImplementation((_b: unknown, o: { onSuccess: (d: { id: number }) => void }) => o.onSuccess({ id: 5 }))
  })

  it("không có ô chọn Page; tiêu đề nói Page đang chọn", () => {
    setup()
    expect(screen.getByText("Đăng lên Fanpage Tiệm Hoa Sen")).toBeTruthy()
    expect(screen.queryByLabelText("Fanpage")).toBeNull()
  })

  it("Đăng ngay ⇒ một kênh, không giờ hẹn", async () => {
    setup()
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Đăng ngay/ })))
    const body = m.create.mock.calls[0][0]
    expect(body.targets).toEqual([{ account_id: 7, caption: null, options: undefined }])
    expect(body.scheduled_at).toBeNull()
  })

  it("Lên lịch ⇒ giờ hẹn ISO", async () => {
    setup()
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Lên lịch/ })))
    expect(m.create.mock.calls[0][0].scheduled_at).toBe(new Date(AT).toISOString())
  })

  it("đã lưu nháp rồi Đăng ngay ⇒ nháp lưu không giờ, đăng với scheduled_at null", async () => {
    setup()
    fireEvent.click(screen.getByRole("button", { name: /Lưu nháp/ }))
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Đăng ngay/ })))
    expect(m.create).not.toHaveBeenCalled()
    expect(m.saveDraftAsync.mock.calls[0][0].body.scheduled_at).toBeNull()
    expect(m.publishDraft.mock.calls[0][0]).toMatchObject({ id: 5, scheduled_at: null })
  })

  it("đã lưu nháp rồi Lên lịch ⇒ đăng nháp với giờ hẹn", async () => {
    setup()
    fireEvent.click(screen.getByRole("button", { name: /Lưu nháp/ }))
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Lên lịch/ })))
    expect(m.publishDraft.mock.calls[0][0].scheduled_at).toBe(new Date(AT).toISOString())
  })

  it("chưa chọn ngày giờ ⇒ Lưu nháp không lưu giờ gợi ý", () => {
    render(<SocialQuickCompose open onOpenChange={vi.fn()} account={page} accounts={[page]} onOpenFull={vi.fn()} />)
    fireEvent.change(screen.getByLabelText("Nội dung"), { target: { value: "Bánh mới ra lò" } })
    fireEvent.click(screen.getByRole("button", { name: /Lưu nháp/ }))
    const body = m.saveDraft.mock.calls[0][0].body
    expect(body.scheduled_at).toBeNull()
    expect(body.ui.scheduleOn).toBe(false)
  })
})

describe("ngăn Tạo bài trên điện thoại (390px)", () => {
  it("ngăn phủ hết bề ngang (không chừa dải nền bên trái); ô Ngày/Giờ xếp dọc dưới 640px", () => {
    setup()
    const sheet = document.querySelector('[data-slot="sheet-content"]') as HTMLElement
    // Lớp mặc định `data-[side=right]:w-3/4` mạnh hơn `w-*` thường: phải ghi đè bằng đúng biến thể đó.
    expect(sheet.className).toContain("data-[side=right]:w-full")
    const grid = screen.getByLabelText("Ngày").closest(".grid") as HTMLElement
    expect(grid.className).not.toMatch(/(^|\s)grid-cols-2/)
    expect(grid.className).toContain("sm:grid-cols-2")
  })
})
