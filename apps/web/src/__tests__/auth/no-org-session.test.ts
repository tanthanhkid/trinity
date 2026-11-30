import { describe, it, expect, vi, beforeEach } from "vitest"

const refreshTokens = vi.fn()
vi.mock("@/lib/api-client", () => ({
  default: { get: vi.fn(), post: vi.fn() },
  freezeApiForNavigation: vi.fn(),
  refreshTokens: (t: string) => refreshTokens(t),
}))
vi.mock("@/lib/token-storage", () => ({
  getRefreshToken: vi.fn(() => "rt-cu"),
  setAccessToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearTokens: vi.fn(),
  getAccessToken: vi.fn(() => null),
}))
vi.mock("@/lib/local-cache", () => ({ wipeLocalCaches: vi.fn() }))

import { finishOrgExit } from "@/components/org/org-dialogs"
import { useAuthStore } from "@/store/auth"
import { landingPath } from "@/lib/landing"

const assign = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window, "location", { value: { assign, pathname: "/settings" }, writable: true })
  useAuthStore.getState().clearAuth()
})

describe("rời công ty cuối cùng", () => {
  it("đổi refresh token lấy phiên «chưa có công ty» và vào màn đó, không đăng xuất", async () => {
    refreshTokens.mockResolvedValue({
      access_token: "a-no-org",
      refresh_token: "r-no-org",
      no_org: true,
      locked_org: null,
      user: { id: 3, email: "x@example.com", full_name: "X", avatar_url: null },
    })
    const clearAuth = vi.fn()
    await finishOrgExit(null, clearAuth)
    expect(refreshTokens).toHaveBeenCalledWith("rt-cu")
    expect(assign).toHaveBeenCalledWith("/chua-co-cong-ty")
    expect(clearAuth).not.toHaveBeenCalled()
    const s = useAuthStore.getState()
    expect(s.noOrg).toBe(true)
    expect(s.org).toBeNull()
    expect(s.role).toBeNull()
    expect(s.accessToken).toBe("a-no-org")
  })

  it("không đổi được phiên ⇒ về đăng nhập như cũ", async () => {
    refreshTokens.mockRejectedValue(new Error("401"))
    const clearAuth = vi.fn()
    await finishOrgExit(null, clearAuth)
    expect(clearAuth).toHaveBeenCalled()
    expect(assign).toHaveBeenCalledWith("/login")
  })
})

describe("store và đích đăng nhập", () => {
  it("phiên «chưa có công ty» xoá sạch vai trò/tổ chức cũ; đăng nhập công ty bình thường tắt cờ", () => {
    const st = useAuthStore.getState()
    const user = { id: 1, email: "a@b.c", full_name: "A", avatar_url: null }
    st.setAuth({ user, role: "owner", org: { id: 1, name: "A", role: "owner", role_name: "Chủ sở hữu" }, orgs: [] }, { accessToken: "t", refreshToken: "r" })
    expect(useAuthStore.getState().isOwner).toBe(true)
    st.setAuth({ user, noOrg: true, lockedOrg: "Công ty X" }, { accessToken: "t2", refreshToken: "r2" })
    const n = useAuthStore.getState()
    expect([n.noOrg, n.org, n.role, n.isOwner, n.isAdmin, n.lockedOrg]).toEqual([true, null, null, false, false, "Công ty X"])
    st.setAuth({ user, role: "member", org: { id: 2, name: "B", role: "member", role_name: "Thành viên" }, orgs: [] }, { accessToken: "t3", refreshToken: "r3" })
    expect([useAuthStore.getState().noOrg, useAuthStore.getState().lockedOrg]).toEqual([false, null])
  })

  it("landingPath", () => {
    expect(landingPath({ noOrg: true }, "/oauth/authorize?x=1")).toBe("/chua-co-cong-ty")
    expect(landingPath({}, "/oauth/authorize?x=1")).toBe("/oauth/authorize?x=1")
    expect(landingPath({}, null)).toBe("/dashboard")
  })
})

describe("đường được phép cho phiên «chưa có công ty»", () => {
  it("chỉ màn riêng, đăng nhập, lời mời; vỏ ứng dụng thì không", async () => {
    const { isNoOrgAllowedPath } = await import("@/lib/landing")
    expect(isNoOrgAllowedPath("/chua-co-cong-ty")).toBe(true)
    expect(isNoOrgAllowedPath("/login")).toBe(true)
    expect(isNoOrgAllowedPath("/invite/abc")).toBe(true)
    expect(isNoOrgAllowedPath("/dashboard")).toBe(false)
    expect(isNoOrgAllowedPath("/contacts/12")).toBe(false)
    expect(isNoOrgAllowedPath("/settings")).toBe(false)
  })
})
