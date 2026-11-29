import { describe, it, expect, vi, beforeEach } from "vitest"

const calls: string[] = []
vi.mock("@/lib/api-client", () => ({
  default: {
    get: vi.fn(async () => {
      calls.push("GET /orgs")
      return { data: { data: [{ id: 1, name: "A", role: "owner" }, { id: 2, name: "B", role: "member" }] } }
    }),
    post: vi.fn(async (url: string) => {
      calls.push(`POST ${url}`)
      return { data: { access_token: "t2", refresh_token: "r2", org: { id: 2, name: "B", role: "member" }, user: { id: 1 } } }
    }),
  },
  freezeApiForNavigation: vi.fn(),
}))

import { exitOrgKeepingSession } from "@/lib/org-api"

beforeEach(() => void (calls.length = 0))

describe("rời/xoá tổ chức rồi vào tổ chức khác", () => {
  it("xin phiên của tổ chức kế TRƯỚC khi token cũ chết, rồi mới rời/xoá", async () => {
    const out = await exitOrgKeepingSession(1, async () => void calls.push("ACTION"))
    expect(calls).toEqual(["GET /orgs", "POST /orgs/2/switch", "ACTION"])
    expect(out?.tokens.accessToken).toBe("t2")
  })
  it("hỏi danh sách tổ chức lỗi ⇒ vẫn rời được, trả null (về trang đăng nhập)", async () => {
    const api = (await import("@/lib/api-client")).default as unknown as { get: ReturnType<typeof vi.fn> }
    api.get.mockRejectedValueOnce(new Error("mạng"))
    const out = await exitOrgKeepingSession(1, async () => void calls.push("ACTION"))
    expect(out).toBeNull()
    expect(calls).toContain("ACTION")
  })
})
