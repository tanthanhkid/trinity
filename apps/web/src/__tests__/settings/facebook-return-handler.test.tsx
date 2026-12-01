import { beforeEach, describe, expect, it, vi } from "vitest"
import { render } from "@testing-library/react"

const replace = vi.fn()
const invalidate = vi.fn()
let search = ""
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }))
vi.mock("sonner", () => ({ toast }))
const push = vi.hoisted(() => vi.fn())
vi.mock("@/lib/oauth-result", () => ({ pushOAuthResult: push }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
  usePathname: () => "/connections",
  useRouter: () => ({ replace }),
}))
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: invalidate }) }))

import { FacebookReturnHandler } from "@/components/facebook-return-handler"
import { FB_RETURN_KEY } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

beforeEach(() => {
  replace.mockClear(); invalidate.mockClear(); push.mockClear(); Object.values(toast).forEach((f) => f.mockClear()); sessionStorage.clear()
})

describe("<FacebookReturnHandler>", () => {
  it("kết nối xong ⇒ báo 'Đã kết nối N Page' và về đúng màn đã bấm", () => {
    sessionStorage.setItem(FB_RETURN_KEY, "/dashboard?x=1")
    search = "muc=facebook&facebook=connected&pages=3&failed=0&posting=3"
    render(<FacebookReturnHandler />)
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: "success", text: "Đã kết nối 3 Page" }))
    // Kênh đăng bài vừa nối phải hiện ngay ở màn soạn bài (không dùng bản cache rỗng).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["social", "accounts"] })
    expect(replace).toHaveBeenCalledWith("/dashboard?x=1")
    expect(sessionStorage.getItem(FB_RETURN_KEY)).toBeNull()
  })

  it("lỗi thiếu quyền ⇒ câu tiếng Việt, vẫn về màn cũ", () => {
    sessionStorage.setItem(FB_RETURN_KEY, "/dashboard")
    search = "facebook=error&reason=permission"
    render(<FacebookReturnHandler />)
    expect(push.mock.calls[0][0].text).toMatch(/quản trị/)
    expect(replace).toHaveBeenCalledWith("/dashboard")
  })

  it("huỷ ⇒ thông báo nhẹ", () => {
    sessionStorage.setItem(FB_RETURN_KEY, "/dashboard")
    search = "facebook=cancelled"
    render(<FacebookReturnHandler />)
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: "info" }))
  })

  it("không có màn đã nhớ, đang ở /connections hoặc đường dẫn ngoài ⇒ không chuyển, không báo (panel tự báo)", () => {
    search = "facebook=connected&pages=1"
    render(<FacebookReturnHandler />)
    sessionStorage.setItem(FB_RETURN_KEY, "//evil.example")
    render(<FacebookReturnHandler />)
    sessionStorage.setItem(FB_RETURN_KEY, "/connections?muc=facebook")
    render(<FacebookReturnHandler />)
    expect(replace).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })
})
