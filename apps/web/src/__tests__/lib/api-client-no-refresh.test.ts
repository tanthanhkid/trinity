import { beforeEach, describe, expect, it, vi } from "vitest"

// Sentry TRINITY-WEB-H: 401 khi máy không còn refresh token là phiên hết bình thường — đăng xuất, KHÔNG báo lỗi lên Sentry/log.
type ResInterceptor = (e: unknown) => Promise<unknown>
const { resUse, logError } = vi.hoisted(() => ({ resUse: vi.fn(), logError: vi.fn() }))
vi.mock("axios", () => {
  const isAxiosError = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { isAxiosError?: boolean }).isAxiosError === true
  const instance = { interceptors: { request: { use: vi.fn() }, response: { use: (...a: unknown[]) => resUse(...a) } }, post: vi.fn(), get: vi.fn() }
  return { default: { create: () => instance, post: vi.fn(), isAxiosError }, isAxiosError }
})
vi.mock("@/lib/fe-logger", async (orig) => ({
  ...(await orig<typeof import("@/lib/fe-logger")>()),
  logFrontendError: (...a: unknown[]) => logError(...a),
}))

const store = vi.hoisted(() => ({ access: null as string | null, refresh: null as string | null }))
vi.mock("@/lib/token-storage", () => ({
  getAccessToken: () => store.access,
  getRefreshToken: () => store.refresh,
  setAccessToken: (t: string) => { store.access = t },
  setRefreshToken: (t: string) => { store.refresh = t },
  clearTokens: () => { store.access = null; store.refresh = null },
}))

let onError: ResInterceptor
beforeEach(async () => {
  vi.resetModules()
  resUse.mockClear()
  logError.mockClear()
  await import("@/lib/api-client")
  onError = resUse.mock.calls[0][1] as ResInterceptor
  store.access = "a"
  store.refresh = null
})

function err401(url: string) {
  const headers = { set: vi.fn() }
  return { isAxiosError: true, response: { status: 401 }, config: { url, headers } }
}

describe("response interceptor — 401 khi không còn refresh token", () => {
  it("đăng xuất (xoá token), từ chối bằng lỗi mà logFrontendError nhận ra để bỏ qua", async () => {
    const { isNoRefreshToken } = await import("@/lib/fe-logger")
    const err = await onError(err401("/contacts")).then(() => null, (e: unknown) => e)
    expect(isNoRefreshToken(err)).toBe(true)
    expect(store.access).toBeNull()
  })
})

describe("logFrontendError — bỏ lỗi «No refresh token» ở một chỗ chung (React Query, unhandledrejection, interceptor)", () => {
  it("không gửi log, còn lỗi khác vẫn gửi", async () => {
    const real = await vi.importActual<typeof import("@/lib/fe-logger")>("@/lib/fe-logger")
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
    try {
      real.logFrontendError(new Error(real.NO_REFRESH_TOKEN), { component: "react-query" })
      await new Promise((r) => setTimeout(r, 50))
      expect(fetchSpy).not.toHaveBeenCalled()
      real.logFrontendError(new Error("lỗi thật khác"), { component: "react-query" })
      await new Promise((r) => setTimeout(r, 50))
      expect(fetchSpy).toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
