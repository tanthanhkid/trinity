import { readFileSync } from "node:fs"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

/** Kết quả liên kết kênh `?social=…` phải hiện ở mọi màn (kể cả wizard chiếm toàn màn hình) rồi được gỡ khỏi URL. */
const nav = vi.hoisted(() => ({ search: new URLSearchParams(""), path: "/", replace: vi.fn() }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.search,
  usePathname: () => nav.path,
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
}))

import { OAuthResultBanner } from "@/components/oauth-result-banner"
import { OAUTH_EVENT, oauthResultFromParams, stripOAuthParams } from "@/lib/oauth-result"
import { facebookResultMessage } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

const REASON = "Page «Quán A» vừa được kết nối ở nơi khác cùng lúc. Bạn bấm Kết nối lại để chuyển Page về công ty này."

function mount(path: string, qs: string) {
  nav.path = path
  nav.search = new URLSearchParams(qs)
  const qc = new QueryClient()
  return render(
    <QueryClientProvider client={qc}>
      <OAuthResultBanner />
    </QueryClientProvider>,
  )
}

describe("OAuthResultBanner", () => {
  beforeEach(() => nav.replace.mockClear())

  it.each([
    ["màn thiết lập (wizard)", "/social"],
    ["Marketing › Kênh đăng bài", "/marketing/noi-dung/kenh"],
  ])("%s: lỗi hiện đỏ kèm lý do rồi gỡ tham số", (_n, path) => {
    mount(path, `tab=channels&social=error&network=facebook&reason=${encodeURIComponent(REASON)}`)
    const el = screen.getByRole("alert")
    expect(el.textContent).toContain(REASON)
    expect(el.getAttribute("data-kind")).toBe("error")
    expect(nav.replace).toHaveBeenCalledWith(`${path}?tab=channels`)
  })

  it("thành công hiện xanh kèm số Page và câu báo kèm (Page chuyển từ công ty khác)", () => {
    mount("/social", `social=connected&network=facebook&count=2&notice=${encodeURIComponent(REASON)}`)
    const el = screen.getByRole("status")
    expect(el.getAttribute("data-kind")).toBe("success")
    expect(el.textContent).toContain("Đã nối 2 Page Facebook")
    expect(screen.getByTestId("oauth-result-detail").textContent).toBe(REASON)
    expect(nav.replace).toHaveBeenCalledWith("/social")
  })

  it("không có tham số thì không hiện gì và không đổi URL; đóng được", () => {
    const { unmount } = mount("/x", "a=1")
    expect(screen.queryByTestId("oauth-result-banner")).toBeNull()
    expect(nav.replace).not.toHaveBeenCalled()
    unmount()
    mount("/x", "social=cancelled&network=facebook")
    fireEvent.click(screen.getByLabelText("Đóng thông báo"))
    expect(screen.queryByTestId("oauth-result-banner")).toBeNull()
  })

  it("nhận kết quả Facebook (kênh nhận tin) qua sự kiện", () => {
    mount("/x", "")
    act(() => {
      window.dispatchEvent(new CustomEvent(OAUTH_EVENT, { detail: { kind: "error", text: "Lỗi thử" } }))
    })
    expect(screen.getByRole("alert").textContent).toContain("Lỗi thử")
  })

  it("lib: gỡ đủ tham số, giữ tham số khác", () => {
    expect(stripOAuthParams("/p", new URLSearchParams("tab=channels&social=error&network=facebook&reason=x&count=1&notice=y"))).toBe("/p?tab=channels")
    expect(oauthResultFromParams(new URLSearchParams("tab=channels"))).toBeNull()
    expect(oauthResultFromParams(new URLSearchParams("social=error"))?.kind).toBe("error")
  })

  it("facebook=error&reason=taken dùng câu của máy chủ", () => {
    expect(facebookResultMessage("error", "taken", REASON)).toEqual({ kind: "error", text: REASON })
  })

  it("layout gắn thanh báo ở cả nhánh wizard lẫn nhánh ứng dụng", () => {
    const src = readFileSync("src/app/(dashboard)/layout.tsx", "utf8")
    expect(src.match(/<OAuthResultBanner \/>/g)?.length).toBe(2)
  })
})
