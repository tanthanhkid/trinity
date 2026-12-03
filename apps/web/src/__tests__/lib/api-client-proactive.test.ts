import { beforeEach, describe, expect, it, vi } from "vitest"

// Bắt hàm interceptor request mà api-client đăng ký với axios.create(), rồi gọi thẳng nó.
type Interceptor = (c: { url?: string; headers: { set: (k: string, v: string) => void }; data?: unknown }) => Promise<unknown>
const { reqUse, postMock } = vi.hoisted(() => ({ reqUse: vi.fn(), postMock: vi.fn() }))
vi.mock("axios", () => {
  const isAxiosError = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { isAxiosError?: boolean }).isAxiosError === true
  const instance = { interceptors: { request: { use: (...a: unknown[]) => reqUse(...a) }, response: { use: vi.fn() } }, post: vi.fn(), get: vi.fn() }
  return { default: { create: () => instance, post: (...a: unknown[]) => postMock(...a), isAxiosError }, isAxiosError }
})

// Kho token giả (jsdom của bộ test không có localStorage dùng được).
const store = vi.hoisted(() => ({ access: null as string | null, refresh: null as string | null }))
vi.mock("@/lib/token-storage", () => ({
  getAccessToken: () => store.access,
  getRefreshToken: () => store.refresh,
  setAccessToken: (t: string) => { store.access = t },
  setRefreshToken: (t: string) => { store.refresh = t },
  clearTokens: () => { store.access = null; store.refresh = null },
}))

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url")
const jwt = (expSec: number) => `${b64({ alg: "HS256" })}.${b64({ sub: 1, exp: expSec })}.sig`

import "@/lib/api-client"
const interceptor = (): Interceptor => reqUse.mock.calls[0][0] as Interceptor

function cfg(url: string) {
  const headers: Record<string, string> = {}
  return { url, headers: { set: (k: string, v: string) => { headers[k] = v } }, sent: headers }
}

beforeEach(() => {
  postMock.mockReset()
  store.access = null
  store.refresh = null
})

describe("request interceptor — làm mới token TRƯỚC khi gửi", () => {
  it("token còn hạn ⇒ gửi luôn, không gọi /auth/refresh", async () => {
    const live = jwt(Math.floor(Date.now() / 1000) + 600)
    store.access = live
    store.refresh = "rt"
    const c = cfg("/bootstrap")
    await interceptor()(c)
    expect(postMock).not.toHaveBeenCalled()
    expect(c.sent.Authorization).toBe(`Bearer ${live}`)
  })

  it("token đã hết hạn (mở lại tab sau 15 phút) ⇒ làm mới rồi gửi bằng token MỚI, không 401", async () => {
    store.access = jwt(Math.floor(Date.now() / 1000) - 60)
    store.refresh = "rt"
    const fresh = jwt(Math.floor(Date.now() / 1000) + 900)
    postMock.mockResolvedValueOnce({ data: { access_token: fresh, refresh_token: "rt2" } })
    const c = cfg("/bootstrap")
    await interceptor()(c)
    expect(postMock).toHaveBeenCalledTimes(1)
    expect(String(postMock.mock.calls[0][0])).toContain("/auth/refresh")
    expect(c.sent.Authorization).toBe(`Bearer ${fresh}`)
  })

  it("làm mới lỗi ⇒ vẫn gửi bằng token cũ (nhánh 401 quyết định như trước)", async () => {
    const old = jwt(Math.floor(Date.now() / 1000) - 60)
    store.access = old
    store.refresh = "rt"
    postMock.mockRejectedValue(Object.assign(new Error("401"), { isAxiosError: true, response: { status: 401 } }))
    const c = cfg("/contacts")
    await interceptor()(c)
    expect(c.sent.Authorization).toBe(`Bearer ${old}`)
  })
})
